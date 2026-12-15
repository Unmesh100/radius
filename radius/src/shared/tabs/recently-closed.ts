import {
  normalizeBrowserShellNavigationHistory,
  type BrowserShellPersistedTabGroup,
  type BrowserShellPersistedTabEntry,
  normalizeBrowserShellProfileTabSessionSnapshot,
  type BrowserShellTabSessionSnapshot,
  type BrowserShellProfileWindowSession,
} from './tab-session.ts'
import { toUserFacingInternalPageUrl } from '../internal-pages/urls.ts'

export const RECENTLY_CLOSED_TABS_RECORD_CHANNEL = 'browser-shell:tabs:recently-closed:record'
export const RECENTLY_CLOSED_TAB_GROUPS_RECORD_CHANNEL = 'browser-shell:tabs:recently-closed:record-group'
export const RECENTLY_CLOSED_TABS_LIST_CHANNEL = 'browser-shell:tabs:recently-closed:list'
export const RECENTLY_CLOSED_TABS_CLEAR_CHANNEL = 'browser-shell:tabs:recently-closed:clear'
export const RECENTLY_CLOSED_ENTRIES_REMOVE_CHANNEL = 'browser-shell:tabs:recently-closed:remove'
export const RECENTLY_CLOSED_WINDOWS_RESTORE_CHANNEL = 'browser-shell:tabs:recently-closed:restore-window'

const DEFAULT_MAX_RECENTLY_CLOSED_TABS = 100
const DEFAULT_MAX_RECENTLY_CLOSED_TAB_GROUPS = 50
const DEFAULT_MAX_RECENTLY_CLOSED_WINDOWS = 50

type NormalizeOptions = {
  maxEntries?: number
  maxTabs?: number
  maxWindows?: number
}

function toUserFacingNavigationHistory(
  navigationHistory: BrowserShellPersistedTabEntry['navigationHistory'] | undefined,
): BrowserShellPersistedTabEntry['navigationHistory'] | undefined {
  if (!navigationHistory) return undefined
  return {
    ...navigationHistory,
    entries: navigationHistory.entries.map((entry) => ({
      ...entry,
      url: entry.pageState === undefined ? toUserFacingInternalPageUrl(entry.url) : entry.url,
    })),
  }
}

export type BrowserShellRecentlyClosedTabEntry = {
  id: string
  closedAt: number
  url: string
  title?: string
  windowId?: string
  tabIndex?: number
  active?: boolean
  navigationHistory?: BrowserShellPersistedTabEntry['navigationHistory']
  pinned?: boolean
  muted?: boolean
  frozen?: boolean
  discarded?: boolean
  autoDiscardable?: boolean
  openerTabIndex?: number
  groupId?: string
  restoreToken?: string
  /** Opaque native accepted-close capture; never reconstructed from a UI projection. */
  nativeSessionJSON?: string
}

export type BrowserShellRecentlyClosedTabRecordRequest =
  Partial<BrowserShellRecentlyClosedTabEntry> & {
    url: string
    /** Transient close context, converted to the native closed-group record. */
    closingGroup?: Pick<BrowserShellRecentlyClosedTabGroupRecordRequest, 'groupId' | 'title' | 'color' | 'collapsed'>
  }

export type BrowserShellRecentlyClosedTabGroupEntry = {
  nativeSessionJSON?: string
  id: string
  closedAt: number
  groupId: string
  title: string
  color?: string
  collapsed?: boolean
  tabs: BrowserShellRecentlyClosedTabEntry[]
}

export type BrowserShellRecentlyClosedTabGroupRecordRequest =
  Partial<Omit<BrowserShellRecentlyClosedTabGroupEntry, 'tabs'>> & {
    groupId: string
    tabs: BrowserShellRecentlyClosedTabRecordRequest[]
  }

export type BrowserShellRecentlyClosedWindowEntry = {
  id: string
  closedAt: number
  window: BrowserShellProfileWindowSession
}

export type BrowserShellRecentlyClosedWindowRecordRequest =
  Partial<BrowserShellRecentlyClosedWindowEntry> & {
    window: BrowserShellProfileWindowSession
  }

export type BrowserShellRecentlyClosedTabsSnapshot = {
  version: 1
  tabs: BrowserShellRecentlyClosedTabEntry[]
  tabGroups: BrowserShellRecentlyClosedTabGroupEntry[]
  windows: BrowserShellRecentlyClosedWindowEntry[]
}

export type BrowserShellRecentlyClosedTabsListRequest = {
  maxEntries?: number
}

export type BrowserShellRecentlyClosedEntryType = 'tab' | 'tabGroup' | 'window'

export type BrowserShellRecentlyClosedEntryRemoveRequest = {
  id: string
  type?: BrowserShellRecentlyClosedEntryType
}

export type BrowserShellRecentlyClosedEntry =
  | {
      type: 'tab'
      id: string
      closedAt: number
      entry: BrowserShellRecentlyClosedTabEntry
    }
  | {
      type: 'tabGroup'
      id: string
      closedAt: number
      entry: BrowserShellRecentlyClosedTabGroupEntry
    }
  | {
      type: 'window'
      id: string
      closedAt: number
      entry: BrowserShellRecentlyClosedWindowEntry
    }

export type BrowserShellRecentlyClosedWindowRestoreRequest = {
  id: string
}

export type BrowserShellRecentlyClosedWindowRestoreResponse = {
  restored: boolean
  entryId?: string
  windowId?: number
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function finiteNumberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function nonNegativeIntegerValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined
}

function boundedLimit(value: number | undefined, fallback: number, maximum: number): number {
  return Math.max(0, Math.min(value ?? fallback, maximum))
}

export function normalizeBrowserShellRecentlyClosedTabEntry(
  value: unknown,
): BrowserShellRecentlyClosedTabEntry | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const id = stringValue(record['id'])
  const url = stringValue(record['url'])
  const closedAt = finiteNumberValue(record['closedAt'])
  if (!id || !url || typeof closedAt !== 'number') return null
  const title = stringValue(record['title'])
  const nativeSessionJSON = stringValue(record['nativeSessionJSON'])
  if (nativeSessionJSON && new TextEncoder().encode(nativeSessionJSON).byteLength > 4 * 1024 * 1024) return null
  const navigationHistory = toUserFacingNavigationHistory(
    normalizeBrowserShellNavigationHistory(record['navigationHistory']),
  )
  const windowId = stringValue(record['windowId'])
  const tabIndex = nonNegativeIntegerValue(record['tabIndex'])
  const openerTabIndex = nonNegativeIntegerValue(record['openerTabIndex'])
  const groupId = stringValue(record['groupId'])
  const restoreToken = stringValue(record['restoreToken'])
  return {
    id,
    closedAt,
    url: toUserFacingInternalPageUrl(url),
    ...(title ? { title } : {}),
    ...(navigationHistory ? { navigationHistory } : {}),
    ...(windowId ? { windowId } : {}),
    ...(typeof tabIndex === 'number' ? { tabIndex } : {}),
    ...(record['active'] === true ? { active: true } : {}),
    ...(record['pinned'] === true ? { pinned: true } : {}),
    ...(record['muted'] === true ? { muted: true } : {}),
    ...(record['frozen'] === true ? { frozen: true } : {}),
    ...(record['discarded'] === true ? { discarded: true } : {}),
    ...(record['autoDiscardable'] === false ? { autoDiscardable: false } : {}),
    ...(typeof openerTabIndex === 'number' ? { openerTabIndex } : {}),
    ...(groupId ? { groupId } : {}),
    ...(restoreToken ? { restoreToken } : {}),
    ...(nativeSessionJSON ? { nativeSessionJSON } : {}),
  }
}

export function normalizeBrowserShellRecentlyClosedWindowEntry(
  value: unknown,
): BrowserShellRecentlyClosedWindowEntry | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const id = stringValue(record['id'])
  const closedAt = finiteNumberValue(record['closedAt'])
  if (!id || typeof closedAt !== 'number') return null
  const profileSnapshot = normalizeBrowserShellProfileTabSessionSnapshot({
    version: 2,
    windows: [record['window']],
    lastActiveWindowId: (record['window'] as Record<string, unknown> | undefined)?.['id'],
  }, { maxWindows: 1 })
  const window = profileSnapshot?.windows[0]
  if (!window) return null
  return {
    id,
    closedAt,
    window,
  }
}

export function normalizeBrowserShellRecentlyClosedTabGroupEntry(
  value: unknown,
): BrowserShellRecentlyClosedTabGroupEntry | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const id = stringValue(record['id'])
  const groupId = stringValue(record['groupId'])
  const closedAt = finiteNumberValue(record['closedAt'])
  if (!id || !groupId || typeof closedAt !== 'number') return null
  const seenTabIds = new Set<string>()
  const tabs = (Array.isArray(record['tabs']) ? record['tabs'] : [])
    .map(normalizeBrowserShellRecentlyClosedTabEntry)
    .filter((entry): entry is BrowserShellRecentlyClosedTabEntry => {
      if (!entry || seenTabIds.has(entry.id)) return false
      seenTabIds.add(entry.id)
      return true
    })
  if (tabs.length === 0) return null
  const title = stringValue(record['title']) ?? `Group (${tabs.length})`
  const color = stringValue(record['color'])
  const nativeSessionJSON = stringValue(record['nativeSessionJSON'])
  if (nativeSessionJSON && new TextEncoder().encode(nativeSessionJSON).byteLength > 4 * 1024 * 1024) return null
  return {
    id,
    closedAt,
    groupId,
    title,
    ...(nativeSessionJSON ? { nativeSessionJSON } : {}),
    ...(color ? { color } : {}),
    ...(record['collapsed'] === true ? { collapsed: true } : {}),
    tabs,
  }
}

export function normalizeBrowserShellRecentlyClosedTabsSnapshot(
  value: unknown,
  options: NormalizeOptions = {},
): BrowserShellRecentlyClosedTabsSnapshot | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (record['version'] !== 1) return null
  const maxTabs = boundedLimit(
    options.maxTabs ?? options.maxEntries,
    DEFAULT_MAX_RECENTLY_CLOSED_TABS,
    DEFAULT_MAX_RECENTLY_CLOSED_TABS,
  )
  const maxWindows = boundedLimit(
    options.maxWindows,
    DEFAULT_MAX_RECENTLY_CLOSED_WINDOWS,
    DEFAULT_MAX_RECENTLY_CLOSED_WINDOWS,
  )
  const maxTabGroups = boundedLimit(
    options.maxEntries,
    DEFAULT_MAX_RECENTLY_CLOSED_TAB_GROUPS,
    DEFAULT_MAX_RECENTLY_CLOSED_TAB_GROUPS,
  )
  const seenTabIds = new Set<string>()
  const tabs = (Array.isArray(record['tabs']) ? record['tabs'] : [])
    .map(normalizeBrowserShellRecentlyClosedTabEntry)
    .filter((entry): entry is BrowserShellRecentlyClosedTabEntry => {
      if (!entry || seenTabIds.has(entry.id)) return false
      seenTabIds.add(entry.id)
      return true
    })
    .sort((left, right) => right.closedAt - left.closedAt)
    .slice(0, maxTabs)
  const seenTabGroupIds = new Set<string>()
  const tabGroups = (Array.isArray(record['tabGroups']) ? record['tabGroups'] : [])
    .map(normalizeBrowserShellRecentlyClosedTabGroupEntry)
    .filter((entry): entry is BrowserShellRecentlyClosedTabGroupEntry => {
      if (!entry || seenTabGroupIds.has(entry.id)) return false
      seenTabGroupIds.add(entry.id)
      return true
    })
    .sort((left, right) => right.closedAt - left.closedAt)
    .slice(0, maxTabGroups)
  const seenWindowIds = new Set<string>()
  const windows = (Array.isArray(record['windows']) ? record['windows'] : [])
    .map(normalizeBrowserShellRecentlyClosedWindowEntry)
    .filter((entry): entry is BrowserShellRecentlyClosedWindowEntry => {
      if (!entry || seenWindowIds.has(entry.id)) return false
      seenWindowIds.add(entry.id)
      return true
    })
    .sort((left, right) => right.closedAt - left.closedAt)
    .slice(0, maxWindows)
  return {
    version: 1,
    tabs,
    tabGroups,
    windows,
  }
}

function recentlyClosedTabToPersistedTab(
  tab: BrowserShellRecentlyClosedTabEntry,
  index = 0,
  tabCount = 1,
): BrowserShellPersistedTabEntry {
  const openerTabId =
    typeof tab.openerTabIndex === 'number' &&
    tab.openerTabIndex >= 0 &&
    tab.openerTabIndex < tabCount &&
    tab.openerTabIndex !== index
      ? `tab-${tab.openerTabIndex}`
      : undefined
  return {
    id: `tab-${index}`,
    url: tab.url,
    ...(tab.title ? { title: tab.title } : {}),
    ...(tab.navigationHistory ? { navigationHistory: tab.navigationHistory } : {}),
    ...(tab.groupId ? { groupId: tab.groupId } : {}),
    ...(tab.pinned ? { pinned: true } : {}),
    ...(tab.muted ? { muted: true } : {}),
    ...(tab.frozen ? { frozen: true } : {}),
    ...(tab.discarded ? { discarded: true } : {}),
    ...(tab.autoDiscardable === false ? { autoDiscardable: false } : {}),
    ...(openerTabId ? { openerTabId } : {}),
    ...(tab.restoreToken ? { restoreToken: tab.restoreToken } : {}),
  }
}

export function tabSessionSnapshotForRecentlyClosedTab(
  tab: BrowserShellRecentlyClosedTabEntry,
  group?: BrowserShellPersistedTabGroup,
): BrowserShellTabSessionSnapshot {
  return {
    version: 2,
    tabs: [recentlyClosedTabToPersistedTab(tab)],
    groups: group && group.id === tab.groupId ? [{ ...group, tabIds: ['tab-0'] }] : [],
    activeTabId: 'tab-0',
  }
}

export function tabSessionSnapshotForRecentlyClosedTabGroup(
  group: BrowserShellRecentlyClosedTabGroupEntry,
  currentGroup?: BrowserShellPersistedTabGroup,
): BrowserShellTabSessionSnapshot {
  return {
    version: 2,
    tabs: group.tabs.map((tab, index) => recentlyClosedTabToPersistedTab(tab, index, group.tabs.length)),
    groups: [{
      id: group.groupId,
      name: group.title,
      collapsed: Boolean(group.collapsed),
      ...(group.color ? { color: group.color } : {}),
      createdAt: group.closedAt,
      tabIds: group.tabs.map((_tab, index) => `tab-${index}`),
      // Keep the durable Radius identity so earlier individual closes can
      // rejoin this group after its final member has been restored.
      metadata: { radius: { group: {
        id: group.groupId,
        name: group.title,
        createdAt: group.closedAt,
      } } },
      ...(currentGroup?.id === group.groupId ? {
        ...currentGroup,
        tabIds: group.tabs.map((_tab, index) => `tab-${index}`),
      } : {}),
    }],
    activeTabId: 'tab-0',
  }
}

export function orderedBrowserShellRecentlyClosedEntries(
  snapshot: BrowserShellRecentlyClosedTabsSnapshot,
): BrowserShellRecentlyClosedEntry[] {
  return [
    ...snapshot.tabs.map((entry) => ({
      type: 'tab' as const,
      id: entry.id,
      closedAt: entry.closedAt,
      entry,
    })),
    ...snapshot.tabGroups.map((entry) => ({
      type: 'tabGroup' as const,
      id: entry.id,
      closedAt: entry.closedAt,
      entry,
    })),
    ...snapshot.windows.map((entry) => ({
      type: 'window' as const,
      id: entry.id,
      closedAt: entry.closedAt,
      entry,
    })),
  ].sort((left, right) => right.closedAt - left.closedAt)
}

export function newestBrowserShellRecentlyClosedEntry(
  snapshot: BrowserShellRecentlyClosedTabsSnapshot,
): BrowserShellRecentlyClosedEntry | null {
  return orderedBrowserShellRecentlyClosedEntries(snapshot)[0] ?? null
}

export function findBrowserShellRecentlyClosedEntry(
  snapshot: BrowserShellRecentlyClosedTabsSnapshot,
  request: BrowserShellRecentlyClosedEntryRemoveRequest,
): BrowserShellRecentlyClosedEntry | null {
  return orderedBrowserShellRecentlyClosedEntries(snapshot).find((entry) => {
    if (entry.id !== request.id) return false
    return request.type ? entry.type === request.type : true
  }) ?? null
}
