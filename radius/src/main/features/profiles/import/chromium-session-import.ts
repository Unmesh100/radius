import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { BrowserShellImportedTabsSnapshot } from '@shared/profiles/contracts'

const SESSION_SIGNATURE = 'SNSS'
const SESSION_HEADER_BYTES = 8

const COMMAND_SET_TAB_WINDOW = 0
const COMMAND_SET_TAB_INDEX_IN_WINDOW = 2
const COMMAND_UPDATE_TAB_NAVIGATION = 6
const COMMAND_SET_SELECTED_NAVIGATION_INDEX = 7
const COMMAND_SET_SELECTED_TAB_IN_INDEX = 8
const COMMAND_SET_PINNED_STATE = 12
const COMMAND_TAB_CLOSED = 16
const COMMAND_WINDOW_CLOSED = 17
const COMMAND_SET_ACTIVE_WINDOW = 20
const COMMAND_TAB_NAVIGATION_PATH_PRUNED = 24
const COMMAND_SET_TAB_GROUP = 25
const COMMAND_SET_TAB_GROUP_METADATA = 27
const COMMAND_SET_TAB_SPLIT = 36
const COMMAND_SET_TAB_SPLIT_METADATA = 37
const COMMAND_INITIAL_STATE_MARKER = 255

type ParsedNavigation = {
  index: number
  url: string
  title?: string
}

type ParsedTab = {
  id: number
  windowId?: number
  visualIndex?: number
  selectedNavigationIndex?: number
  pinned?: boolean
  groupId?: string
  splitId?: string
  navigations: Map<number, ParsedNavigation>
}

type ParsedWindow = {
  id: number
  selectedTabIndex?: number
}

type ParsedGroup = {
  id: string
  name?: string
  collapsed?: boolean
}

type ParsedSplit = {
  id: string
  axis: 'horizontal' | 'vertical'
  ratio?: number
}

class PickleReader {
  private readonly data: Buffer
  private readonly payloadOffset: number
  private readonly endOffset: number
  private offset: number

  constructor(data: Buffer) {
    this.data = data
    const payloadSize = data.length >= 4 ? data.readUInt32LE(0) : 0
    const headerSize = data.length >= 4 && payloadSize <= data.length - 4
      ? data.length - payloadSize
      : 4
    this.payloadOffset = headerSize
    this.endOffset = Math.min(data.length, headerSize + payloadSize)
    this.offset = this.payloadOffset
  }

  private advance(byteLength: number): number | null {
    if (byteLength < 0 || this.offset + byteLength > this.endOffset) {
      this.offset = this.endOffset
      return null
    }
    const start = this.offset
    this.offset = alignPickleOffset(this.offset + byteLength)
    if (this.offset > this.endOffset) this.offset = this.endOffset
    return start
  }

  readBool(): boolean | null {
    const offset = this.advance(1)
    return offset === null ? null : this.data[offset] !== 0
  }

  readInt32(): number | null {
    const offset = this.advance(4)
    return offset === null ? null : this.data.readInt32LE(offset)
  }

  readUInt32(): number | null {
    const offset = this.advance(4)
    return offset === null ? null : this.data.readUInt32LE(offset)
  }

  readUInt64(): bigint | null {
    const offset = this.advance(8)
    return offset === null ? null : this.data.readBigUInt64LE(offset)
  }

  readDouble(): number | null {
    const offset = this.advance(8)
    return offset === null ? null : this.data.readDoubleLE(offset)
  }

  readString(): string | null {
    const byteLength = this.readInt32()
    if (byteLength === null || byteLength < 0) return null
    const offset = this.advance(byteLength)
    return offset === null ? null : this.data.subarray(offset, offset + byteLength).toString('utf8')
  }

  readString16(): string | null {
    const charLength = this.readInt32()
    if (charLength === null || charLength < 0) return null
    const byteLength = charLength * 2
    const offset = this.advance(byteLength)
    return offset === null ? null : this.data.subarray(offset, offset + byteLength).toString('utf16le')
  }
}

function alignPickleOffset(offset: number): number {
  return (offset + 3) & ~3
}

function tokenId(high: bigint, low: bigint): string {
  return `chromium-${high.toString(16)}-${low.toString(16)}`
}

function readIdAndIndexPayload(payload: Buffer): { id: number; index: number } | null {
  if (payload.length < 8) return null
  return {
    id: payload.readInt32LE(0),
    index: payload.readInt32LE(4),
  }
}

function readSessionFileTimestamp(name: string): bigint | null {
  const match = /_(\d+)$/.exec(name)
  if (!match) return null
  try {
    return BigInt(match[1])
  } catch {
    return null
  }
}

function compareSessionFileNamesDescending(a: string, b: string): number {
  const aTimestamp = readSessionFileTimestamp(a)
  const bTimestamp = readSessionFileTimestamp(b)
  if (aTimestamp !== null && bTimestamp !== null && aTimestamp !== bTimestamp) {
    return aTimestamp > bTimestamp ? -1 : 1
  }
  if (aTimestamp !== null && bTimestamp === null) return -1
  if (aTimestamp === null && bTimestamp !== null) return 1
  return b.localeCompare(a, undefined, { numeric: true })
}

function chromiumSessionFileCandidates(profilePath: string): string[] {
  const candidates: string[] = []
  const sessionsDirectory = join(profilePath, 'Sessions')

  try {
    const sessionFiles = readdirSync(sessionsDirectory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.startsWith('Session_'))
      .map((entry) => entry.name)
      .sort(compareSessionFileNamesDescending)
    candidates.push(...sessionFiles.map((name) => join(sessionsDirectory, name)))
  } catch {
    // Old Chromium profiles may not have a Sessions directory.
  }

  for (const legacyName of ['Current Session', 'Last Session']) {
    const legacyPath = join(profilePath, legacyName)
    if (existsSync(legacyPath)) candidates.push(legacyPath)
  }

  return candidates
}

export function chromiumSessionPathExists(profilePath: string): boolean {
  return chromiumSessionFileCandidates(profilePath).length > 0
}

function isImportableRestoredUrl(value: string): boolean {
  const url = value.trim()
  if (!url || url === 'about:blank' || url === 'about:srcdoc') return false

  try {
    const parsed = new URL(url)
    return ['http:', 'https:', 'file:'].includes(parsed.protocol)
  } catch {
    return false
  }
}

function parseUpdateTabNavigation(payload: Buffer): { tabId: number; navigation: ParsedNavigation } | null {
  const reader = new PickleReader(payload)
  const tabId = reader.readInt32()
  const index = reader.readInt32()
  const url = reader.readString()
  const title = reader.readString16()
  if (tabId === null || index === null || url === null) return null

  return {
    tabId,
    navigation: {
      index,
      url,
      ...(title ? { title } : {}),
    },
  }
}

function parseTabGroupPayload(payload: Buffer): { tabId: number; groupId?: string } | null {
  if (payload.length < 25) return null
  const tabId = payload.readInt32LE(0)
  const hasGroup = payload[24] !== 0
  if (!hasGroup) return { tabId }

  const high = payload.readBigUInt64LE(8)
  const low = payload.readBigUInt64LE(16)
  return {
    tabId,
    groupId: tokenId(high, low),
  }
}

function parseTabGroupMetadata(payload: Buffer): ParsedGroup | null {
  const reader = new PickleReader(payload)
  const high = reader.readUInt64()
  const low = reader.readUInt64()
  const name = reader.readString16()
  reader.readUInt32()
  const collapsed = reader.readBool()
  if (high === null || low === null) return null

  return {
    id: tokenId(high, low),
    ...(name ? { name } : {}),
    collapsed: collapsed ?? false,
  }
}

function parseTabSplitPayload(payload: Buffer): { tabId: number; splitId?: string } | null {
  if (payload.length < 24) return null
  const tabId = payload.readInt32LE(0)
  const high = payload.readBigUInt64LE(8)
  const low = payload.readBigUInt64LE(16)
  return {
    tabId,
    ...(high !== 0n || low !== 0n ? { splitId: tokenId(high, low) } : {}),
  }
}

function chromiumSplitAxisFromOrientation(value: string | null): 'horizontal' | 'vertical' {
  const orientation = value?.toLowerCase()
  // Chrome names the divider orientation: a vertical divider creates left/right panes.
  return orientation === 'horizontal' ? 'vertical' : 'horizontal'
}

function parseTabSplitMetadata(payload: Buffer): ParsedSplit | null {
  const reader = new PickleReader(payload)
  const high = reader.readUInt64()
  const low = reader.readUInt64()
  const ratio = reader.readDouble()
  const orientation = reader.readString()
  if (high === null || low === null) return null

  return {
    id: tokenId(high, low),
    axis: chromiumSplitAxisFromOrientation(orientation),
    ...(ratio !== null && ratio > 0 && ratio < 1 ? { ratio } : {}),
  }
}

function getParsedTab(tabs: Map<number, ParsedTab>, id: number): ParsedTab {
  const existing = tabs.get(id)
  if (existing) return existing
  const tab: ParsedTab = {
    id,
    navigations: new Map<number, ParsedNavigation>(),
  }
  tabs.set(id, tab)
  return tab
}

function getParsedWindow(windows: Map<number, ParsedWindow>, id: number): ParsedWindow {
  const existing = windows.get(id)
  if (existing) return existing
  const window: ParsedWindow = { id }
  windows.set(id, window)
  return window
}

function pruneTabNavigationPath(tab: ParsedTab, index: number, count: number): void {
  if (count <= 0) return
  const selected = tab.selectedNavigationIndex
  if (selected !== undefined) {
    if (selected >= index && selected < index + count) tab.selectedNavigationIndex = index - 1
    else if (selected >= index + count) tab.selectedNavigationIndex = selected - count
  }
  tab.navigations = new Map([...tab.navigations.values()]
    .filter((navigation) => navigation.index < index || navigation.index >= index + count)
    .map((navigation) => {
      const next = navigation.index >= index
        ? { ...navigation, index: navigation.index - count }
        : navigation
      return [next.index, next]
    }))
}

function selectedNavigationForTab(tab: ParsedTab): ParsedNavigation | null {
  const navigations = [...tab.navigations.values()].sort((a, b) => a.index - b.index)
  if (navigations.length === 0) return null

  const selectedNavigationIndex = tab.selectedNavigationIndex
  const selected = selectedNavigationIndex === undefined
    ? navigations[navigations.length - 1]
    : navigations.find((navigation) => navigation.index >= selectedNavigationIndex)
      ?? navigations[navigations.length - 1]
  // Choose the current entry before filtering unsupported schemes so an
  // internal page never gets replaced by an older (or newer) web history URL.
  return selected && isImportableRestoredUrl(selected.url) ? selected : null
}

function sortTabsByVisualIndex(tabs: ParsedTab[]): ParsedTab[] {
  return [...tabs].sort((a, b) => {
    const aIndex = a.visualIndex ?? Number.MAX_SAFE_INTEGER
    const bIndex = b.visualIndex ?? Number.MAX_SAFE_INTEGER
    const delta = aIndex - bIndex
    return delta === 0 ? a.id - b.id : delta
  })
}

function selectedTabOffset(window: ParsedWindow, tabs: ParsedTab[]): number {
  if (tabs.length === 0) return -1
  const selectedIndex = window.selectedTabIndex
  if (selectedIndex === undefined) return 0
  const exactIndex = tabs.findIndex((tab) => tab.visualIndex === selectedIndex)
  if (exactIndex >= 0) return exactIndex
  if (selectedIndex >= 0 && selectedIndex < tabs.length) return selectedIndex
  return 0
}

function buildImportedTabsSnapshot(
  tabsById: Map<number, ParsedTab>,
  windowsById: Map<number, ParsedWindow>,
  groupsById: Map<string, ParsedGroup>,
  splitsById: Map<string, ParsedSplit>,
  activeWindowId: number | null,
): BrowserShellImportedTabsSnapshot | null {
  const windows = [...windowsById.values()].sort((a, b) => a.id - b.id)
  const fallbackWindow = windows.length === 0 ? [{ id: 0 }] : windows
  const importedTabs: BrowserShellImportedTabsSnapshot['tabs'] = []
  const groupTabIndexes = new Map<string, number[]>()
  const splitTabIndexes = new Map<string, number[]>()
  let activeTabIndex: number | null = null

  for (const window of fallbackWindow) {
    const windowTabs = sortTabsByVisualIndex(
      [...tabsById.values()].filter((tab) => windows.length === 0 || tab.windowId === window.id),
    )
    const selectedOffset = selectedTabOffset(window, windowTabs)
    const firstImportedIndexForWindow = importedTabs.length
    const importedIndexesForWindow = new Map<number, number>()

    for (const tab of windowTabs) {
      const navigation = selectedNavigationForTab(tab)
      if (!navigation) continue

      const index = importedTabs.length
      importedTabs.push({
        url: navigation.url.trim(),
        sourceSessionId: tab.id,
        ...(navigation.title ? { title: navigation.title } : {}),
        ...(tab.groupId ? { groupId: tab.groupId } : {}),
        ...(tab.pinned && !tab.groupId ? { pinned: true } : {}),
      })
      importedIndexesForWindow.set(tab.id, index)
      if (tab.groupId) {
        const indexes = groupTabIndexes.get(tab.groupId) ?? []
        indexes.push(index)
        groupTabIndexes.set(tab.groupId, indexes)
      }
      if (tab.splitId) {
        const indexes = splitTabIndexes.get(tab.splitId) ?? []
        indexes.push(index)
        splitTabIndexes.set(tab.splitId, indexes)
      }
    }

    if (activeTabIndex === null && (activeWindowId === null || activeWindowId === window.id)) {
      const selectedTab = selectedOffset >= 0 ? windowTabs[selectedOffset] : undefined
      activeTabIndex = selectedTab
        ? importedIndexesForWindow.get(selectedTab.id) ?? firstImportedIndexForWindow
        : firstImportedIndexForWindow
    }
  }

  if (importedTabs.length === 0) return null

  const now = Date.now()
  const groups = [...groupTabIndexes.entries()]
    .filter(([, tabIndexes]) => tabIndexes.length > 0)
    .map(([id, tabIndexes], index) => {
      const group = groupsById.get(id)
      return {
        id,
        name: group?.name || `Imported Group ${index + 1}`,
        collapsed: group?.collapsed ?? false,
        createdAt: now,
        tabIndexes,
      }
    })
  const splits = [...splitTabIndexes.entries()]
    .filter(([, tabIndexes]) => tabIndexes.length > 1)
    .map(([id, tabIndexes]) => {
      const split = splitsById.get(id)
      const ratio = split?.ratio
      const sizes = typeof ratio === 'number' && tabIndexes.length === 2
        ? [ratio, 1 - ratio]
        : undefined
      return {
        id,
        axis: split?.axis ?? 'horizontal',
        tabIndexes,
        ...(sizes ? { sizes } : {}),
        ...(activeTabIndex !== null && tabIndexes.includes(activeTabIndex) ? { activeTabIndex } : {}),
      }
    })

  return {
    version: 1,
    tabs: importedTabs,
    groups,
    ...(splits.length > 0 ? { splits } : {}),
    activeTabIndex: activeTabIndex !== null && activeTabIndex >= 0 && activeTabIndex < importedTabs.length
      ? activeTabIndex
      : 0,
  }
}

export function parseChromiumSessionBuffer(data: Buffer): BrowserShellImportedTabsSnapshot | null {
  if (data.length < SESSION_HEADER_BYTES || data.subarray(0, 4).toString('ascii') !== SESSION_SIGNATURE) {
    return null
  }

  const tabsById = new Map<number, ParsedTab>()
  const windowsById = new Map<number, ParsedWindow>()
  const groupsById = new Map<string, ParsedGroup>()
  const splitsById = new Map<string, ParsedSplit>()
  let activeWindowId: number | null = null
  let offset = SESSION_HEADER_BYTES

  while (offset + 2 <= data.length) {
    const commandSize = data.readUInt16LE(offset)
    offset += 2
    if (commandSize <= 0 || offset + commandSize > data.length) break

    const commandId = data[offset]
    const payload = data.subarray(offset + 1, offset + commandSize)
    offset += commandSize
    if (commandId === COMMAND_INITIAL_STATE_MARKER) continue

    switch (commandId) {
      case COMMAND_SET_TAB_WINDOW: {
        if (payload.length < 8) break
        const windowId = payload.readInt32LE(0)
        const tabId = payload.readInt32LE(4)
        getParsedTab(tabsById, tabId).windowId = windowId
        getParsedWindow(windowsById, windowId)
        break
      }
      case COMMAND_SET_TAB_INDEX_IN_WINDOW: {
        const parsed = readIdAndIndexPayload(payload)
        if (parsed) getParsedTab(tabsById, parsed.id).visualIndex = parsed.index
        break
      }
      case COMMAND_UPDATE_TAB_NAVIGATION: {
        const parsed = parseUpdateTabNavigation(payload)
        if (parsed) {
          getParsedTab(tabsById, parsed.tabId).navigations.set(parsed.navigation.index, parsed.navigation)
        }
        break
      }
      case COMMAND_SET_SELECTED_NAVIGATION_INDEX: {
        const parsed = readIdAndIndexPayload(payload)
        if (parsed) getParsedTab(tabsById, parsed.id).selectedNavigationIndex = parsed.index
        break
      }
      case COMMAND_SET_SELECTED_TAB_IN_INDEX: {
        const parsed = readIdAndIndexPayload(payload)
        if (parsed) getParsedWindow(windowsById, parsed.id).selectedTabIndex = parsed.index
        break
      }
      case COMMAND_SET_PINNED_STATE: {
        if (payload.length < 5) break
        getParsedTab(tabsById, payload.readInt32LE(0)).pinned = payload[4] !== 0
        break
      }
      case COMMAND_TAB_CLOSED: {
        if (payload.length >= 4) tabsById.delete(payload.readInt32LE(0))
        break
      }
      case COMMAND_WINDOW_CLOSED: {
        if (payload.length >= 4) windowsById.delete(payload.readInt32LE(0))
        break
      }
      case COMMAND_SET_ACTIVE_WINDOW: {
        if (payload.length >= 4) activeWindowId = payload.readInt32LE(0)
        break
      }
      case COMMAND_TAB_NAVIGATION_PATH_PRUNED: {
        if (payload.length < 12) break
        const tab = getParsedTab(tabsById, payload.readInt32LE(0))
        pruneTabNavigationPath(tab, payload.readInt32LE(4), payload.readInt32LE(8))
        break
      }
      case COMMAND_SET_TAB_GROUP: {
        const parsed = parseTabGroupPayload(payload)
        if (parsed) getParsedTab(tabsById, parsed.tabId).groupId = parsed.groupId
        break
      }
      case COMMAND_SET_TAB_GROUP_METADATA: {
        const parsed = parseTabGroupMetadata(payload)
        if (parsed) groupsById.set(parsed.id, parsed)
        break
      }
      case COMMAND_SET_TAB_SPLIT: {
        const parsed = parseTabSplitPayload(payload)
        if (parsed) {
          const tab = getParsedTab(tabsById, parsed.tabId)
          if (parsed.splitId) tab.splitId = parsed.splitId
          else delete tab.splitId
        }
        break
      }
      case COMMAND_SET_TAB_SPLIT_METADATA: {
        const parsed = parseTabSplitMetadata(payload)
        if (parsed) splitsById.set(parsed.id, parsed)
        break
      }
    }
  }

  return buildImportedTabsSnapshot(tabsById, windowsById, groupsById, splitsById, activeWindowId)
}

export function readChromiumLastTabsSnapshot(profilePath: string): BrowserShellImportedTabsSnapshot | null {
  for (const candidate of chromiumSessionFileCandidates(profilePath)) {
    try {
      const snapshot = parseChromiumSessionBuffer(readFileSync(candidate))
      if (snapshot?.tabs.length) return snapshot
    } catch {
      // Session files are sometimes rotated while the source browser is open.
    }
  }

  return null
}
