import { BrowserWindow, ipcMain, session, type IpcMainInvokeEvent } from 'electron'
import { getProfileRegistry } from '@main/features/profiles/registry/profile-registry'
import { NATIVE_BROWSER_RECENTLY_CLOSED_GET_CHANNEL } from '@shared/native-browser/contracts'
import {
  RECENTLY_CLOSED_TABS_CLEAR_CHANNEL, RECENTLY_CLOSED_ENTRIES_REMOVE_CHANNEL,
  RECENTLY_CLOSED_TAB_GROUPS_RECORD_CHANNEL, RECENTLY_CLOSED_TABS_LIST_CHANNEL,
  RECENTLY_CLOSED_TABS_RECORD_CHANNEL, RECENTLY_CLOSED_WINDOWS_RESTORE_CHANNEL,
  normalizeBrowserShellRecentlyClosedTabGroupEntry, normalizeBrowserShellRecentlyClosedTabEntry,
  normalizeBrowserShellRecentlyClosedWindowEntry,
  type BrowserShellRecentlyClosedEntryRemoveRequest, type BrowserShellRecentlyClosedEntryType,
  type BrowserShellRecentlyClosedTabGroupRecordRequest, type BrowserShellRecentlyClosedTabRecordRequest,
  type BrowserShellRecentlyClosedTabsListRequest, type BrowserShellRecentlyClosedTabsSnapshot,
  type BrowserShellRecentlyClosedWindowRecordRequest, type BrowserShellRecentlyClosedWindowRestoreRequest,
  type BrowserShellRecentlyClosedWindowRestoreResponse,
} from '@shared/tabs/recently-closed'
import { undoLedgerStorage } from './recently-closed-storage-runtime'
import { presentUndoGroup, presentUndoTab } from './recently-closed-storage-presentation'
export { closeUndoLedgerStorage } from './recently-closed-storage-runtime'

type ResolveProfileId = (windowId: number) => string | null
type RegisterRecentlyClosedTabHandlersOptions = {
  restoreWindow?: (window: BrowserWindow, entryId: string) => Promise<BrowserShellRecentlyClosedWindowRestoreResponse>
  shouldPersistProfile?: (profileId: string | null) => boolean
  captureAuthorization?: (window: BrowserWindow) => () => boolean
}
const emptySnapshot = (): BrowserShellRecentlyClosedTabsSnapshot => ({ version: 1, tabs: [], tabGroups: [], windows: [] })

/** Resolve once on main. A queued operation must never follow a new default
 * profile or renderer-supplied path while the storage worker is busy. */
function storagePathFor(profileId: string | null): string {
  const registry = getProfileRegistry()
  const id = profileId || registry.getDefaultProfileId()
  const profile = id ? registry.getProfile(id) : null
  if (!profile || profile.offTheRecord) throw Error('Persistent undo profile is unavailable')
  const native = session.fromPartition(profile.partition)
  if (!native.isPersistent() || !native.storagePath) throw Error('Undo requires a persistent content Session')
  return native.storagePath
}

/** Native capture/restore still own browser state. Only the application ledger's
 * disk I/O and complete-file JSON work live on the lazy, single-writer worker. */
export function nativeRecentlyClosedStore(profileId: string): import('./native-recently-closed-service').NativeUndoStore {
  if (!profileId) throw Error('Native undo profile is unavailable')
  const path = storagePathFor(profileId)
  return {
    lookup: target => undoLedgerStorage.lookup(path, target),
    record: entry => undoLedgerStorage.record(path, [{ type: 'tab', entry }]),
    recordBatch: entries => undoLedgerStorage.record(path, entries.map(entry => ({ type: 'tab', entry }))),
    recordGroup: entry => undoLedgerStorage.record(path, [{ type: 'tabGroup', entry }]),
    remove: async target => { await undoLedgerStorage.remove(path, target) },
  }
}

function createId(type: string, closedAt: number): string {
  return `closed-${type}-${closedAt.toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export async function recordRecentlyClosedTab(profileId: string | null, request: BrowserShellRecentlyClosedTabRecordRequest) {
  const closedAt = Date.now()
  const entry = normalizeBrowserShellRecentlyClosedTabEntry({
    ...request, id: request.id || createId('tab', closedAt), closedAt: request.closedAt ?? closedAt,
  })
  if (!entry) return null
  // Dispatch before the first await, including window-close/quit callbacks.
  await undoLedgerStorage.record(storagePathFor(profileId), [{ type: 'tab', entry }])
  return presentUndoTab(entry)
}

export async function recordRecentlyClosedTabGroup(profileId: string | null, request: BrowserShellRecentlyClosedTabGroupRecordRequest) {
  const closedAt = Date.now(), id = request.id || createId('tab-group', closedAt)
  const entry = normalizeBrowserShellRecentlyClosedTabGroupEntry({
    ...request, id, closedAt: request.closedAt ?? closedAt,
    tabs: request.tabs.map((tab, index) => ({
      ...tab, id: tab.id || `${id}-tab-${index}`, closedAt: tab.closedAt ?? closedAt,
      groupId: tab.groupId ?? request.groupId,
    })),
  })
  if (!entry) return null
  await undoLedgerStorage.record(storagePathFor(profileId), [{ type: 'tabGroup', entry }])
  return presentUndoGroup(entry)
}

export async function recordRecentlyClosedWindow(profileId: string | null, request: BrowserShellRecentlyClosedWindowRecordRequest) {
  const closedAt = Date.now()
  const entry = normalizeBrowserShellRecentlyClosedWindowEntry({
    ...request, id: request.id || createId('window', closedAt), closedAt: request.closedAt ?? closedAt,
  })
  if (!entry) return null
  await undoLedgerStorage.record(storagePathFor(profileId), [{ type: 'window', entry }])
  return entry
}

export function listRecentlyClosedTabs(profileId: string | null, request: BrowserShellRecentlyClosedTabsListRequest = {}) {
  return undoLedgerStorage.list(storagePathFor(profileId), request)
}
export function removeRecentlyClosedEntry(profileId: string | null, id: string, type?: BrowserShellRecentlyClosedEntryType) {
  return undoLedgerStorage.remove(storagePathFor(profileId), { id, ...(type ? { type } : {}) })
}
export function clearRecentlyClosedTabs(profileId: string | null) {
  return undoLedgerStorage.clear(storagePathFor(profileId))
}

export function registerRecentlyClosedTabHandlers(resolveProfileId: ResolveProfileId, options: RegisterRecentlyClosedTabHandlersOptions = {}): void {
  const eligible = (profileId: string | null) => {
    const profile = profileId ? getProfileRegistry().getProfile(profileId) : null
    return Boolean(profile && !profile.offTheRecord && (options.shouldPersistProfile?.(profileId) ?? true))
  }
  const scope = (event: IpcMainInvokeEvent) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || window.isDestroyed() || event.senderFrame !== event.sender.mainFrame) throw Error('Undo requires its owning window document')
    const profileId = resolveProfileId(window.id), frame = event.senderFrame
    if (!eligible(profileId)) return null
    const authorized = options.captureAuthorization?.(window) ?? (() => false)
    if (!authorized()) throw Error('Undo window is not authorized')
    const path = storagePathFor(profileId)
    return { window, profileId, check: () => {
      if (!authorized() || window.isDestroyed() || event.sender.isDestroyed() || frame !== event.sender.mainFrame
        || resolveProfileId(window.id) !== profileId || !eligible(profileId) || storagePathFor(profileId) !== path) {
        throw Error('Undo window or profile changed during storage operation')
      }
    } }
  }
  ipcMain.handle(RECENTLY_CLOSED_TABS_RECORD_CHANNEL, async (event, request: unknown) => {
    const owner = scope(event)
    if (!owner) return null
    const entry = await recordRecentlyClosedTab(owner.profileId, request as BrowserShellRecentlyClosedTabRecordRequest)
    owner.check()
    return entry
  })
  ipcMain.handle(RECENTLY_CLOSED_TAB_GROUPS_RECORD_CHANNEL, async (event, request: unknown) => {
    const owner = scope(event)
    if (!owner) return null
    const entry = await recordRecentlyClosedTabGroup(owner.profileId, request as BrowserShellRecentlyClosedTabGroupRecordRequest)
    owner.check()
    return entry
  })
  const list = async (event: IpcMainInvokeEvent, request: unknown) => {
    const owner = scope(event)
    if (!owner) return emptySnapshot()
    const snapshot = await listRecentlyClosedTabs(owner.profileId, request as BrowserShellRecentlyClosedTabsListRequest)
    owner.check()
    return snapshot
  }
  ipcMain.handle(RECENTLY_CLOSED_TABS_LIST_CHANNEL, list)
  ipcMain.handle(NATIVE_BROWSER_RECENTLY_CLOSED_GET_CHANNEL, list)
  ipcMain.handle(RECENTLY_CLOSED_TABS_CLEAR_CHANNEL, async event => {
    const owner = scope(event)
    if (!owner) return emptySnapshot()
    const snapshot = await clearRecentlyClosedTabs(owner.profileId)
    owner.check()
    return snapshot
  })
  ipcMain.handle(RECENTLY_CLOSED_ENTRIES_REMOVE_CHANNEL, async (event, request: unknown) => {
    const owner = scope(event)
    if (!owner) return emptySnapshot()
    const { id, type } = (request ?? {}) as BrowserShellRecentlyClosedEntryRemoveRequest
    const snapshot = await removeRecentlyClosedEntry(owner.profileId, id, type)
    owner.check()
    return snapshot
  })
  ipcMain.handle(RECENTLY_CLOSED_WINDOWS_RESTORE_CHANNEL, async (event, request: unknown) => {
    const owner = scope(event)
    const id = (request as BrowserShellRecentlyClosedWindowRestoreRequest | null)?.id
    if (!owner || typeof id !== 'string' || !id.trim() || !options.restoreWindow) return { restored: false }
    // Use the same main session capability as Cmd+Shift+T: one shared restore
    // reservation, authorization fence and durable consumption, not a second
    // read/create-window/remove orchestration in this legacy IPC adapter.
    const result = await options.restoreWindow(owner.window, id)
    owner.check()
    return result
  })
}
