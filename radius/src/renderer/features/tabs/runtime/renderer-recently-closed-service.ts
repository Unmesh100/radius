import {
  isNewtabUrl,
  toUserFacingInternalPageUrl,
} from '@shared/internal-pages/urls'
import { getMainWindowClient, isMainOwnedWindow } from '@renderer/browser-runtime/window-session'
import type {
  BrowserShellRecentlyClosedEntryRemoveRequest,
  BrowserShellRecentlyClosedEntryType,
  BrowserShellRecentlyClosedTabGroupRecordRequest,
  BrowserShellRecentlyClosedTabRecordRequest,
  BrowserShellRecentlyClosedTabsListRequest,
  BrowserShellRecentlyClosedTabsSnapshot,
  BrowserShellRecentlyClosedWindowRestoreRequest,
  BrowserShellRecentlyClosedWindowRestoreResponse,
} from '@shared/tabs/recently-closed'
import {
  findBrowserShellRecentlyClosedEntry,
  newestBrowserShellRecentlyClosedEntry,
  tabSessionSnapshotForRecentlyClosedTab,
  tabSessionSnapshotForRecentlyClosedTabGroup,
} from '@shared/tabs/recently-closed'
import type { BrowserShellPersistedNavigationHistory } from '@shared/tabs/tab-session'
import type { BrowserShellPersistedTabGroup, BrowserShellTabSessionSnapshot } from '@shared/tabs/tab-session'
import { nativeMetadataForGroup, type TabGroup } from '../groups/tab-groups'
import {
  recordBenchmarkDuration,
  recordBenchmarkEvent,
} from '../lib/benchmark-diagnostics'
import type {
  TabManager,
  WebContentsHandle,
  WebContentsObservedState,
} from './tab-manager'

type RestorableWebContentsHandle = WebContentsHandle & {
  readonly autoDiscardable?: boolean
  readonly discarded?: boolean
  readonly frozen?: boolean
  readonly muted?: boolean
  readonly openerTabId?: number
  readonly pinned?: boolean
  stashForRestore?: (restoreToken: string) => boolean
}

export interface RendererRecentlyClosedRuntimeBinding {
  tabManager: Pick<TabManager, 'list' | 'observedState'>
  offTheRecord: boolean
  getActiveTabId: () => number | null
  getGroups: () => readonly TabGroup[]
  getNavigationHistory: (
    tabId: number,
  ) => BrowserShellPersistedNavigationHistory | undefined
  getOrderedTabIds: () => readonly number[]
  isTabPinned: (tabId: number) => boolean
  recordTab: (request: BrowserShellRecentlyClosedTabRecordRequest) => Promise<unknown>
  recordTabGroup: (
    request: BrowserShellRecentlyClosedTabGroupRecordRequest,
  ) => Promise<unknown>
  listEntries: (
    request?: BrowserShellRecentlyClosedTabsListRequest,
  ) => Promise<BrowserShellRecentlyClosedTabsSnapshot>
  removeEntry: (
    request: BrowserShellRecentlyClosedEntryRemoveRequest,
  ) => Promise<unknown>
  restoreWindow: (
    request: BrowserShellRecentlyClosedWindowRestoreRequest,
  ) => Promise<BrowserShellRecentlyClosedWindowRestoreResponse>
  restoreTabSessionSnapshot: (
    snapshot: BrowserShellTabSessionSnapshot,
  ) => Promise<readonly number[]>
}

export type PrepareRecentlyClosedTabOptions = {
  active?: boolean
  groupId?: string | null
}

function createLiveRestoreToken(webContentsId: number): string {
  const uuid = globalThis.crypto?.randomUUID?.()
  const nonce = uuid || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return `radius-live-restore:${webContentsId}:${nonce}`
}

function recentlyClosedGroupSnapshot(
  group: TabGroup,
  groups: readonly TabGroup[],
): BrowserShellPersistedTabGroup {
  return {
    id: group.id,
    name: group.name,
    collapsed: group.collapsed,
    createdAt: group.createdAt,
    tabIds: ['tab-0'],
    ...(group.color ? { color: group.color } : {}),
    ...(group.savedGroupId ? { savedGroupId: group.savedGroupId } : {}),
    metadata: nativeMetadataForGroup(group, groups),
  }
}

function toUserFacingNavigationHistory(
  navigationHistory: BrowserShellPersistedNavigationHistory | undefined,
): BrowserShellPersistedNavigationHistory | undefined {
  if (!navigationHistory) return undefined
  let changed = false
  const entries = navigationHistory.entries.map((entry) => {
    const url = toUserFacingInternalPageUrl(entry.url)
    if (url === entry.url) return entry
    changed = true
    return { ...entry, url }
  })
  return changed ? { ...navigationHistory, entries } : navigationHistory
}

function fallbackNavigationHistory(
  url: string,
  title: string,
): BrowserShellPersistedNavigationHistory | undefined {
  if (!url) return undefined
  return {
    activeIndex: 0,
    entries: [{
      url,
      ...(title ? { title } : {}),
    }],
  }
}

function liveRestoreSkipReason(
  userFacingUrl: string,
  navigationHistory: BrowserShellPersistedNavigationHistory | undefined,
): string | null {
  if (!userFacingUrl || userFacingUrl === 'about:blank') return 'blank'
  if (isNewtabUrl(userFacingUrl)) return 'newtab'

  const activeEntry = navigationHistory?.entries[navigationHistory.activeIndex]
  if (activeEntry) {
    const activeUrl = toUserFacingInternalPageUrl(activeEntry.url)
    if (!activeUrl || activeUrl === 'about:blank') return 'blank-history'
    if (isNewtabUrl(activeUrl)) return 'newtab-history'
  }
  return null
}

/**
 * Window-lifetime policy owner for recently-closed tab/group records.
 *
 * This service snapshots browser facts before Electron destroys a WebContents,
 * but it never decides whether the tab closes. The close service records only
 * identities present in Electron's accepted close result.
 */
export class RendererRecentlyClosedService {
  private owner: object | null = null
  private binding: RendererRecentlyClosedRuntimeBinding | null = null
  private restoreInFlight = false

  bind(owner: object, binding: RendererRecentlyClosedRuntimeBinding): () => boolean {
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

  readonly restoreEntry = async (
    target?: BrowserShellRecentlyClosedEntryRemoveRequest,
  ): Promise<boolean> => {
    if (isMainOwnedWindow()) {
      const result = await getMainWindowClient().execute({ type: 'capability', capability: 'recently-closed', command: 'restore', argument: target })
      return (result as { restored: boolean }).restored
    }
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner || binding.offTheRecord || this.restoreInFlight) return false
    this.restoreInFlight = true
    try {
      const snapshot = await binding.listEntries()
      const current = this.currentBinding(owner)
      if (!current || current.offTheRecord) return false
      const recentlyClosed = target
        ? findBrowserShellRecentlyClosedEntry(snapshot, target)
        : newestBrowserShellRecentlyClosedEntry(snapshot)
      if (!recentlyClosed) return false

      if (recentlyClosed.type === 'window') {
        const result = await current.restoreWindow({ id: recentlyClosed.id })
        return result.restored
      }

      const groups = current.getGroups()
      const liveGroup = groups.find((group) => group.id === recentlyClosed.entry.groupId)
      // Rejoin the current native group by durable identity, never by selection
      // or a process-local id persisted by an earlier window/Space/session.
      const group = liveGroup ? {
        ...recentlyClosedGroupSnapshot(liveGroup, groups),
        ...(liveGroup.tabIds.length > 0 && liveGroup.nativeGroupId
          ? { nativeGroupId: liveGroup.nativeGroupId } : {}),
      } : undefined
      const tabSessionSnapshot = recentlyClosed.type === 'tab'
        ? tabSessionSnapshotForRecentlyClosedTab(recentlyClosed.entry, group)
        : tabSessionSnapshotForRecentlyClosedTabGroup(recentlyClosed.entry, group)
      const restoredIds = await current.restoreTabSessionSnapshot(tabSessionSnapshot)
      if (restoredIds.length === 0) return false

      try {
        await current.removeEntry({
          id: recentlyClosed.id,
          type: recentlyClosed.type,
        })
      } catch (error) {
        console.warn('[browser-shell] failed to remove restored recently closed entry', error)
      }
      return true
    } catch (error) {
      console.warn('[browser-shell] failed to restore recently closed entry', error)
      return false
    } finally {
      this.restoreInFlight = false
    }
  }

  readonly restoreLatestEntry = (): Promise<boolean> => this.restoreEntry()

  readonly hasEntry = async (): Promise<boolean> => {
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner || binding.offTheRecord) return false
    try {
      const snapshot = await binding.listEntries({ maxEntries: 1 })
      if (!this.currentBinding(owner)) return false
      return newestBrowserShellRecentlyClosedEntry(snapshot) !== null
    } catch (error) {
      console.warn('[browser-shell] failed to list recently closed entries', error)
      return false
    }
  }

  readonly getLatestEntryType = async (): Promise<BrowserShellRecentlyClosedEntryType | null> => {
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner || binding.offTheRecord) return null
    try {
      const snapshot = await binding.listEntries({ maxEntries: 1 })
      if (!this.currentBinding(owner)) return null
      return newestBrowserShellRecentlyClosedEntry(snapshot)?.type ?? null
    } catch (error) {
      console.warn('[browser-shell] failed to list recently closed entries', error)
      return null
    }
  }

  readonly prepareTab = (
    handle: WebContentsHandle,
    tabIndex: number,
    options: PrepareRecentlyClosedTabOptions = {},
  ): BrowserShellRecentlyClosedTabRecordRequest | null => {
    const binding = this.binding
    if (!binding) return null
    const startedAtMs = globalThis.performance?.now?.() ?? Date.now()
    const typed = handle as RestorableWebContentsHandle
    const observed = binding.tabManager.observedState(handle) as WebContentsObservedState & {
      muted?: boolean
      frozen?: boolean
      discarded?: boolean
      autoDiscardable?: boolean
    } | undefined
    const groups = binding.getGroups()
    const groupId = options.groupId === undefined
      ? groups.find((group) => group.tabIds.includes(handle.id))?.id
      : options.groupId ?? undefined
    const group = groups.find((candidate) => candidate.id === groupId)
    const userFacingUrl = toUserFacingInternalPageUrl(observed?.url ?? handle.url) || 'about:blank'
    const title = observed?.title ?? handle.title ?? ''
    const cachedNavigationHistory = binding.getNavigationHistory(handle.id)
    const navigationHistory = toUserFacingNavigationHistory(
      cachedNavigationHistory ?? fallbackNavigationHistory(userFacingUrl, title),
    )
    recordBenchmarkEvent('recentlyClosed.navigationHistory.cache', {
      entryCount: navigationHistory?.entries.length ?? 0,
      source: cachedNavigationHistory ? 'cached' : 'current-page-fallback',
      tabId: handle.id,
    })
    const skipReason = liveRestoreSkipReason(userFacingUrl, navigationHistory)
    const restoreToken = skipReason === null ? createLiveRestoreToken(handle.id) : undefined
    if (skipReason !== null) {
      recordBenchmarkEvent('recentlyClosed.liveRestoreTokenSkipped', {
        reason: skipReason,
        tabId: handle.id,
        url: userFacingUrl,
      })
    }
    const orderedTabIds = binding.getOrderedTabIds()
    const request: BrowserShellRecentlyClosedTabRecordRequest = {
      url: userFacingUrl,
      tabIndex,
      ...(restoreToken ? { restoreToken } : {}),
      active: options.active ?? binding.getActiveTabId() === handle.id,
      pinned: binding.isTabPinned(handle.id) || typed.pinned === true,
      muted: typed.muted === true || observed?.muted === true,
      frozen: typed.frozen === true || observed?.frozen === true,
      discarded: typed.discarded === true || observed?.discarded === true,
      navigationHistory,
      ...(title ? { title } : {}),
      ...(typed.autoDiscardable === false || observed?.autoDiscardable === false
        ? { autoDiscardable: false }
        : {}),
      ...(typeof typed.openerTabId === 'number'
        ? { openerTabIndex: orderedTabIds.indexOf(typed.openerTabId) }
        : {}),
      ...(groupId ? { groupId } : {}),
      ...(group?.tabIds.length === 1 ? { closingGroup: {
        groupId: group.id,
        title: group.name,
        collapsed: group.collapsed,
        ...(group.color ? { color: group.color } : {}),
      } } : {}),
    }
    recordBenchmarkDuration('recentlyClosed.requestFromCache', startedAtMs, {
      historyEntryCount: navigationHistory?.entries.length ?? 0,
      historySource: cachedNavigationHistory ? 'cached' : 'current-page-fallback',
      tabId: handle.id,
    })
    return request
  }

  readonly prepareGroup = (
    group: TabGroup,
    handles: readonly WebContentsHandle[],
    orderedTabIds: readonly number[],
  ): BrowserShellRecentlyClosedTabGroupRecordRequest | null => {
    if (this.binding?.offTheRecord !== false) return null
    return {
      groupId: group.id,
      title: group.name,
      collapsed: group.collapsed,
      ...(group.color ? { color: group.color } : {}),
      tabs: handles.flatMap((handle) => {
        const tab = this.prepareTab(handle, orderedTabIds.indexOf(handle.id), { groupId: group.id })
        return tab ? [{ ...tab, groupId: group.id }] : []
      }),
    }
  }

  readonly stash = (
    handle: WebContentsHandle,
    request: BrowserShellRecentlyClosedTabRecordRequest | null,
  ): void => {
    const binding = this.binding
    if (!binding || binding.offTheRecord || !request?.restoreToken) return
    const stashForRestore = (handle as RestorableWebContentsHandle).stashForRestore
    if (typeof stashForRestore !== 'function') return
    const startedAtMs = globalThis.performance?.now?.() ?? Date.now()
    try {
      stashForRestore.call(handle, request.restoreToken)
    } catch (error) {
      console.warn('[browser-shell] failed to stash recently closed tab for restore', error)
    } finally {
      recordBenchmarkDuration('recentlyClosed.stashForRestore', startedAtMs, {
        tabId: handle.id,
      })
    }
  }

  readonly recordTab = async (
    request: BrowserShellRecentlyClosedTabRecordRequest | null,
  ): Promise<void> => {
    const binding = this.binding
    if (!binding || binding.offTheRecord || !request) return
    try {
      const { closingGroup, ...tab } = request
      if (closingGroup) {
        // Electron's durable recently-closed schema already owns complete
        // groups. Preserve the final member there instead of adding a field
        // to a single-tab record that native normalization would discard.
        await binding.recordTabGroup({ ...closingGroup, tabs: [tab] })
      } else {
        await binding.recordTab(tab)
      }
    } catch (error) {
      console.warn('[browser-shell] failed to record recently closed tab', error)
    }
  }

  readonly recordGroup = async (
    request: BrowserShellRecentlyClosedTabGroupRecordRequest,
  ): Promise<void> => {
    const binding = this.binding
    if (!binding || binding.offTheRecord) return
    try {
      await binding.recordTabGroup(request)
    } catch (error) {
      console.warn('[browser-shell] failed to record recently closed tab group', error)
    }
  }

  private currentBinding(owner: object): RendererRecentlyClosedRuntimeBinding | null {
    return this.owner === owner ? this.binding : null
  }
}

export const rendererRecentlyClosedService = new RendererRecentlyClosedService()
