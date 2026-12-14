import {
  normalizeBrowserShellNavigationHistory,
  normalizeBrowserShellTabSessionSnapshot,
  type BrowserShellPersistedTabLayoutLeaf,
  type BrowserShellPersistedTabLayoutNode,
  type BrowserShellPersistedTabLayoutSlot,
  type BrowserShellPersistedTabLayoutState,
  type BrowserShellPersistedNavigationHistory,
  type BrowserShellPersistedTabEntry,
  type BrowserShellPersistedTabGroup,
  type BrowserShellTabSessionSnapshot,
} from '../../../../shared/tabs/tab-session.ts'
import { toUserFacingInternalPageUrl } from '../../../../shared/internal-pages/urls.ts'
import type { BrowserShellWorkspaceKind } from '@shared/worktrees/contracts'
import {
  type TabSlotNode,
  type TabSlotsState,
} from '@renderer/features/tabs/lib/tab-slots'
import {
  resolveSidebarFrameGlobalInsertionIndex,
} from '../lib/sidebar-frame-index'

export const TAB_GROUPS_STORAGE_KEY = 'browser-shell:tab-groups:v2'

import { isProjectFolderTabGroup, type TabGroup } from '@shared/tabs/tab-group-observation'
export { isProjectFolderTabGroup, type TabGroup } from '@shared/tabs/tab-group-observation'
import { setTabGroupPinned, orderPinnedTabGroupsBySection, orderTabIdsWithPinnedGroups } from '@shared/tabs/tab-group-policy'
export { setTabGroupPinned, orderPinnedTabGroupsBySection, orderTabIdsWithPinnedGroups }

export type ReorderTabGroupOptions = {
  pinned?: boolean
  pinnedGroupIndex?: number
  normalGroupOrderIndex?: number
}

export { chatRestoreMetadataFromNativeMetadata, tabMetadataWithChatRestore, type PersistedTabChatRestoreMetadata } from '@shared/tabs/chat-restore-metadata'

export type PersistedTabEntry = BrowserShellPersistedTabEntry
export type PersistedTabGroup = BrowserShellPersistedTabGroup
export type PersistedTabGroupsSnapshot = BrowserShellTabSessionSnapshot

function toUserFacingPersistedNavigationHistory(
  navigationHistory: BrowserShellPersistedNavigationHistory | undefined,
): BrowserShellPersistedNavigationHistory | undefined {
  if (!navigationHistory) return undefined
  return {
    ...navigationHistory,
    entries: navigationHistory.entries.map((entry) => ({
      ...entry,
      url: toUserFacingInternalPageUrl(entry.url),
    })),
  }
}

export type GroupedTabRenderItem<TabEntry> =
  | { kind: 'group'; group: TabGroup; tabs: TabEntry[]; representativeTab: TabEntry | null }
  | { kind: 'tab'; entry: TabEntry; group: TabGroup | null }

export type TabGroupMembershipTarget =
  | { groupId: string; tabIndex?: number }
  | null

export type SidebarTabGroupSlot<TabEntry> =
  | { kind: 'ungrouped-tab-slot'; entry: TabEntry; tabId: number }
  | { kind: 'group-title-slot'; group: TabGroup; tabs: TabEntry[]; representativeTab: TabEntry | null }
  | { kind: 'group-tab-slot'; entry: TabEntry; group: TabGroup; groupTabIndex: number; tabId: number }

export type SidebarTabGroupSlotRect = {
  bottom: number
  height: number
  top: number
}

let nextGroupId = 1
const NATIVE_TAB_GROUP_ID_PREFIX = 'native-'

export function createTabGroupId(): string {
  return `group-${Date.now().toString(36)}-${nextGroupId++}`
}

export function tabGroupIdFromNativeId(nativeGroupId: number): string {
  return `${NATIVE_TAB_GROUP_ID_PREFIX}${nativeGroupId}`
}

export function nativeIdFromTabGroupId(groupId: string): number | null {
  if (!groupId.startsWith(NATIVE_TAB_GROUP_ID_PREFIX)) return null
  const value = Number(groupId.slice(NATIVE_TAB_GROUP_ID_PREFIX.length))
  return Number.isInteger(value) && value > 0 ? value : null
}

export function projectChatGroupId(projectId: string): string {
  return `project-chat:${projectId}`
}


function normalizeEmptyProjectFolderTabGroup(group: TabGroup): TabGroup {
  const normalized: TabGroup = {
    ...group,
    tabIds: [],
  }
  delete normalized.nativeGroupId
  delete normalized.nativeOrderIndex
  return normalized
}

function keepTabGroupAfterFiltering(group: TabGroup): boolean {
  return group.tabIds.length > 0 || isProjectFolderTabGroup(group)
}

function normalizeTabGroupAfterFiltering(group: TabGroup): TabGroup {
  return group.tabIds.length > 0 ? group : normalizeEmptyProjectFolderTabGroup(group)
}

function removeDuplicateEmptyProjectFolderTabGroups(groups: readonly TabGroup[]): TabGroup[] {
  const liveProjectIds = new Set<string>()
  for (const group of groups) {
    if (!isProjectFolderTabGroup(group) || group.tabIds.length === 0) continue
    liveProjectIds.add(group.projectId)
  }

  const retainedEmptyProjectIds = new Set<string>()
  return groups.filter((group) => {
    if (!isProjectFolderTabGroup(group) || group.tabIds.length > 0) {
      return true
    }
    if (liveProjectIds.has(group.projectId)) {
      return false
    }
    if (retainedEmptyProjectIds.has(group.projectId)) {
      return false
    }
    retainedEmptyProjectIds.add(group.projectId)
    return true
  })
}

export type NativeTabGroupSnapshot = {
  id?: number
  groupId?: number
  index?: number
  title?: string
  collapsed?: boolean
  color?: string
  metadata?: unknown
}

type RadiusNativeGroupMetadata = {
  electronPersistentTabGroupPlacement?: {
    sectionRank: number
    sectionOrder: number
  }
  radius?: {
    group?: Partial<Pick<
      TabGroup,
      'id' | 'savedGroupId' | 'name' | 'pinned' | 'kind' | 'managed' | 'projectId' | 'workspaceKind' | 'createdAt' | 'emptyGroupOrderIndex'
    >>
  }
}

type RadiusNativeGroupRestoreMetadata = NonNullable<NonNullable<RadiusNativeGroupMetadata['radius']>['group']>

function cloneJsonValue<T>(value: T): T | undefined {
  if (value === undefined) return undefined
  try {
    return JSON.parse(JSON.stringify(value)) as T
  } catch {
    return undefined
  }
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function metadataWithNativePersistentTabIdentity(
  productMetadata: unknown,
  nativeMetadata: unknown,
): unknown | undefined {
  const product = cloneJsonValue(productMetadata)
  const native = cloneJsonValue(nativeMetadata)
  const nativeMarker = recordValue(recordValue(native)?.electronPersistentTab)
  const nativeId = nativeMarker?.id
  const nativeKind = nativeMarker?.kind
  if (
    typeof nativeId !== 'string' ||
    nativeId.length === 0 ||
    (nativeKind !== 'pinned' && nativeKind !== 'project' && nativeKind !== 'group')
  ) {
    return product !== undefined ? product : native
  }

  const root = { ...(recordValue(product) ?? recordValue(native) ?? {}) }
  root.electronPersistentTab = {
    ...(recordValue(root.electronPersistentTab) ?? {}),
    ...nativeMarker,
  }
  return root
}

/**
 * Durable workspace identity carried by a native group (metadata
 * `radius.group.id`). Null when the group was never stamped (adopted foreign
 * groups, groups created before identity stamping).
 */
export function radiusGroupIdFromNativeGroupMetadata(metadata: unknown): string | null {
  const group = recordValue(recordValue(recordValue(metadata)?.radius)?.group)
  const id = group?.id
  return typeof id === 'string' && id.length > 0 ? id : null
}

function groupMetadataFromNativeMetadata(metadata: unknown): RadiusNativeGroupRestoreMetadata | undefined {
  const group = recordValue(recordValue(metadata)?.radius)?.group
  if (!group || typeof group !== 'object' || Array.isArray(group)) return undefined
  const record = group as Record<string, unknown>
  return {
    ...(typeof record.id === 'string' && record.id.length > 0 ? { id: record.id } : {}),
    ...(typeof record.savedGroupId === 'string' && record.savedGroupId.length > 0
      ? { savedGroupId: record.savedGroupId }
      : {}),
    ...(typeof record.name === 'string' && record.name.length > 0 ? { name: record.name } : {}),
    ...(record.pinned === true ? { pinned: true } : {}),
    ...(record.kind === 'user' || record.kind === 'project-chat' || record.kind === 'agent'
      ? { kind: record.kind }
      : {}),
    ...(record.managed === true ? { managed: true } : {}),
    ...(typeof record.projectId === 'string' && record.projectId.length > 0 ? { projectId: record.projectId } : {}),
    ...(record.workspaceKind === 'project' || record.workspaceKind === 'worktree'
      ? { workspaceKind: record.workspaceKind }
      : {}),
    ...(typeof record.createdAt === 'number' && Number.isFinite(record.createdAt)
      ? { createdAt: record.createdAt }
      : {}),
    ...(typeof record.emptyGroupOrderIndex === 'number' && Number.isFinite(record.emptyGroupOrderIndex)
      ? { emptyGroupOrderIndex: record.emptyGroupOrderIndex }
      : {}),
  }
}

export function nativePersistentTabGroupPlacement(
  group: TabGroup,
  groups: readonly TabGroup[] = [group],
): RadiusNativeGroupMetadata['electronPersistentTabGroupPlacement'] | undefined {
  if (group.pinned !== true) return undefined
  const project = isProjectFolderTabGroup(group)
  const peers = orderPinnedTabGroupsBySection(groups).filter((candidate) =>
    candidate.pinned === true && isProjectFolderTabGroup(candidate) === project
  )
  return {
    sectionRank: project ? 0 : 1,
    sectionOrder: Math.max(0, peers.findIndex((candidate) => candidate.id === group.id)),
  }
}

export function nativePersistentTabGroupPlacementFromMetadata(
  metadata: unknown,
): RadiusNativeGroupMetadata['electronPersistentTabGroupPlacement'] | undefined {
  const placement = recordValue(recordValue(metadata)?.electronPersistentTabGroupPlacement)
  const sectionRank = placement?.sectionRank
  const sectionOrder = placement?.sectionOrder
  if (
    typeof sectionRank !== 'number' ||
    !Number.isInteger(sectionRank) ||
    sectionRank < 0 ||
    typeof sectionOrder !== 'number' ||
    !Number.isInteger(sectionOrder) ||
    sectionOrder < 0
  ) {
    return undefined
  }
  return { sectionRank, sectionOrder }
}

export function nativeMetadataForGroup(
  group: TabGroup,
  groups: readonly TabGroup[] = [group],
): RadiusNativeGroupMetadata | undefined {
  const persistentPlacement = nativePersistentTabGroupPlacement(group, groups)
  const metadata = {
    id: group.id,
    ...(group.savedGroupId ? { savedGroupId: group.savedGroupId } : {}),
    name: group.name,
    pinned: group.pinned === true,
    ...(group.kind ? { kind: group.kind } : {}),
    ...(group.managed ? { managed: true } : {}),
    ...(group.projectId ? { projectId: group.projectId } : {}),
    ...(group.workspaceKind ? { workspaceKind: group.workspaceKind } : {}),
    ...(group.tabIds.length === 0 &&
      typeof group.emptyGroupOrderIndex === 'number' &&
      Number.isFinite(group.emptyGroupOrderIndex)
      ? { emptyGroupOrderIndex: group.emptyGroupOrderIndex }
      : {}),
    createdAt: group.createdAt,
  }
  return {
    ...(persistentPlacement
      ? { electronPersistentTabGroupPlacement: persistentPlacement }
      : {}),
    radius: { group: metadata },
  }
}

export function buildTabGroupsFromNativeSnapshots(
  tabs: readonly { tabId: number; groupId: number }[],
  nativeGroups: readonly NativeTabGroupSnapshot[],
  previousGroups: readonly TabGroup[] = [],
  options: { includePreservedEmptyProjectGroups?: boolean } = {},
): TabGroup[] {
  const orderedGroupTabIds = new Map<number, number[]>()
  for (const tab of tabs) {
    if (Number.isInteger(tab.groupId) && tab.groupId > 0) {
      const groupTabs = orderedGroupTabIds.get(tab.groupId) ?? []
      groupTabs.push(tab.tabId)
      orderedGroupTabIds.set(tab.groupId, groupTabs)
    }
  }

  const nativeById = new Map<number, NativeTabGroupSnapshot>()
  for (const group of nativeGroups) {
    const nativeGroupId = Number(group.groupId ?? group.id)
    if (Number.isInteger(nativeGroupId) && nativeGroupId > 0) {
      nativeById.set(nativeGroupId, group)
    }
  }
  const nativeOrderIndexById = new Map<number, number>()
  for (const [fallbackIndex, group] of nativeGroups.entries()) {
    const nativeGroupId = Number(group.groupId ?? group.id)
    if (!Number.isInteger(nativeGroupId) || nativeGroupId <= 0) continue
    nativeOrderIndexById.set(
      nativeGroupId,
      typeof group.index === 'number' && Number.isFinite(group.index)
        ? group.index
        : fallbackIndex,
    )
  }
  const previousByNativeId = new Map(
    previousGroups
      .filter((group) => !group.savedGroupId && !isProjectFolderTabGroup(group))
      .map((group) => [group.nativeGroupId ?? nativeIdFromTabGroupId(group.id), group] as const)
      .filter((entry): entry is readonly [number, TabGroup] => typeof entry[0] === 'number'),
  )
  const previousBySavedGroupId = new Map(
    previousGroups
      .filter((group): group is TabGroup & { savedGroupId: string } => Boolean(group.savedGroupId))
      .map((group) => [group.savedGroupId, group]),
  )
  const previousProjectGroupsByProjectId = new Map(
    previousGroups
      .filter(isProjectFolderTabGroup)
      .map((group) => [group.projectId, group]),
  )

  const buildGroup = (
    nativeGroupId: number,
    tabIds: number[],
    index: number,
  ): TabGroup => {
    const nativeGroup = nativeById.get(nativeGroupId)
    const nativeMetadata = groupMetadataFromNativeMetadata(nativeGroup?.metadata)
    const previous = nativeMetadata?.savedGroupId
      ? previousBySavedGroupId.get(nativeMetadata.savedGroupId)
      : nativeMetadata?.projectId
        ? previousProjectGroupsByProjectId.get(nativeMetadata.projectId)
        : previousByNativeId.get(nativeGroupId)
    const id = nativeMetadata?.id || tabGroupIdFromNativeId(nativeGroupId)
    const collapsed = previous?.pinned
      ? previous.collapsed
      : Boolean(nativeGroup?.collapsed ?? previous?.collapsed)
    const emptyGroupOrderIndex = tabIds.length === 0
      ? previous?.emptyGroupOrderIndex ?? nativeMetadata?.emptyGroupOrderIndex ?? nativeGroup?.index ?? index
      : undefined
    const nativeOrderIndex = nativeOrderIndexById.get(nativeGroupId)
    const pinned = previous
      ? previous.pinned === true
      : nativeMetadata?.pinned === true
    return {
      id,
      ...(nativeMetadata?.savedGroupId ?? previous?.savedGroupId
        ? { savedGroupId: nativeMetadata?.savedGroupId ?? previous?.savedGroupId }
        : {}),
      nativeGroupId,
      name: nativeMetadata?.name || nativeGroup?.title || previous?.name || `Group ${index + 1}`,
      ...(previous?.nameLoading ? { nameLoading: true } : {}),
      ...(previous?.nameGeneration ? { nameGeneration: previous.nameGeneration } : {}),
      tabIds,
      collapsed,
      color: nativeGroup?.color || previous?.color,
      createdAt: nativeMetadata?.createdAt ?? previous?.createdAt ?? Date.now(),
      ...(typeof nativeOrderIndex === 'number' ? { nativeOrderIndex } : {}),
      ...(pinned ? { pinned: true } : {}),
      ...(nativeMetadata?.kind ? { kind: nativeMetadata.kind } : {}),
      ...(nativeMetadata?.managed ? { managed: true } : {}),
      ...(nativeMetadata?.projectId ? { projectId: nativeMetadata.projectId } : {}),
      ...(nativeMetadata?.workspaceKind ? { workspaceKind: nativeMetadata.workspaceKind } : {}),
      ...(typeof emptyGroupOrderIndex === 'number' ? { emptyGroupOrderIndex } : {}),
    }
  }

  const groups = Array.from(orderedGroupTabIds.entries()).map(([nativeGroupId, tabIds], index) =>
    buildGroup(nativeGroupId, tabIds, index))
  // Preserved-empty project groups are republished in the native snapshot's
  // group list with no member tabs (restore re-creates their sidecar records).
  // Restore projections opt in to materialize them as detached project
  // records — building only member-backed groups silently dropped every empty
  // project whenever any live group existed, so empty projects vanished
  // across a restart. Steady-state folds must NOT opt in: a sidecar is a
  // restore description, not a command, and resurrecting one would undo an
  // explicit Radius-side group deletion.
  if (options.includePreservedEmptyProjectGroups) {
    for (const [nativeGroupId, nativeGroup] of nativeById) {
      if (orderedGroupTabIds.has(nativeGroupId)) continue
      const metadata = groupMetadataFromNativeMetadata(nativeGroup.metadata)
      if (!metadata || !isProjectFolderTabGroup({ kind: metadata.kind, projectId: metadata.projectId })) {
        continue
      }
      groups.push(normalizeEmptyProjectFolderTabGroup(
        buildGroup(nativeGroupId, [], groups.length),
      ))
    }
  }
  return groups
    .map((group, originalIndex) => ({
      group,
      originalIndex,
      nativeOrderIndex: typeof group.nativeGroupId === 'number'
        ? nativeOrderIndexById.get(group.nativeGroupId)
        : undefined,
    }))
    .sort((left, right) => {
      const leftNativeIndex = left.nativeOrderIndex
      const rightNativeIndex = right.nativeOrderIndex
      if (typeof leftNativeIndex === 'number' && typeof rightNativeIndex === 'number') {
        return leftNativeIndex - rightNativeIndex || left.originalIndex - right.originalIndex
      }
      if (typeof leftNativeIndex === 'number') return -1
      if (typeof rightNativeIndex === 'number') return 1
      return left.originalIndex - right.originalIndex
    })
    .map((entry) => entry.group)
}

export type NativeTabSessionStateSnapshot = {
  id: number
  /** The fork's browser tab id for this state; the same number as `id` on the unified fork. */
  browserTabId?: number
  url?: string
  title?: string
  favicons?: readonly unknown[]
  openerTabId?: number
  pinned?: boolean
  highlighted?: boolean
  groupId?: number
  frozen?: boolean
  discarded?: boolean
  autoDiscardable?: boolean
  muted?: boolean
  metadata?: unknown
}

export type NativeTabSessionProductTab = {
  tabId: number
  favicons?: readonly string[]
  navigationHistory?: BrowserShellPersistedNavigationHistory
  metadata?: unknown
}

export type NativeTabSessionProjectionIssue = {
  code: string
  message: string
  tabIds?: number[]
}

export type NativeTabSessionProjection = {
  tabs: Array<{
    tabId: number
    url: string
    title?: string
    favicons?: readonly string[]
    navigationHistory?: BrowserShellPersistedNavigationHistory
    pinned?: boolean
    muted?: boolean
    frozen?: boolean
    discarded?: boolean
    autoDiscardable?: boolean
    openerTabId?: number
    metadata?: unknown
  }>
  groups: TabGroup[]
  activeTabId: number | null
  layout: TabSlotsState
}

export type NativeTabSessionProjectionResult =
  | { ok: true; value: NativeTabSessionProjection }
  | { ok: false; issues: NativeTabSessionProjectionIssue[] }

function matchingProductGroup(
  nativeGroup: TabGroup,
  productGroups: readonly TabGroup[],
): TabGroup | undefined {
  const nativeGroupId = nativeGroup.nativeGroupId ?? nativeIdFromTabGroupId(nativeGroup.id)
  return productGroups.find((group) => {
    const productNativeGroupId = group.nativeGroupId ?? nativeIdFromTabGroupId(group.id)
    if (nativeGroup.savedGroupId || group.savedGroupId) {
      return Boolean(nativeGroup.savedGroupId) && nativeGroup.savedGroupId === group.savedGroupId
    }
    // `radius.group.id` is the durable workspace identity. Older/native-minimal
    // snapshots may carry that identity before every project annotation has
    // been mirrored; an exact id match must still rebind the live group.
    if (nativeGroup.id === group.id) return true
    if (isProjectFolderTabGroup(nativeGroup) || isProjectFolderTabGroup(group)) {
      return (
        isProjectFolderTabGroup(nativeGroup) &&
        isProjectFolderTabGroup(group) &&
        nativeGroup.projectId === group.projectId
      )
    }
    return (
      typeof nativeGroupId === 'number' && nativeGroupId === productNativeGroupId
    )
  })
}

function overlayProductMetadataOnNativeGroup(
  nativeGroup: TabGroup,
  nativeSnapshot: NativeTabGroupSnapshot | undefined,
  productGroup: TabGroup | undefined,
): TabGroup {
  const pinned = productGroup?.pinned ?? nativeGroup.pinned
  const kind = productGroup?.kind ?? nativeGroup.kind
  const managed = productGroup?.managed ?? nativeGroup.managed
  const projectId = productGroup?.projectId ?? nativeGroup.projectId
  const workspaceKind = productGroup?.workspaceKind ?? nativeGroup.workspaceKind
  const savedGroupId = productGroup?.savedGroupId ?? nativeGroup.savedGroupId
  return {
    id: productGroup?.id ?? nativeGroup.id,
    ...(savedGroupId ? { savedGroupId } : {}),
    ...(typeof nativeGroup.nativeGroupId === 'number'
      ? { nativeGroupId: nativeGroup.nativeGroupId }
      : {}),
    name: typeof nativeSnapshot?.title === 'string' ? nativeSnapshot.title : nativeGroup.name,
    tabIds: [...nativeGroup.tabIds],
    collapsed: nativeSnapshot?.collapsed === true,
    ...(nativeSnapshot?.color ? { color: nativeSnapshot.color } : {}),
    createdAt: productGroup?.createdAt ?? nativeGroup.createdAt,
    ...(typeof nativeGroup.nativeOrderIndex === 'number'
      ? { nativeOrderIndex: nativeGroup.nativeOrderIndex }
      : {}),
    ...(pinned ? { pinned: true } : {}),
    ...(kind ? { kind } : {}),
    ...(managed ? { managed: true } : {}),
    ...(projectId ? { projectId } : {}),
    ...(workspaceKind ? { workspaceKind } : {}),
  }
}

/**
 * Converts one coherent Chromium snapshot into restorable session state.
 * Live order, selection, pinning, grouping, and group visuals come only from
 * the native snapshot. Radius contributes product metadata and durable empty
 * project groups, never alternate live membership.
 */
export function projectNativeTabSessionSnapshot(
  snapshot: {
    ids: readonly number[]
    activeTabId?: number | null
    states: readonly NativeTabSessionStateSnapshot[]
    groups: readonly NativeTabGroupSnapshot[]
    layout: TabSlotsState
    validation: { valid: boolean; issues?: readonly unknown[] }
  },
  productTabs: readonly NativeTabSessionProductTab[],
  productGroups: readonly TabGroup[],
  options: { excludeTabIds?: ReadonlySet<number> } = {},
): NativeTabSessionProjectionResult {
  const issues: NativeTabSessionProjectionIssue[] = []
  if (!snapshot.validation.valid) {
    issues.push({
      code: 'invalid-native-snapshot',
      message: 'Chromium rejected the current tab model snapshot.',
    })
  }

  const duplicateIds = snapshot.ids.filter((id, index) => snapshot.ids.indexOf(id) !== index)
  if (duplicateIds.length > 0) {
    issues.push({
      code: 'duplicate-native-tab-id',
      message: 'The native snapshot contains duplicate tab ids.',
      tabIds: [...new Set(duplicateIds)],
    })
  }

  const stateIds = snapshot.states.map((state) => state.id)
  if (
    stateIds.length !== snapshot.ids.length ||
    stateIds.some((id, index) => id !== snapshot.ids[index])
  ) {
    issues.push({
      code: 'native-state-order-mismatch',
      message: 'Native tab states do not exactly match the authoritative id order.',
    })
  }

  const highlightedIds = snapshot.states
    .filter((state) => state.highlighted === true)
    .map((state) => state.id)
  const explicitActiveTabId = typeof snapshot.activeTabId === 'number'
    ? snapshot.activeTabId
    : null
  const activeTabId = explicitActiveTabId !== null
    ? explicitActiveTabId
    : highlightedIds.length === 1
      ? highlightedIds[0]
      : null
  if (
    snapshot.ids.length > 0 &&
    (
      activeTabId === null ||
      !snapshot.ids.includes(activeTabId) ||
      !highlightedIds.includes(activeTabId)
    )
  ) {
    issues.push({
      code: 'invalid-native-active-tab',
      message: 'A non-empty native snapshot must identify one active tab among its highlighted tabs.',
      tabIds: highlightedIds,
    })
  }

  const excludeTabIds = options.excludeTabIds ?? new Set<number>()
  const urlLessTabIds = snapshot.states
    .filter((state) => !excludeTabIds.has(state.id))
    .filter((state) => typeof state.url !== 'string' || state.url.trim().length === 0)
    .map((state) => state.id)
  if (urlLessTabIds.length > 0) {
    issues.push({
      code: 'url-less-native-tab',
      message: 'The native snapshot contains tabs without a restorable URL.',
      tabIds: urlLessTabIds,
    })
  }

  const nativeGroupIds = new Set(
    snapshot.groups
      .map((group) => Number(group.groupId ?? group.id))
      .filter((groupId) => Number.isInteger(groupId) && groupId > 0),
  )
  const missingGroupIds = [...new Set(
    snapshot.states
      .map((state) => state.groupId)
      .filter((groupId): groupId is number => (
        typeof groupId === 'number' && groupId > 0 && !nativeGroupIds.has(groupId)
      )),
  )]
  if (missingGroupIds.length > 0) {
    issues.push({
      code: 'missing-native-group',
      message: `Native tab states reference missing groups: ${missingGroupIds.join(', ')}.`,
    })
  }

  if (issues.length > 0) return { ok: false, issues }

  const productTabById = new Map(productTabs.map((tab) => [tab.tabId, tab]))
  const tabs = snapshot.states.map((state) => {
    const productTab = productTabById.get(state.id)
    const nativeFavicons = state.favicons
      ?.map((favicon) => typeof favicon === 'string' ? favicon : '')
      .filter(Boolean)
    const favicons = productTab?.favicons?.length ? productTab.favicons : nativeFavicons
    const metadata = metadataWithNativePersistentTabIdentity(
      productTab?.metadata,
      state.metadata,
    )
    return {
      tabId: state.id,
      ...(Number.isSafeInteger(state.browserTabId) && (state.browserTabId as number) > 0
        ? { browserTabId: state.browserTabId as number }
        : {}),
      url: state.url as string,
      ...(state.title ? { title: state.title } : {}),
      ...(favicons?.length ? { favicons } : {}),
      ...(productTab?.navigationHistory ? { navigationHistory: productTab.navigationHistory } : {}),
      ...(state.pinned === true ? { pinned: true } : {}),
      ...(state.muted === true ? { muted: true } : {}),
      ...(state.frozen === true ? { frozen: true } : {}),
      ...(state.discarded === true ? { discarded: true } : {}),
      ...(state.autoDiscardable === false ? { autoDiscardable: false } : {}),
      ...(typeof state.openerTabId === 'number' && state.openerTabId > 0
        ? { openerTabId: state.openerTabId }
        : {}),
      ...(metadata !== undefined ? { metadata } : {}),
    }
  })

  const nativeGroupsById = new Map<number, NativeTabGroupSnapshot>()
  for (const group of snapshot.groups) {
    const nativeGroupId = Number(group.groupId ?? group.id)
    if (Number.isInteger(nativeGroupId) && nativeGroupId > 0) {
      nativeGroupsById.set(nativeGroupId, group)
    }
  }
  const liveNativeGroups = buildTabGroupsFromNativeSnapshots(
    snapshot.states.map((state) => ({
      tabId: state.id,
      groupId: typeof state.groupId === 'number' ? state.groupId : -1,
    })),
    snapshot.groups,
    productGroups,
  )
    .filter((group) => group.tabIds.length > 0)
    .map((group) => overlayProductMetadataOnNativeGroup(
      group,
      typeof group.nativeGroupId === 'number'
        ? nativeGroupsById.get(group.nativeGroupId)
        : undefined,
      matchingProductGroup(group, productGroups),
    ))

  const durableEmptyProjectGroups = productGroups
    .filter(isProjectFolderTabGroup)
    .filter((group) => !liveNativeGroups.some((nativeGroup) => (
      matchingProductGroup(nativeGroup, [group]) !== undefined
    )))
    .map((group, index) => {
      const emptyGroupOrderIndex = group.emptyGroupOrderIndex ?? group.nativeOrderIndex ?? index
      const emptyGroup = normalizeEmptyProjectFolderTabGroup(group)
      return {
        ...emptyGroup,
        emptyGroupOrderIndex,
      }
    })

  return {
    ok: true,
    value: {
      tabs,
      groups: removeDuplicateEmptyProjectFolderTabGroups([
        ...liveNativeGroups,
        ...durableEmptyProjectGroups,
      ]),
      activeTabId,
      layout: snapshot.layout,
    },
  }
}

export function defaultTabGroupName(groups: readonly TabGroup[]): string {
  return `Group ${groups.length + 1}`
}

export function createGroupWithTab(
  groups: readonly TabGroup[],
  tabId: number,
  name = defaultTabGroupName(groups),
  id = createTabGroupId(),
  options: Partial<Pick<
    TabGroup,
    'kind' | 'managed' | 'collapsed' | 'pinned' | 'projectId' | 'workspaceKind' | 'createdAt'
  >> = {},
): TabGroup[] {
  const withoutTab = groups
    .map((group) => ({
      ...group,
      tabIds: group.tabIds.filter((candidate) => candidate !== tabId),
    }))
    .filter(keepTabGroupAfterFiltering)
    .map(normalizeTabGroupAfterFiltering)

  return [
    ...withoutTab,
    {
      id,
      name,
      tabIds: [tabId],
      collapsed: options.collapsed ?? false,
      createdAt: options.createdAt ?? Date.now(),
      ...(options.kind ? { kind: options.kind } : {}),
      ...(options.managed !== undefined ? { managed: options.managed } : {}),
      ...(options.pinned !== undefined ? { pinned: options.pinned } : {}),
      ...(options.projectId ? { projectId: options.projectId } : {}),
      ...(options.workspaceKind ? { workspaceKind: options.workspaceKind } : {}),
    },
  ]
}

export function addTabToGroup(
  groups: readonly TabGroup[],
  tabId: number,
  groupId: string,
  tabIndex?: number,
): TabGroup[] {
  return moveTabGroupMembership(groups, tabId, { groupId, tabIndex })
}

export function nativeTabGroupTitleProperties(
  group: TabGroup,
  groups: readonly TabGroup[],
): { metadata: unknown; title: string } {
  return {
    metadata: nativeMetadataForGroup(group, groups),
    title: group.name,
  }
}

export function renameTabGroup(
  groups: readonly TabGroup[],
  groupId: string,
  rawName: string,
): TabGroup[] {
  const name = rawName.trim()
  return groups.map((group) =>
    group.id === groupId
      ? { ...group, name: name || group.name }
      : group,
  )
}

export function toggleTabGroupCollapsed(
  groups: readonly TabGroup[],
  groupId: string,
): TabGroup[] {
  return groups.map((group) =>
    group.id === groupId
      ? { ...group, collapsed: !group.collapsed }
      : group,
  )
}

export function reorderPinnedTabGroupOrder(
  groups: readonly TabGroup[],
  groupId: string,
  targetPinnedGroupIndex: number,
): TabGroup[] {
  const draggedGroup = groups.find((group) => group.id === groupId)
  if (!draggedGroup?.pinned) return [...groups]

  const pinnedGroupsWithoutDragged = groups.filter((group) =>
    group.pinned && group.id !== groupId
  )
  const clampedIndex = Math.max(
    0,
    Math.min(targetPinnedGroupIndex, pinnedGroupsWithoutDragged.length),
  )
  const nextPinnedGroups = [...pinnedGroupsWithoutDragged]
  nextPinnedGroups.splice(clampedIndex, 0, draggedGroup)

  let pinnedIndex = 0
  return groups.map((group) => {
    if (!group.pinned) return group
    return nextPinnedGroups[pinnedIndex++] ?? group
  })
}

export function shouldCommitPinnedTabReorderOnRelease({
  finalPinnedDropIndex,
  releasedInPinnedDropZone,
  sourcePinned,
  stageAtRelease,
}: {
  finalPinnedDropIndex: number | null
  releasedInPinnedDropZone: boolean
  sourcePinned: boolean
  stageAtRelease: 'lifting' | 'pressed' | 'reordering'
}): boolean {
  return (
    sourcePinned &&
    stageAtRelease !== 'pressed' &&
    releasedInPinnedDropZone &&
    finalPinnedDropIndex !== null
  )
}

export function tabToActivateAfterClosingTabGroup(
  orderedTabIds: readonly number[],
  activeTabId: number | null,
  closingTabIds: ReadonlySet<number>,
): number | null {
  const remainingTabIds = orderedTabIds.filter((tabId) => !closingTabIds.has(tabId))
  if (remainingTabIds.length === 0) return null
  if (activeTabId !== null && !closingTabIds.has(activeTabId)) return activeTabId

  const activeIndex = activeTabId === null ? -1 : orderedTabIds.indexOf(activeTabId)
  if (activeIndex < 0) return remainingTabIds[0]

  return (
    orderedTabIds.slice(activeIndex + 1).find((tabId) => !closingTabIds.has(tabId)) ??
    orderedTabIds.slice(0, activeIndex).reverse().find((tabId) => !closingTabIds.has(tabId)) ??
    null
  )
}

export function ungroupTab(groups: readonly TabGroup[], tabId: number): TabGroup[] {
  return moveTabGroupMembership(groups, tabId, null)
}

export function deleteTabGroup(groups: readonly TabGroup[], groupId: string): TabGroup[] {
  return groups.filter((group) => group.id !== groupId)
}

export function pruneTabGroups(
  groups: readonly TabGroup[],
  orderedTabIds: readonly number[],
): TabGroup[] {
  const tabOrderIndex = new Map(orderedTabIds.map((tabId, index) => [tabId, index]))
  // Index membership once, then visit native order once. Scanning all native
  // IDs with group.tabIds.includes for every group was O(tabs * memberships).
  // Index group positions (not identities): overlapping/duplicate group
  // records must retain the same independent membership as the old filter.
  const groupIndicesByTabId = new Map<number, number[]>()
  const orderedMembers = groups.map(() => [] as number[])
  groups.forEach((group, index) => {
    for (const tabId of new Set(group.tabIds)) {
      if (!tabOrderIndex.has(tabId)) continue
      const indices = groupIndicesByTabId.get(tabId)
      if (indices) indices.push(index)
      else groupIndicesByTabId.set(tabId, [index])
    }
  })
  for (const tabId of orderedTabIds) {
    for (const index of groupIndicesByTabId.get(tabId) ?? []) orderedMembers[index].push(tabId)
  }
  const retainedGroups = groups
    .map((group, index) => ({
      ...group,
      tabIds: orderedMembers[index],
    }))
    .filter(keepTabGroupAfterFiltering)
    .map(normalizeTabGroupAfterFiltering)
    .map((group, originalIndex) => ({ group, originalIndex }))

  const sortIndexFor = (entry: { group: TabGroup; originalIndex: number }): number => {
    if (entry.group.tabIds.length > 0) {
      return Math.min(
        ...entry.group.tabIds.map((tabId) => tabOrderIndex.get(tabId) ?? Number.MAX_SAFE_INTEGER),
      )
    }
    if (
      typeof entry.group.emptyGroupOrderIndex === 'number' &&
      Number.isFinite(entry.group.emptyGroupOrderIndex)
    ) {
      return entry.group.emptyGroupOrderIndex
    }
    const previousLiveGroup = retainedGroups
      .slice(0, entry.originalIndex)
      .reverse()
      .find((candidate) => candidate.group.tabIds.length > 0)
    if (previousLiveGroup) {
      return sortIndexFor(previousLiveGroup) + 0.5
    }
    const nextLiveGroup = retainedGroups
      .slice(entry.originalIndex + 1)
      .find((candidate) => candidate.group.tabIds.length > 0)
    if (nextLiveGroup) {
      return sortIndexFor(nextLiveGroup) - 0.5
    }
    return Number.MAX_SAFE_INTEGER
  }

  const nextGroups = retainedGroups
    .sort((left, right) => {
      if (
        typeof left.group.nativeOrderIndex === 'number' &&
        typeof right.group.nativeOrderIndex === 'number'
      ) {
        return left.group.nativeOrderIndex - right.group.nativeOrderIndex ||
          left.originalIndex - right.originalIndex
      }
      const leftIndex = sortIndexFor(left)
      const rightIndex = sortIndexFor(right)
      const indexDelta = leftIndex - rightIndex
      if (indexDelta !== 0) return indexDelta

      // An empty project frame anchored at index N occupies the boundary
      // immediately before the tab/group that starts at N. Generic native
      // reconciliation builds live groups before product-only empty records,
      // so using merge order as the tie-breaker moved the empty frame below
      // that tab after unrelated activation/close events.
      const leftIsEmptyBoundary = left.group.tabIds.length === 0 &&
        typeof left.group.emptyGroupOrderIndex === 'number' &&
        Number.isFinite(left.group.emptyGroupOrderIndex)
      const rightIsEmptyBoundary = right.group.tabIds.length === 0 &&
        typeof right.group.emptyGroupOrderIndex === 'number' &&
        Number.isFinite(right.group.emptyGroupOrderIndex)
      if (leftIsEmptyBoundary !== rightIsEmptyBoundary) {
        const emptyEntry = leftIsEmptyBoundary ? left : right
        const liveEntry = leftIsEmptyBoundary ? right : left
        if (
          isProjectFolderTabGroup(emptyEntry.group) &&
          !isProjectFolderTabGroup(liveEntry.group)
        ) {
          return leftIsEmptyBoundary ? -1 : 1
        }
      }
      return left.originalIndex - right.originalIndex
    })
    .map((entry) => entry.group)
  return removeDuplicateEmptyProjectFolderTabGroups(nextGroups)
}

export function preserveEmptyProjectFolderOrderAfterRemovingTabs(
  previousGroups: readonly TabGroup[],
  nextGroups: readonly TabGroup[],
  orderedTabIdsBeforeRemoval: readonly number[],
  removedTabIds: readonly number[],
): TabGroup[] {
  const removed = new Set(removedTabIds)
  const orderIndexByTabId = new Map(orderedTabIdsBeforeRemoval.map((tabId, index) => [tabId, index]))
  const previousById = new Map(previousGroups.map((group) => [group.id, group]))

  return nextGroups.map((group) => {
    if (
      group.tabIds.length > 0 ||
      !isProjectFolderTabGroup(group)
    ) {
      return group
    }
    const previous = previousById.get(group.id)
    if (!previous || previous.tabIds.length === 0) return group
    if (!previous.tabIds.every((tabId) => removed.has(tabId))) return group
    if (
      typeof previous.emptyGroupOrderIndex === 'number' &&
      Number.isFinite(previous.emptyGroupOrderIndex)
    ) {
      return {
        ...group,
        emptyGroupOrderIndex: previous.emptyGroupOrderIndex,
      }
    }

    const removedOrderIndices = previous.tabIds
      .map((tabId) => orderIndexByTabId.get(tabId))
      .filter((index): index is number => typeof index === 'number')
    if (removedOrderIndices.length === 0) return group

    return {
      ...group,
      emptyGroupOrderIndex: Math.min(...removedOrderIndices),
    }
  })
}

/**
 * A tab close changes membership, not workspace group-record order. Native
 * snapshots cannot encode the position of a group once its last member is
 * gone, so a generic close fold must retain the surviving durable records in
 * their pre-close order and only append genuinely new native groups.
 */
export function preserveTabGroupRecordOrder(
  previousGroups: readonly TabGroup[],
  nextGroups: readonly TabGroup[],
): TabGroup[] {
  const nextById = new Map(nextGroups.map((group) => [group.id, group]))
  const seen = new Set<string>()
  const ordered: TabGroup[] = []
  for (const previous of previousGroups) {
    const next = nextById.get(previous.id)
    if (!next) continue
    ordered.push(next)
    seen.add(next.id)
  }
  for (const next of nextGroups) {
    if (seen.has(next.id)) continue
    ordered.push(next)
  }
  return ordered
}

export function pruneTabGroupsAfterRemovingTabs(
  groups: readonly TabGroup[],
  orderedTabIdsBeforeRemoval: readonly number[],
  removedTabIds: readonly number[],
): TabGroup[] {
  const removed = new Set(removedTabIds)
  const orderedTabIdsAfterRemoval = orderedTabIdsBeforeRemoval.filter((tabId) => !removed.has(tabId))
  const live = new Set(orderedTabIdsAfterRemoval)
  // A close is not a reorder operation. Preserve the existing group array
  // exactly and only update membership for the tabs that disappeared. Using
  // the general pruneTabGroups() sorter here allowed stale nativeOrderIndex
  // values (or a newly empty project folder) to move unrelated groups during
  // Cmd+W. Native reorder/group transactions remain the only paths that may
  // change group order.
  const pruned = groups
    .map((group) => ({
      ...group,
      tabIds: group.tabIds.filter((tabId) => live.has(tabId)),
    }))
    .filter(keepTabGroupAfterFiltering)
    .map(normalizeTabGroupAfterFiltering)
  return preserveEmptyProjectFolderOrderAfterRemovingTabs(
    groups,
    removeDuplicateEmptyProjectFolderTabGroups(pruned),
    orderedTabIdsBeforeRemoval,
    removedTabIds,
  )
}

function isManagedProjectTabGroup(group: TabGroup): boolean {
  return group.managed === true && typeof group.projectId === 'string'
}

function isNativeBackedTabGroup(group: TabGroup): boolean {
  return typeof group.nativeGroupId === 'number' || nativeIdFromTabGroupId(group.id) !== null
}

function nativeBackedTabGroupIdentity(group: TabGroup): string | null {
  const nativeGroupId = group.nativeGroupId ?? nativeIdFromTabGroupId(group.id)
  if (typeof nativeGroupId === 'number') return `native:${nativeGroupId}`
  return null
}

function shouldPreserveProductTabGroupForNativeMerge(group: TabGroup): boolean {
  return (
    group.managed === true ||
    group.kind === 'project-chat' ||
    (group.pinned === true && !isNativeBackedTabGroup(group))
  )
}

export function mergeNativeAndProductTabGroups(
  previousGroups: readonly TabGroup[],
  nativeGroups: readonly TabGroup[],
  orderedTabIds: readonly number[],
): TabGroup[] {
  const liveTabIds = new Set(orderedTabIds)
  const preservedProductGroups = previousGroups.filter(shouldPreserveProductTabGroupForNativeMerge)
  const nativeMatchByProductGroup = new Map<TabGroup, TabGroup>()
  for (const productGroup of preservedProductGroups) {
    const nativeGroup = nativeGroups.find((candidate) => (
      matchingProductGroup(candidate, [productGroup]) !== undefined
    ))
    if (nativeGroup) nativeMatchByProductGroup.set(productGroup, nativeGroup)
  }
  const productTabIds = new Set(
    preservedProductGroups
      // A matched native group owns its membership. Product-only groups still
      // reserve their tabs from unrelated native groups until they are
      // materialized through an explicit native mutation.
      .filter((group) => !nativeMatchByProductGroup.has(group))
      .flatMap((group) => group.tabIds)
      .filter((tabId) => liveTabIds.has(tabId)),
  )

  const nativeWithoutProductTabs = nativeGroups
    .map((group) => ({
      ...group,
      tabIds: group.tabIds.filter((tabId) =>
        liveTabIds.has(tabId) && !productTabIds.has(tabId)),
    }))
    .filter(keepTabGroupAfterFiltering)
    .map(normalizeTabGroupAfterFiltering)

  const nativeGroupedTabIds = new Set(
    nativeWithoutProductTabs.flatMap((group) => group.tabIds),
  )
  const productGroups = preservedProductGroups
    .map((group) => ({
      ...group,
      tabIds: group.tabIds.filter((tabId) =>
        liveTabIds.has(tabId) && !nativeGroupedTabIds.has(tabId)),
    }))
    .filter(keepTabGroupAfterFiltering)
    .map(normalizeTabGroupAfterFiltering)
    .map((group, index) => {
      const nativeGroup = nativeGroups.find((candidate) => (
        matchingProductGroup(candidate, [group]) !== undefined
      ))
      if (!nativeGroup) {
        if (isProjectFolderTabGroup(group) && isNativeBackedTabGroup(group)) {
          const emptyGroupOrderIndex =
            group.emptyGroupOrderIndex ?? group.nativeOrderIndex ?? index
          return {
            ...normalizeEmptyProjectFolderTabGroup(group),
            emptyGroupOrderIndex,
          }
        }
        return group
      }
      if (group.tabIds.length === 0 && !group.savedGroupId) {
        return nativeGroup
      }

      const tabIds = orderedTabIds.filter((tabId) =>
        group.tabIds.includes(tabId) || nativeGroup.tabIds.includes(tabId))
      const nextGroup = {
        ...group,
        name: nativeGroup.name,
        tabIds,
        collapsed: nativeGroup.collapsed,
        color: nativeGroup.color,
        nativeGroupId: nativeGroup.nativeGroupId,
        nativeOrderIndex: nativeGroup.nativeOrderIndex,
      }
      if (nextGroup.color === undefined) delete nextGroup.color
      if (nextGroup.nativeGroupId === undefined) delete nextGroup.nativeGroupId
      if (nextGroup.nativeOrderIndex === undefined) delete nextGroup.nativeOrderIndex
      if (tabIds.length > 0) {
        delete nextGroup.emptyGroupOrderIndex
      } else if (
        typeof group.emptyGroupOrderIndex !== 'number' &&
        typeof nativeGroup.emptyGroupOrderIndex === 'number'
      ) {
        nextGroup.emptyGroupOrderIndex = nativeGroup.emptyGroupOrderIndex
      }
      return nextGroup
    })
  const productGroupIdentities = new Set(
    productGroups
      .map(nativeBackedTabGroupIdentity)
      .filter((identity): identity is string => identity !== null),
  )
  const mergedGroups = [
    ...nativeWithoutProductTabs.filter((group) => (
      !isManagedProjectTabGroup(group) &&
      !productGroupIdentities.has(nativeBackedTabGroupIdentity(group) ?? '')
    )),
    ...productGroups,
  ]
  return pruneTabGroups(mergedGroups, orderedTabIds)
}

export function reconcileProjectChatTabGroups(
  groups: readonly TabGroup[],
  orderedTabIds: readonly number[],
  projectGroups: readonly {
    name: string
    projectId: string
    tabIds: readonly number[]
    workspaceKind?: BrowserShellWorkspaceKind
  }[],
  now = Date.now(),
): TabGroup[] {
  const liveTabIds = new Set(orderedTabIds)
  const projectGroupById = new Map(
    projectGroups
      .map((group) => ({
        ...group,
        tabIds: group.tabIds.filter((tabId) => liveTabIds.has(tabId)),
      }))
      .filter((group) => group.projectId && group.tabIds.length > 0)
      .map((group) => [group.projectId, group]),
  )
  const projectTabIds = new Set(
    Array.from(projectGroupById.values()).flatMap((group) => group.tabIds),
  )
  const nextGroups: TabGroup[] = []

  for (const group of groups) {
    if (isManagedProjectTabGroup(group)) {
      continue
    }
    const tabIds = group.tabIds.filter((tabId) => liveTabIds.has(tabId) && !projectTabIds.has(tabId))
    const nextGroup = { ...group, tabIds }
    if (!keepTabGroupAfterFiltering(nextGroup)) continue
    nextGroups.push(normalizeTabGroupAfterFiltering(nextGroup))
  }

  const tabOrderIndex = new Map(orderedTabIds.map((tabId, index) => [tabId, index]))
  const orderedProjectGroups = Array.from(projectGroupById.values()).sort((left, right) => {
    const leftIndex = Math.min(
      ...left.tabIds.map((tabId) => tabOrderIndex.get(tabId) ?? Number.MAX_SAFE_INTEGER),
    )
    const rightIndex = Math.min(
      ...right.tabIds.map((tabId) => tabOrderIndex.get(tabId) ?? Number.MAX_SAFE_INTEGER),
    )
    return leftIndex - rightIndex
  })

  for (const projectGroup of orderedProjectGroups) {
    const existing = groups.find((group) =>
      isManagedProjectTabGroup(group) &&
      group.projectId === projectGroup.projectId
    )
    nextGroups.push({
      id: existing?.id ?? projectChatGroupId(projectGroup.projectId),
      ...(existing?.savedGroupId ? { savedGroupId: existing.savedGroupId } : {}),
      ...(typeof existing?.nativeGroupId === 'number' ? { nativeGroupId: existing.nativeGroupId } : {}),
      ...(typeof existing?.nativeOrderIndex === 'number'
        ? { nativeOrderIndex: existing.nativeOrderIndex }
        : {}),
      name: projectGroup.name,
      tabIds: orderedTabIds.filter((tabId) => projectGroup.tabIds.includes(tabId)),
      collapsed: existing?.collapsed ?? false,
      createdAt: existing?.createdAt ?? now,
      pinned: true,
      kind: 'project-chat',
      managed: true,
      projectId: projectGroup.projectId,
      ...(projectGroup.workspaceKind ? { workspaceKind: projectGroup.workspaceKind } : {}),
    })
  }

  const pruned = pruneTabGroups(nextGroups, orderedTabIds)
  return tabGroupsEqual(groups, pruned) ? groups as TabGroup[] : pruned
}

function tabGroupsEqual(left: readonly TabGroup[], right: readonly TabGroup[]): boolean {
  if (left.length !== right.length) return false
  return left.every((leftGroup, index) => {
    const rightGroup = right[index]
    return (
      leftGroup.id === rightGroup.id &&
      leftGroup.savedGroupId === rightGroup.savedGroupId &&
      leftGroup.name === rightGroup.name &&
      leftGroup.nameLoading === rightGroup.nameLoading &&
      leftGroup.nameGeneration === rightGroup.nameGeneration &&
      leftGroup.nativeGroupId === rightGroup.nativeGroupId &&
      leftGroup.collapsed === rightGroup.collapsed &&
      leftGroup.color === rightGroup.color &&
      leftGroup.createdAt === rightGroup.createdAt &&
      leftGroup.pinned === rightGroup.pinned &&
      leftGroup.nativeOrderIndex === rightGroup.nativeOrderIndex &&
      leftGroup.kind === rightGroup.kind &&
      leftGroup.managed === rightGroup.managed &&
      leftGroup.projectId === rightGroup.projectId &&
      leftGroup.workspaceKind === rightGroup.workspaceKind &&
      leftGroup.emptyGroupOrderIndex === rightGroup.emptyGroupOrderIndex &&
      leftGroup.tabIds.length === rightGroup.tabIds.length &&
      leftGroup.tabIds.every((tabId, tabIndex) => tabId === rightGroup.tabIds[tabIndex])
    )
  })
}

export function groupIdForTab(groups: readonly TabGroup[], tabId: number): string | null {
  return groups.find((group) => group.tabIds.includes(tabId))?.id ?? null
}

export function buildGroupedTabRenderItems<TabEntry>(
  entries: readonly TabEntry[],
  groups: readonly TabGroup[],
  getTabId: (entry: TabEntry) => number,
): GroupedTabRenderItem<TabEntry>[] {
  const groupByTabId = new Map<number, TabGroup>()
  for (const group of groups) {
    for (const tabId of group.tabIds) {
      groupByTabId.set(tabId, group)
    }
  }

  const renderedGroups = new Set<string>()
  const items: GroupedTabRenderItem<TabEntry>[] = []

  for (const entry of entries) {
    const tabId = getTabId(entry)
    const group = groupByTabId.get(tabId) ?? null
    if (!group) {
      items.push({ kind: 'tab', entry, group: null })
      continue
    }

    if (!renderedGroups.has(group.id)) {
      const groupOrder = new Map(group.tabIds.map((groupTabId, index) => [groupTabId, index]))
      const groupEntries = entries.filter((candidate) =>
        group.tabIds.includes(getTabId(candidate)),
      ).sort((left, right) =>
        (groupOrder.get(getTabId(left)) ?? Number.MAX_SAFE_INTEGER) -
        (groupOrder.get(getTabId(right)) ?? Number.MAX_SAFE_INTEGER),
      )
      items.push({
        kind: 'group',
        group,
        tabs: groupEntries,
        representativeTab: groupEntries[0] ?? null,
      })
      renderedGroups.add(group.id)
    }

    if (!group.collapsed) {
      items.push({ kind: 'tab', entry, group })
    }
  }

  return items
}

export function buildSidebarTabGroupSlots<TabEntry>(
  entries: readonly TabEntry[],
  groups: readonly TabGroup[],
  getTabId: (entry: TabEntry) => number,
): SidebarTabGroupSlot<TabEntry>[] {
  const renderGroups = removeDuplicateEmptyProjectFolderTabGroups(groups)
  const groupByTabId = new Map<number, TabGroup>()
  for (const group of renderGroups) {
    for (const tabId of group.tabIds) {
      groupByTabId.set(tabId, group)
    }
  }

  const renderedGroups = new Set<string>()
  const slots: SidebarTabGroupSlot<TabEntry>[] = []

  for (const entry of entries) {
    const tabId = getTabId(entry)
    const group = groupByTabId.get(tabId) ?? null
    if (!group) {
      slots.push({ kind: 'ungrouped-tab-slot', entry, tabId })
      continue
    }

    if (renderedGroups.has(group.id)) {
      continue
    }
    renderedGroups.add(group.id)

    const groupOrder = new Map(group.tabIds.map((groupTabId, index) => [groupTabId, index]))
    const groupEntries = entries.filter((candidate) =>
      group.tabIds.includes(getTabId(candidate)),
    ).sort((left, right) =>
      (groupOrder.get(getTabId(left)) ?? Number.MAX_SAFE_INTEGER) -
      (groupOrder.get(getTabId(right)) ?? Number.MAX_SAFE_INTEGER),
    )
    slots.push({
      kind: 'group-title-slot',
      group,
      tabs: groupEntries,
      representativeTab: groupEntries[0] ?? null,
    })
    if (group.collapsed) {
      continue
    }
    for (let index = 0; index < groupEntries.length; index++) {
      const groupEntry = groupEntries[index]
      slots.push({
        kind: 'group-tab-slot',
        entry: groupEntry,
        group,
        groupTabIndex: index,
        tabId: getTabId(groupEntry),
      })
    }
  }

  const insertEmptyProjectFolderSlot = (group: TabGroup, groupIndex: number) => {
    const placeholderGroup = normalizeEmptyProjectFolderTabGroup(group)
    if (
      !placeholderGroup.pinned &&
      typeof placeholderGroup.emptyGroupOrderIndex === 'number' &&
      Number.isFinite(placeholderGroup.emptyGroupOrderIndex)
    ) {
      const targetOrderIndex = Math.max(0, Math.floor(placeholderGroup.emptyGroupOrderIndex))
      let orderIndex = 0
      for (let slotIndex = 0; slotIndex < slots.length; slotIndex++) {
        const slot = slots[slotIndex]
        const visibleTabCount =
          slot.kind === 'ungrouped-tab-slot' || slot.kind === 'group-tab-slot'
            ? 1
            : placeholderGroup.id !== slot.group.id &&
              slot.group.tabIds.length === 0 &&
              isProjectFolderTabGroup(slot.group)
              ? 1
              : slot.group.collapsed
              ? slot.tabs.length
              : 0
        if (targetOrderIndex <= orderIndex) {
          slots.splice(slotIndex, 0, {
            kind: 'group-title-slot',
            group: placeholderGroup,
            tabs: [],
            representativeTab: null,
          })
          return
        }
        orderIndex += visibleTabCount
      }
      slots.splice(slots.length, 0, {
        kind: 'group-title-slot',
        group: placeholderGroup,
        tabs: [],
        representativeTab: null,
      })
      return
    }

    const previousGroupIds = new Set(renderGroups.slice(0, groupIndex).map((candidate) => candidate.id))
    for (let slotIndex = slots.length - 1; slotIndex >= 0; slotIndex--) {
      const slot = slots[slotIndex]
      if (
        (slot.kind === 'group-title-slot' || slot.kind === 'group-tab-slot') &&
        previousGroupIds.has(slot.group.id)
      ) {
        slots.splice(slotIndex + 1, 0, {
          kind: 'group-title-slot',
          group: placeholderGroup,
          tabs: [],
          representativeTab: null,
        })
        return
      }
    }

    const nextGroupIds = new Set(renderGroups.slice(groupIndex + 1).map((candidate) => candidate.id))
    const nextGroupSlotIndex = slots.findIndex((slot) =>
      (slot.kind === 'group-title-slot' || slot.kind === 'group-tab-slot') &&
      nextGroupIds.has(slot.group.id)
    )
    slots.splice(nextGroupSlotIndex >= 0 ? nextGroupSlotIndex : slots.length, 0, {
      kind: 'group-title-slot',
      group: placeholderGroup,
      tabs: [],
      representativeTab: null,
    })
  }

  for (let groupIndex = 0; groupIndex < renderGroups.length; groupIndex++) {
    const group = renderGroups[groupIndex]
    if (renderedGroups.has(group.id) || !isProjectFolderTabGroup(group)) {
      continue
    }
    insertEmptyProjectFolderSlot(group, groupIndex)
    renderedGroups.add(group.id)
  }

  return slots
}

export function resolveSidebarSlotDropTarget<TabEntry, Slot extends SidebarTabGroupSlot<TabEntry>>(
  slots: readonly Slot[],
  draggedTabIds: readonly number[],
  pointerY: number,
  bottomExitBufferPx: number,
  getSlotTabIds: (slot: Slot) => readonly number[],
  getSlotRect: (slot: Slot) => SidebarTabGroupSlotRect | null,
  options: {
    bottomExitGroupId?: string | null
    canDropOnGroupTitle?: (slot: Extract<Slot, { kind: 'group-title-slot' }>) => boolean
    draggedSlotBoundaryOffsetPx?: number
    groupTitleTopEntryInsetPx?: number
  } = {},
): { orderIndex: number; targetGroup: TabGroupMembershipTarget } {
  const draggedSet = new Set(draggedTabIds)
  let orderIndex = 0
  let targetGroup: Exclude<TabGroupMembershipTarget, null> | null = null
  let previousSlotRect: SidebarTabGroupSlotRect | null = null
  const groupTabIndexByGroupId = new Map<string, number>()

  for (const slot of slots) {
    const rect = getSlotRect(slot)
    if (!rect) {
      continue
    }

    const slotGroupId =
      slot.kind === 'group-title-slot' || slot.kind === 'group-tab-slot'
        ? slot.group.id
        : null
    const slotTabIds = getSlotTabIds(slot)
    const visibleSlotTabCount = slotTabIds.filter((tabId) => !draggedSet.has(tabId)).length
    // Only fully-dragged slots vanish from the strip during the drag. A
    // partially-dragged split slot keeps its residual leaves rendered, so it
    // must keep contributing its visible leaf count to the order index below.
    if (visibleSlotTabCount === 0 && slotTabIds.some((tabId) => draggedSet.has(tabId))) {
      const draggedSlotBoundaryOffsetPx =
        options.draggedSlotBoundaryOffsetPx ?? rect.height / 2
      if (targetGroup && slotGroupId === targetGroup.groupId) {
        previousSlotRect = rect
      } else if (targetGroup && pointerY >= rect.top + draggedSlotBoundaryOffsetPx) {
        targetGroup = null
      } else if (targetGroup) {
        previousSlotRect = rect
      }
      continue
    }

    const collapsedGroupOrderTabIds =
      slot.kind === 'group-title-slot' && slot.group.collapsed
        ? slot.group.tabIds.filter((tabId) => !draggedSet.has(tabId))
        : null

    if (
      targetGroup &&
      targetGroup.groupId === options.bottomExitGroupId &&
      slotGroupId !== targetGroup.groupId &&
      previousSlotRect &&
      pointerY >= previousSlotRect.bottom + bottomExitBufferPx
    ) {
      targetGroup = null
    }

    const midpoint = rect.top + rect.height / 2
    const isEmptyGroupTitleSlot =
      slot.kind === 'group-title-slot' &&
      slot.group.tabIds.length === 0 &&
      slot.tabs.length === 0
    if (isEmptyGroupTitleSlot) {
      if (pointerY >= rect.top && pointerY < rect.bottom) {
        if (options.canDropOnGroupTitle?.(slot as Extract<Slot, { kind: 'group-title-slot' }>) === false) {
          return { orderIndex, targetGroup: null }
        }
        return {
          orderIndex,
          targetGroup: { groupId: slot.group.id, tabIndex: 0 },
        }
      }
      if (pointerY < rect.top) {
        return { orderIndex, targetGroup }
      }
      targetGroup = null
      previousSlotRect = rect
      continue
    }

    const topEntryBoundary =
      slot.kind === 'group-title-slot'
        ? rect.top + (options.groupTitleTopEntryInsetPx ?? 0)
        : rect.top
    if (slot.kind === 'group-title-slot' && pointerY >= topEntryBoundary && pointerY < midpoint) {
      if (options.canDropOnGroupTitle?.(slot as Extract<Slot, { kind: 'group-title-slot' }>) === false) {
        return { orderIndex, targetGroup: null }
      }
      return {
        orderIndex,
        targetGroup: { groupId: slot.group.id, tabIndex: 0 },
      }
    }
    if (pointerY < midpoint) {
      return { orderIndex, targetGroup }
    }

    if (slot.kind === 'group-title-slot') {
      const collapsedGroupOrderCount = collapsedGroupOrderTabIds?.length ?? 0
      groupTabIndexByGroupId.set(slot.group.id, collapsedGroupOrderCount)
      if (options.canDropOnGroupTitle?.(slot as Extract<Slot, { kind: 'group-title-slot' }>) === false) {
        orderIndex += collapsedGroupOrderCount || slotTabIds.length
        targetGroup = null
        previousSlotRect = rect
        continue
      }
      if (collapsedGroupOrderCount > 0) {
        orderIndex += collapsedGroupOrderCount
        targetGroup = { groupId: slot.group.id, tabIndex: collapsedGroupOrderCount }
        previousSlotRect = rect
        continue
      }
      targetGroup = { groupId: slot.group.id, tabIndex: 0 }
      previousSlotRect = rect
      continue
    }

    orderIndex += visibleSlotTabCount
    if (slot.kind === 'group-tab-slot') {
      const nextGroupTabIndex =
        (groupTabIndexByGroupId.get(slot.group.id) ?? slot.groupTabIndex) + visibleSlotTabCount
      groupTabIndexByGroupId.set(slot.group.id, nextGroupTabIndex)
      targetGroup = { groupId: slot.group.id, tabIndex: nextGroupTabIndex }
    } else {
      targetGroup = null
    }
    previousSlotRect = rect
  }

  if (
    targetGroup &&
    previousSlotRect &&
    pointerY >= previousSlotRect.bottom + bottomExitBufferPx
  ) {
    targetGroup = null
  }

  return { orderIndex, targetGroup }
}

export function moveTabGroupMembership(
  groups: readonly TabGroup[],
  tabId: number,
  target: TabGroupMembershipTarget,
): TabGroup[] {
  return groups
    .map((group) => {
      const tabIds = group.tabIds.filter((candidate) => candidate !== tabId)
      if (!target || group.id !== target.groupId) {
        return { ...group, tabIds }
      }

      const targetIndex = Math.max(
        0,
        Math.min(tabIds.length, Math.floor(target.tabIndex ?? tabIds.length)),
      )
      const nextGroup = {
        ...group,
        collapsed: false,
        tabIds: [
          ...tabIds.slice(0, targetIndex),
          tabId,
          ...tabIds.slice(targetIndex),
        ],
      }
      delete nextGroup.emptyGroupOrderIndex
      return nextGroup
    })
    .filter(keepTabGroupAfterFiltering)
    .map(normalizeTabGroupAfterFiltering)
}

export function moveTabGroupMembershipBlock(
  groups: readonly TabGroup[],
  tabIds: readonly number[],
  target: TabGroupMembershipTarget,
): TabGroup[] {
  const initialGroups = groups.map((group) => ({ ...group, tabIds: [...group.tabIds] }))
  return tabIds.reduce((nextGroups, tabId, tabIndex) => {
    const membershipTarget = target
      ? {
          ...target,
          tabIndex: target.tabIndex === undefined
            ? undefined
            : target.tabIndex + tabIndex,
        }
      : null
    return moveTabGroupMembership(nextGroups, tabId, membershipTarget)
  }, initialGroups)
}

export function orderTabIdsForGroupTabIndex(
  orderedTabIds: readonly number[],
  movingTabIds: readonly number[],
  targetGroupTabIds: readonly number[],
  targetGroupTabIndex?: number,
): number[] {
  const movingSet = new Set(movingTabIds)
  const liveMovingTabIds = orderedTabIds.filter((tabId) => movingSet.has(tabId))
  if (liveMovingTabIds.length === 0) return [...orderedTabIds]

  const remainingTabIds = orderedTabIds.filter((tabId) => !movingSet.has(tabId))
  const liveTargetGroupTabIds = targetGroupTabIds.filter((tabId) =>
    !movingSet.has(tabId) && remainingTabIds.includes(tabId)
  )
  const targetGroupIndex = Math.max(
    0,
    Math.min(
      liveTargetGroupTabIds.length,
      Math.floor(targetGroupTabIndex ?? liveTargetGroupTabIds.length),
    ),
  )
  const beforeTabId = liveTargetGroupTabIds[targetGroupIndex]
  if (beforeTabId !== undefined) {
    const insertionIndex = remainingTabIds.indexOf(beforeTabId)
    if (insertionIndex >= 0) {
      return [
        ...remainingTabIds.slice(0, insertionIndex),
        ...liveMovingTabIds,
        ...remainingTabIds.slice(insertionIndex),
      ]
    }
  }

  const lastGroupTabId = liveTargetGroupTabIds[liveTargetGroupTabIds.length - 1]
  const insertionIndex = lastGroupTabId === undefined
    ? remainingTabIds.length
    : remainingTabIds.indexOf(lastGroupTabId) + 1
  return [
    ...remainingTabIds.slice(0, insertionIndex),
    ...liveMovingTabIds,
    ...remainingTabIds.slice(insertionIndex),
  ]
}

function resolveEmptyProjectFolderGroupInsertionIndex(
  orderedTabIds: readonly number[],
  movingTabIds: readonly number[],
  groups: readonly TabGroup[],
  targetGroupId: string,
): number | null {
  const targetGroup = groups.find((group) => group.id === targetGroupId)
  if (
    !targetGroup ||
    targetGroup.tabIds.length > 0 ||
    !isProjectFolderTabGroup(targetGroup)
  ) {
    return null
  }

  const movingSet = new Set(movingTabIds)
  const remainingTabIds = orderedTabIds.filter((tabId) => !movingSet.has(tabId))
  const slots = buildSidebarTabGroupSlots(remainingTabIds, groups, (tabId) => tabId)
  let insertionIndex = 0

  for (const slot of slots) {
    if (slot.kind === 'group-title-slot' && slot.group.id === targetGroupId) {
      return insertionIndex
    }

    if (slot.kind === 'ungrouped-tab-slot' || slot.kind === 'group-tab-slot') {
      insertionIndex += 1
      continue
    }

    if (slot.group.collapsed && slot.group.tabIds.length > 0) {
      insertionIndex += slot.tabs.length
    }
  }

  if (
    typeof targetGroup.emptyGroupOrderIndex === 'number' &&
    Number.isFinite(targetGroup.emptyGroupOrderIndex)
  ) {
    return Math.max(
      0,
      Math.min(remainingTabIds.length, Math.floor(targetGroup.emptyGroupOrderIndex)),
    )
  }

  return null
}

function pinnedGroupTabIdsFor(groups: readonly TabGroup[]): Set<number> {
  const pinnedGroupTabIds = new Set<number>()
  for (const group of groups) {
    if (!group.pinned) continue
    for (const tabId of group.tabIds) pinnedGroupTabIds.add(tabId)
  }
  return pinnedGroupTabIds
}

function normalTabFrameIds(
  orderedTabIds: readonly number[],
  pinnedTabIds: readonly number[],
  groups: readonly TabGroup[],
): number[] {
  const pinnedTabIdSet = new Set(pinnedTabIds)
  const pinnedGroupTabIds = pinnedGroupTabIdsFor(groups)
  return orderedTabIds.filter((tabId) =>
    !pinnedTabIdSet.has(tabId) && !pinnedGroupTabIds.has(tabId)
  )
}

function normalFrameStartIndex(
  orderedTabIds: readonly number[],
  pinnedTabIds: readonly number[],
  groups: readonly TabGroup[],
): number {
  const pinnedTabIdSet = new Set(pinnedTabIds)
  const pinnedGroupTabIds = pinnedGroupTabIdsFor(groups)
  let insertionIndex = 0
  for (const [index, tabId] of orderedTabIds.entries()) {
    if (pinnedTabIdSet.has(tabId) || pinnedGroupTabIds.has(tabId)) {
      insertionIndex = index + 1
    }
  }
  return insertionIndex
}

export function emptyProjectFolderOrderIndexForClosingLastTab(
  orderedTabIds: readonly number[],
  tabId: number,
  groups: readonly TabGroup[],
  pinnedTabIds: readonly number[],
): number {
  const sourceGroup = groups.find((group) => group.tabIds.includes(tabId))
  const normalFrameTabIds = normalTabFrameIds(orderedTabIds, pinnedTabIds, groups)
  const normalGroups = groups.filter((group) => !group.pinned)
  if (sourceGroup) {
    const slots = buildSidebarTabGroupSlots(normalFrameTabIds, normalGroups, (candidateTabId) => candidateTabId)
    let orderIndex = 0

    for (const slot of slots) {
      if (slot.kind === 'group-title-slot' && slot.group.id === sourceGroup.id) {
        return orderIndex
      }

      if (slot.kind === 'ungrouped-tab-slot' || slot.kind === 'group-tab-slot') {
        orderIndex += 1
        continue
      }

      if (slot.group.collapsed && slot.group.tabIds.length > 0) {
        orderIndex += slot.tabs.length
        continue
      }

      if (slot.group.tabIds.length === 0 && isProjectFolderTabGroup(slot.group)) {
        orderIndex += 1
      }
    }
  }

  const normalFrameIndex = normalFrameTabIds.indexOf(tabId)
  if (normalFrameIndex >= 0) return normalFrameIndex

  const fallbackIndex = orderedTabIds.indexOf(tabId)
  return fallbackIndex >= 0 ? fallbackIndex : 0
}

export function resolveEmptyProjectFolderGroupGlobalInsertionIndex(
  orderedTabIds: readonly number[],
  movingTabIds: readonly number[],
  groups: readonly TabGroup[],
  targetGroupId: string,
  pinnedTabIds: readonly number[],
): number | null {
  const movingSet = new Set(movingTabIds)
  const remainingTabIds = orderedTabIds.filter((tabId) => !movingSet.has(tabId))
  const normalFrameTabIds = normalTabFrameIds(remainingTabIds, pinnedTabIds, groups)
  const normalInsertionIndex = resolveEmptyProjectFolderGroupInsertionIndex(
    normalFrameTabIds,
    [],
    groups,
    targetGroupId,
  )
  if (normalInsertionIndex === null) return null

  if (normalFrameTabIds.length === 0) {
    return normalFrameStartIndex(remainingTabIds, pinnedTabIds, groups)
  }

  return resolveSidebarFrameGlobalInsertionIndex({
    frameTabIds: normalFrameTabIds,
    liveTabIds: remainingTabIds,
    newIndex: normalInsertionIndex,
  })
}

export function orderTabIdsForGroupMembershipInsertion(
  orderedTabIds: readonly number[],
  movingTabIds: readonly number[],
  groups: readonly TabGroup[],
  targetGroupId: string,
  pinnedTabIds: readonly number[],
  targetGroupTabIndex?: number,
): number[] {
  const targetGroup = groups.find((group) => group.id === targetGroupId)
  if (!targetGroup) return [...orderedTabIds]

  if (
    targetGroup.pinned &&
    targetGroup.tabIds.length === 0 &&
    isProjectFolderTabGroup(targetGroup)
  ) {
    const projectedGroups = movingTabIds.reduce((nextGroups, tabId, index) =>
      addTabToGroup(
        nextGroups,
        tabId,
        targetGroupId,
        targetGroupTabIndex === undefined ? undefined : targetGroupTabIndex + index,
      ),
    groups)
    return orderTabIdsWithPinnedGroups(orderedTabIds, pinnedTabIds, projectedGroups)
  }

  if (
    targetGroup.tabIds.length === 0 &&
    isProjectFolderTabGroup(targetGroup)
  ) {
    const insertionIndex = resolveEmptyProjectFolderGroupGlobalInsertionIndex(
      orderedTabIds,
      movingTabIds,
      groups,
      targetGroupId,
      pinnedTabIds,
    )
    if (insertionIndex !== null) {
      const movingSet = new Set(movingTabIds)
      const liveMovingTabIds = orderedTabIds.filter((tabId) => movingSet.has(tabId))
      if (liveMovingTabIds.length === 0) return [...orderedTabIds]
      const remainingTabIds = orderedTabIds.filter((tabId) => !movingSet.has(tabId))
      const targetIndex = Math.max(
        0,
        Math.min(remainingTabIds.length, Math.floor(insertionIndex)),
      )
      return [
        ...remainingTabIds.slice(0, targetIndex),
        ...liveMovingTabIds,
        ...remainingTabIds.slice(targetIndex),
      ]
    }
  }

  return orderTabIdsForGroupTabIndex(
    orderedTabIds,
    movingTabIds,
    targetGroup.tabIds,
    targetGroupTabIndex,
  )
}

function firstPersistedTabIdInLayoutNode(node: BrowserShellPersistedTabLayoutNode): string {
  if (node.kind === 'leaf') return node.tabId
  return node.children[0] ? firstPersistedTabIdInLayoutNode(node.children[0]) : 'empty'
}

function flattenPersistedLayoutLeaves(
  node: BrowserShellPersistedTabLayoutNode,
): BrowserShellPersistedTabLayoutLeaf[] {
  return node.kind === 'leaf' ? [node] : node.children.flatMap(flattenPersistedLayoutLeaves)
}

function persistedLayoutNodeFromTabSlotNode(
  node: TabSlotNode,
  persistedIdByRuntimeTabId: ReadonlyMap<number, string>,
  emittedPersistedTabIds: Set<string>,
): BrowserShellPersistedTabLayoutNode | null {
  if (node.kind === 'leaf') {
    const tabId = persistedIdByRuntimeTabId.get(node.tabId)
    if (!tabId || emittedPersistedTabIds.has(tabId)) return null
    emittedPersistedTabIds.add(tabId)
    return {
      kind: 'leaf',
      id: node.id,
      tabId,
      ...(cloneJsonValue(node.metadata) !== undefined
        ? { metadata: cloneJsonValue(node.metadata) }
        : {}),
    }
  }

  const children = node.children
    .map((child) => persistedLayoutNodeFromTabSlotNode(child, persistedIdByRuntimeTabId, emittedPersistedTabIds))
    .filter((child): child is BrowserShellPersistedTabLayoutNode => Boolean(child))
  if (children.length === 0) return null
  if (children.length === 1) return children[0]
  return {
    kind: 'split',
    id: node.id,
    axis: node.axis,
    children,
    ...(node.sizes?.length === children.length ? { sizes: [...node.sizes] } : {}),
    ...(cloneJsonValue(node.metadata) !== undefined
      ? { metadata: cloneJsonValue(node.metadata) }
      : {}),
  }
}

function defaultLayoutForPersistedTabIds(
  persistedTabIds: readonly string[],
  activeTabId: string | null,
): BrowserShellPersistedTabLayoutState | undefined {
  if (persistedTabIds.length === 0) return undefined
  const slots: BrowserShellPersistedTabLayoutSlot[] = persistedTabIds.map((tabId) => ({
    id: `slot-${tabId}`,
    root: {
      kind: 'leaf',
      id: `cell-${tabId}`,
      tabId,
    },
  }))
  const focusedTabId = activeTabId && persistedTabIds.includes(activeTabId)
    ? activeTabId
    : persistedTabIds[0]
  return {
    slots,
    activeSlotId: `slot-${focusedTabId}`,
    focusedCellId: `cell-${focusedTabId}`,
  }
}

function persistedLayoutFromTabSlots(
  layout: TabSlotsState | undefined,
  persistedIdByRuntimeTabId: ReadonlyMap<number, string>,
  persistedTabIds: readonly string[],
  activeTabId: string | null,
): BrowserShellPersistedTabLayoutState | undefined {
  if (!layout) return defaultLayoutForPersistedTabIds(persistedTabIds, activeTabId)

  const emittedPersistedTabIds = new Set<string>()
  const slots = layout.slots
    .map((slot): BrowserShellPersistedTabLayoutSlot | null => {
      const root = persistedLayoutNodeFromTabSlotNode(slot.root, persistedIdByRuntimeTabId, emittedPersistedTabIds)
      return root
        ? {
            id: slot.id,
            root,
            ...(cloneJsonValue(slot.metadata) !== undefined
              ? { metadata: cloneJsonValue(slot.metadata) }
              : {}),
          }
        : null
    })
    .filter((slot): slot is BrowserShellPersistedTabLayoutSlot => Boolean(slot))

  for (const tabId of persistedTabIds) {
    if (!emittedPersistedTabIds.has(tabId)) {
      slots.push({
        id: `slot-${tabId}`,
        root: { kind: 'leaf', id: `cell-${tabId}`, tabId },
      })
      emittedPersistedTabIds.add(tabId)
    }
  }
  if (slots.length === 0) return undefined

  const order = new Map(persistedTabIds.map((tabId, index) => [tabId, index]))
  slots.sort((left, right) => {
    const leftIndex = order.get(firstPersistedTabIdInLayoutNode(left.root)) ?? Number.MAX_SAFE_INTEGER
    const rightIndex = order.get(firstPersistedTabIdInLayoutNode(right.root)) ?? Number.MAX_SAFE_INTEGER
    return leftIndex - rightIndex
  })

  const activeSlotId = slots.some((slot) => slot.id === layout.activeSlotId)
    ? layout.activeSlotId
    : slots[0]?.id ?? null
  const leafIds = new Set(slots.flatMap((slot) => flattenPersistedLayoutLeaves(slot.root).map((leaf) => leaf.id)))
  const focusedCellId = layout.focusedCellId && leafIds.has(layout.focusedCellId)
    ? layout.focusedCellId
    : null
  const activeSlot = slots.find((slot) => slot.id === activeSlotId) ?? slots[0]
  const activeLeafId = activeSlot
    ? flattenPersistedLayoutLeaves(activeSlot.root).find((leaf) => leaf.tabId === activeTabId)?.id ??
      flattenPersistedLayoutLeaves(activeSlot.root)[0]?.id ??
      null
    : null

  return {
    slots,
    activeSlotId,
    focusedCellId: focusedCellId ?? activeLeafId ?? flattenPersistedLayoutLeaves(slots[0].root)[0]?.id ?? null,
  }
}

export function serializeTabGroupsSnapshot(
  tabs: readonly {
    tabId: number
    browserTabId?: number
    url: string
    title?: string
    favicons?: readonly string[]
    navigationHistory?: BrowserShellPersistedNavigationHistory
    pinned?: boolean
    muted?: boolean
    frozen?: boolean
    discarded?: boolean
    autoDiscardable?: boolean
    openerTabId?: number
    metadata?: unknown
  }[],
  groups: readonly TabGroup[],
  activeTabId: number | null,
  options: {
    /**
     * Tabs that must not enter the persisted session at all — agent-OWNED
     * pages, whose lifetime belongs to their conversation, not the window.
     * Borrowed (claimed user) tabs are NOT excluded: they persist as normal
     * tabs, just never under the transient agent group.
     */
    excludeTabIds?: ReadonlySet<number>
    layout?: TabSlotsState
  } = {},
): PersistedTabGroupsSnapshot {
  const excludeTabIds = options.excludeTabIds ?? new Set<number>()
  const groupsForSnapshot = removeDuplicateEmptyProjectFolderTabGroups(groups)
  // The managed 'agent' group is conversation-scoped working UI: neither the
  // group nor membership in it survives a restart.
  const agentGroupIds = new Set(groupsForSnapshot.filter((group) => group.kind === 'agent').map((group) => group.id))
  const persistedTabs = tabs.filter((tab) => !excludeTabIds.has(tab.tabId))
  const persistedIdByRuntimeTabId = new Map(persistedTabs.map((tab, index) => [tab.tabId, `tab-${index}`]))
  const pinnedTabIds = new Set(persistedTabs.filter((tab) => tab.pinned).map((tab) => tab.tabId))
  const activePersistedTabId =
    activeTabId === null ? null : persistedIdByRuntimeTabId.get(activeTabId) ?? null
  const persistedTabIds = persistedTabs
    .map((tab) => persistedIdByRuntimeTabId.get(tab.tabId))
    .filter((tabId): tabId is string => typeof tabId === 'string')
  const layout = persistedLayoutFromTabSlots(
    options.layout,
    persistedIdByRuntimeTabId,
    persistedTabIds,
    activePersistedTabId,
  )
  return {
    version: 3,
    tabs: persistedTabs.map((tab, index) => {
      const rawGroupId = tab.pinned ? null : groupIdForTab(groupsForSnapshot, tab.tabId)
      const groupId = rawGroupId && agentGroupIds.has(rawGroupId) ? null : rawGroupId
      const openerTabId =
        typeof tab.openerTabId === 'number' ? persistedIdByRuntimeTabId.get(tab.openerTabId) : undefined
      const metadata = cloneJsonValue(tab.metadata)
      return {
        id: `tab-${index}`,
        ...(typeof tab.browserTabId === 'number' && Number.isSafeInteger(tab.browserTabId) && tab.browserTabId > 0
          ? { browserTabId: tab.browserTabId }
          : {}),
        url: tab.url,
        ...(tab.title ? { title: tab.title } : {}),
        ...(tab.favicons?.length ? { favicons: [...tab.favicons] } : {}),
        ...(tab.navigationHistory ? { navigationHistory: tab.navigationHistory } : {}),
        ...(groupId ? { groupId } : {}),
        ...(tab.pinned ? { pinned: true } : {}),
        ...(tab.muted ? { muted: true } : {}),
        ...(tab.frozen ? { frozen: true } : {}),
        ...(tab.discarded ? { discarded: true } : {}),
        ...(tab.autoDiscardable === false ? { autoDiscardable: false } : {}),
        restoreDisposition:
          tab.tabId === activeTabId
            ? 'immediate'
            : tab.autoDiscardable === false
              ? 'eager'
              : 'on-demand',
        ...(openerTabId && openerTabId !== `tab-${index}`
          ? { openerTabId }
          : {}),
        ...(metadata !== undefined ? { metadata } : {}),
      }
    }),
    groups: groupsForSnapshot
      .filter((group) =>
        !agentGroupIds.has(group.id) &&
        (group.tabIds.length > 0 || isProjectFolderTabGroup(group))
      )
      .map((group) => {
        const persistedGroup = group.tabIds.length > 0
          ? group
          : normalizeEmptyProjectFolderTabGroup(group)
        const metadata = cloneJsonValue(nativeMetadataForGroup(persistedGroup, groupsForSnapshot))
        return {
          id: persistedGroup.id,
          ...(persistedGroup.savedGroupId ? { savedGroupId: persistedGroup.savedGroupId } : {}),
          ...(typeof persistedGroup.nativeGroupId === 'number' ? { nativeGroupId: persistedGroup.nativeGroupId } : {}),
          name: persistedGroup.name,
          collapsed: persistedGroup.collapsed,
          ...(persistedGroup.color ? { color: persistedGroup.color } : {}),
          createdAt: persistedGroup.createdAt,
          ...(typeof persistedGroup.emptyGroupOrderIndex === 'number'
            ? { emptyGroupOrderIndex: persistedGroup.emptyGroupOrderIndex }
            : {}),
          ...(metadata !== undefined ? { metadata } : {}),
          tabIds: persistedGroup.tabIds
            .filter((tabId) => !pinnedTabIds.has(tabId))
            .map((tabId) => persistedIdByRuntimeTabId.get(tabId))
            .filter((tabId): tabId is string => typeof tabId === 'string'),
        }
      })
      .filter((group) => group.tabIds.length > 0 || isProjectFolderTabGroup(
        groupMetadataFromNativeMetadata(group.metadata) ?? {},
      )),
    activeTabId: activePersistedTabId,
    ...(layout ? { layout } : {}),
  }
}

export function parseTabGroupsSnapshot(raw: string | null): PersistedTabGroupsSnapshot | null {
  if (!raw) return null
  try {
    const snapshot = normalizeBrowserShellTabSessionSnapshot(JSON.parse(raw))
    if (!snapshot) return null
    return {
      ...snapshot,
      tabs: snapshot.tabs
        .map((tab): PersistedTabEntry => {
          const navigationHistory = toUserFacingPersistedNavigationHistory(
            normalizeBrowserShellNavigationHistory(tab.navigationHistory),
          )
          const metadata = cloneJsonValue(tab.metadata)
          const favicons = Array.isArray(tab.favicons)
            ? tab.favicons.filter((favicon): favicon is string => typeof favicon === 'string' && favicon.length > 0)
            : []
          return {
            id: tab.id,
            url: toUserFacingInternalPageUrl(tab.url),
            ...(typeof tab.title === 'string' && tab.title.length > 0
              ? { title: tab.title }
              : {}),
            ...(favicons.length > 0 ? { favicons } : {}),
            ...(navigationHistory ? { navigationHistory } : {}),
            ...(typeof tab.groupId === 'string' ? { groupId: tab.groupId } : {}),
            ...(tab.pinned === true ? { pinned: true } : {}),
            ...(tab.muted === true ? { muted: true } : {}),
            ...(tab.frozen === true ? { frozen: true } : {}),
            ...(tab.discarded === true ? { discarded: true } : {}),
            ...(tab.autoDiscardable === false ? { autoDiscardable: false } : {}),
            ...(tab.restoreDisposition ? { restoreDisposition: tab.restoreDisposition } : {}),
            ...(typeof tab.openerTabId === 'string' ? { openerTabId: tab.openerTabId } : {}),
            ...(metadata !== undefined ? { metadata } : {}),
          }
        }),
      groups: snapshot.groups
        .map((group): PersistedTabGroup => {
          const metadata = cloneJsonValue(group.metadata)
          return {
            id: group.id,
            ...(typeof group.savedGroupId === 'string' ? { savedGroupId: group.savedGroupId } : {}),
            ...(typeof group.nativeGroupId === 'number' ? { nativeGroupId: group.nativeGroupId } : {}),
            name: group.name,
            collapsed: Boolean(group.collapsed),
            ...(typeof group.color === 'string' ? { color: group.color } : {}),
            createdAt: typeof group.createdAt === 'number' ? group.createdAt : Date.now(),
            ...(group.preserveWhenEmpty === true ? { preserveWhenEmpty: true } : {}),
            ...(typeof group.orderIndex === 'number' ? { orderIndex: group.orderIndex } : {}),
            ...(typeof group.emptyGroupOrderIndex === 'number'
              ? { emptyGroupOrderIndex: group.emptyGroupOrderIndex }
              : {}),
            ...(metadata !== undefined ? { metadata } : {}),
            tabIds: group.tabIds,
          }
        }),
      activeTabId: snapshot.activeTabId,
    }
  } catch {
    return null
  }
}

export function restoreTabGroupsFromSnapshot(
  snapshot: PersistedTabGroupsSnapshot,
  tabIdsByIndex: readonly number[],
): TabGroup[] {
  const runtimeTabIdByPersistedId = new Map(
    snapshot.tabs
      .map((tab, index) => [tab.id, tabIdsByIndex[index]] as const)
      .filter((entry): entry is readonly [string, number] => typeof entry[1] === 'number'),
  )
  const restoredGroups = snapshot.groups
    .map((group) => {
      const metadata = groupMetadataFromNativeMetadata(group.metadata)
      return {
        id: metadata?.id ?? group.id,
        ...(metadata?.savedGroupId ?? group.savedGroupId
          ? { savedGroupId: metadata?.savedGroupId ?? group.savedGroupId }
          : {}),
        ...(typeof group.nativeGroupId === 'number' ? { nativeGroupId: group.nativeGroupId } : {}),
        name: metadata?.name ?? group.name,
        collapsed: group.collapsed,
        ...(group.color ? { color: group.color } : {}),
        createdAt: metadata?.createdAt ?? group.createdAt,
        ...(metadata?.pinned ? { pinned: true } : {}),
        ...(metadata?.kind ? { kind: metadata.kind } : {}),
        ...(metadata?.managed ? { managed: true } : {}),
        ...(metadata?.projectId ? { projectId: metadata.projectId } : {}),
        ...(metadata?.workspaceKind ? { workspaceKind: metadata.workspaceKind } : {}),
        ...(typeof metadata?.emptyGroupOrderIndex === 'number'
          ? { emptyGroupOrderIndex: metadata.emptyGroupOrderIndex }
          : typeof group.emptyGroupOrderIndex === 'number'
            ? { emptyGroupOrderIndex: group.emptyGroupOrderIndex }
            : typeof group.orderIndex === 'number'
              ? { emptyGroupOrderIndex: group.orderIndex }
              : {}),
        tabIds: group.tabIds
          .map((tabId) => runtimeTabIdByPersistedId.get(tabId))
          .filter((tabId): tabId is number => typeof tabId === 'number'),
      }
    })
    .filter(keepTabGroupAfterFiltering)
    .map(normalizeTabGroupAfterFiltering)
  return removeDuplicateEmptyProjectFolderTabGroups(restoredGroups)
}

function restoreTabLayoutNodeFromSnapshot(
  node: BrowserShellPersistedTabLayoutNode,
  runtimeTabIdByPersistedId: ReadonlyMap<string, number>,
): TabSlotNode | null {
  if (node.kind === 'leaf') {
    const tabId = runtimeTabIdByPersistedId.get(node.tabId)
    if (typeof tabId !== 'number') return null
    const metadata = cloneJsonValue(node.metadata)
    return {
      kind: 'leaf',
      id: node.id,
      tabId,
      ...(metadata !== undefined ? { metadata } : {}),
    }
  }

  const children = node.children
    .map((child) => restoreTabLayoutNodeFromSnapshot(child, runtimeTabIdByPersistedId))
    .filter((child): child is TabSlotNode => Boolean(child))
  if (children.length === 0) return null
  if (children.length === 1) return children[0]
  const metadata = cloneJsonValue(node.metadata)
  return {
    kind: 'split',
    id: node.id,
    axis: node.axis,
    children,
    ...(node.sizes?.length === children.length ? { sizes: [...node.sizes] } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  }
}

export function restoreTabLayoutFromSnapshot(
  snapshot: PersistedTabGroupsSnapshot,
  tabIdsByIndex: readonly number[],
): TabSlotsState | null {
  if (!snapshot.layout) return null
  const runtimeTabIdByPersistedId = new Map(
    snapshot.tabs
      .map((tab, index) => [tab.id, tabIdsByIndex[index]] as const)
      .filter((entry): entry is readonly [string, number] => typeof entry[1] === 'number'),
  )
  const slots = snapshot.layout.slots
    .map((slot) => {
      const root = restoreTabLayoutNodeFromSnapshot(slot.root, runtimeTabIdByPersistedId)
      if (!root) return null
      const metadata = cloneJsonValue(slot.metadata)
      return {
        id: slot.id,
        root,
        ...(metadata !== undefined ? { metadata } : {}),
      }
    })
    .filter((slot): slot is TabSlotsState['slots'][number] => Boolean(slot))

  if (slots.length === 0) return null
  return {
    slots,
    activeSlotId: snapshot.layout.activeSlotId,
    focusedCellId: snapshot.layout.focusedCellId,
  }
}

export function restorePinnedTabIdsFromSnapshot(
  snapshot: PersistedTabGroupsSnapshot,
  tabIdsByIndex: readonly number[],
): number[] {
  return snapshot.tabs
    .map((tab, index) => (tab.pinned ? tabIdsByIndex[index] : undefined))
    .filter((tabId): tabId is number => typeof tabId === 'number')
}

export function _resetTabGroupIdCounterForTests(): void {
  nextGroupId = 1
}
