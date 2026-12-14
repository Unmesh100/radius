import { randomUUID } from 'node:crypto'
import type { WindowCapability } from '@inspector/browser-runtime'
import type { BrowserWindowModel, BrowserWindowCloseBatchResult } from '@shared/browser-runtime/window-session'
import {
  findBrowserShellRecentlyClosedEntry, newestBrowserShellRecentlyClosedEntry,
  normalizeBrowserShellRecentlyClosedTabEntry, normalizeBrowserShellRecentlyClosedTabGroupEntry, tabSessionSnapshotForRecentlyClosedTab,
  tabSessionSnapshotForRecentlyClosedTabGroup,
  type BrowserShellRecentlyClosedEntryRemoveRequest, type BrowserShellRecentlyClosedTabEntry,
  type BrowserShellRecentlyClosedTabsSnapshot, type BrowserShellRecentlyClosedWindowEntry,
  type BrowserShellRecentlyClosedTabGroupEntry,
  type BrowserShellRecentlyClosedEntry,
} from '@shared/tabs/recently-closed'
import type { BrowserShellPersistedTabGroup, BrowserShellTabSessionSnapshot } from '@shared/tabs/tab-session'
import { isNewtabUrl, toUserFacingInternalPageUrl } from '@shared/internal-pages/urls'

export interface NativeCloseReceipt {
  closed: boolean
  reason?: string
  closedAt?: number
  flags?: number
  warnings?: number
  sessionJSON?: string
  captureError?: string
}
export interface NativeUndoWindow {
  getBrowserTab(tabId: number): { url?: string } | null
  getBrowserTabModelSnapshot(): BrowserWindowModel
  requestCloseBrowserTabSession(tabId: number, prompt: (reload: boolean, reply: (accept: boolean) => void) => void,
    authorize: () => boolean, captureSession?: boolean): Promise<NativeCloseReceipt>
  requestCloseBrowserTabsSession(tabIds: readonly number[], options: { expectedRevision?: number; expectedModelRevision?: string; expectedLayoutRevision?: string; expectedGroupMetadata?: Record<string, string>; closeGroupId?: number; captureTabIds: number[] },
    prompt: (tabId: number, reload: boolean, reply: (accept: boolean) => void) => void,
    authorize: (tabId: number) => boolean): Promise<BrowserWindowCloseBatchResult & { groupSessionJSON?: string; receipts: Array<NativeCloseReceipt & { tabId: number }> }>
  restoreBrowserTabSession(json: string, options: Record<string, unknown>, authorize: () => boolean): Promise<{
    restoredIds: number[]
    restoredIdsByTabIndex: number[]
    diagnostics: { skippedTabCount: number; skippedGroupCount: number; layoutError?: string }
  }>
}
export interface NativeUndoStore {
  list?(): BrowserShellRecentlyClosedTabsSnapshot | Promise<BrowserShellRecentlyClosedTabsSnapshot>
  lookup?(target?: BrowserShellRecentlyClosedEntryRemoveRequest): BrowserShellRecentlyClosedEntry | null | Promise<BrowserShellRecentlyClosedEntry | null>
  record(entry: BrowserShellRecentlyClosedTabEntry): void | Promise<void>
  recordBatch?(entries: BrowserShellRecentlyClosedTabEntry[]): void | Promise<void>
  recordGroup?(entry: BrowserShellRecentlyClosedTabGroupEntry): void | Promise<void>
  remove(entry: BrowserShellRecentlyClosedEntryRemoveRequest): void | Promise<void>
}
export function requireNativeUndoWindow(value: unknown): NativeUndoWindow {
  if (!value || typeof value !== 'object') throw Error('Native undo window is unavailable')
  for (const method of ['getBrowserTab', 'getBrowserTabModelSnapshot', 'requestCloseBrowserTabSession', 'requestCloseBrowserTabsSession', 'restoreBrowserTabSession']) {
    if (typeof (value as Record<string, unknown>)[method] !== 'function') throw Error(`Electron fork is missing ${method}`)
  }
  return value as NativeUndoWindow
}
export interface NativeUndoPolicy {
  profileId: string
  persistent: boolean
  isTabExcluded(tabId: number): boolean
}
export interface NativeRecentlyClosedDependencies {
  window: NativeUndoWindow
  policy(): NativeUndoPolicy
  authorization(): () => boolean
  store(profileId: string): NativeUndoStore
  restoreOptions(): Record<string, unknown>
  confirmBeforeUnload(tabId: number, reload: boolean): Promise<boolean>
  restoreWindow(entry: BrowserShellRecentlyClosedWindowEntry): boolean
  changed(): void
  report(error: unknown): void
}

// Two windows in one profile must not restore the same ledger entry while
// native preparation is running. No browser state is stored here.
const restoring = new Set<string>()
const unconsumed = new Set<string>()
// Reserve before the asynchronous read too. Two windows must not both obtain
// the same stale entry while one worker response is still in flight.
const restoringProfiles = new Set<string>()

function legacyNativeJSON(snapshot: BrowserShellTabSessionSnapshot, indexes: readonly (number | undefined)[]): string {
  return JSON.stringify({ schemaVersion: 1, window: {
    tabs: snapshot.tabs.map((tab, index) => ({ ...tab, restoreTabIndex: indexes[index] })),
    groups: snapshot.groups.map(group => ({ id: group.id, title: group.name,
      nativeGroupId: group.nativeGroupId, color: group.color, collapsed: group.collapsed,
      tabIds: group.tabIds, preserveWhenEmpty: group.preserveWhenEmpty,
      metadataJSON: group.metadata === undefined ? undefined : JSON.stringify(group.metadata) })),
    activeTabId: snapshot.activeTabId,
  } })
}

function liveGroup(model: BrowserWindowModel, savedId: string | undefined): BrowserShellPersistedTabGroup | undefined {
  if (!savedId) return undefined
  for (const group of model.groups) {
    const metadata = group.metadataJson ? JSON.parse(group.metadataJson) : undefined
    if (metadata?.radius?.group?.id !== savedId) continue
    return { id: savedId, nativeGroupId: group.id, name: group.title ?? '', color: group.color,
      collapsed: group.collapsed, createdAt: metadata.radius.group.createdAt ?? 0,
      tabIds: [], metadata }
  }
  return undefined
}

/** Product policy and a profile ledger; Chromium still owns every mutation. */
export class NativeRecentlyClosedService implements WindowCapability {
  private disposed = false
  constructor(private readonly deps: NativeRecentlyClosedDependencies) {}

  private fence(policy: NativeUndoPolicy, authorized: () => boolean, closingTabId?: number): () => boolean {
    const excluded = closingTabId !== undefined && policy.isTabExcluded(closingTabId)
    return () => {
      if (this.disposed || !authorized()) return false
      try {
        const current = this.deps.policy()
        return current.profileId === policy.profileId && current.persistent === policy.persistent
          && (closingTabId === undefined || current.isTabExcluded(closingTabId) === excluded)
      } catch { return false } // A removed profile cannot leave a native prompt unanswered.
    }
  }

  async close(tabId: number, authorized: () => boolean, recordRecentlyClosed = true): Promise<Pick<NativeCloseReceipt, 'closed' | 'reason'>> {
    const policy = this.deps.policy(), current = this.fence(policy, authorized, tabId)
    if (!current()) throw Error('Native close is not authorized')
    const capture = recordRecentlyClosed && this.shouldCapture(tabId, policy)
    const receipt = await this.deps.window.requestCloseBrowserTabSession(tabId, (reload, reply) => {
      void this.deps.confirmBeforeUnload(tabId, reload).then(value => reply(current() && value), () => reply(false))
    }, current, capture)
    if (capture) await this.recordClose(tabId, receipt, policy, current)
    // A window-session caller may be a UI client. Native history is consumed
    // by the ledger on main, never returned across that command boundary.
    return { closed: receipt.closed, ...(receipt.reason === undefined ? {} : { reason: receipt.reason }) }
  }

  async closeTabs(tabIds: readonly number[], authorized: () => boolean, expectedRevision?: number, expectedModelRevision?: string, expectedLayoutRevision?: string, expectedGroupMetadata?: Record<string, string>, closeGroupId?: number): Promise<BrowserWindowCloseBatchResult> {
    const policy = this.deps.policy()
    const current = this.fence(policy, authorized)
    if (!current()) throw Error('Native close is not authorized')
    const targets = new Map(tabIds.map(id => [id, { current: this.fence(policy, authorized, id), capture: this.shouldCapture(id, policy) }]))
    if (closeGroupId !== undefined) {
      if (typeof expectedGroupMetadata?.[closeGroupId] !== 'string') throw Error('Missing native group metadata fence')
      const metadata = JSON.parse(expectedGroupMetadata[closeGroupId] || '{}')
      if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw Error('Invalid native group metadata')
      if (metadata.radius?.group?.managed === true) throw Error('Managed groups cannot be deleted by a tab command')
    }
    const result = await this.deps.window.requestCloseBrowserTabsSession(tabIds,
      { ...(expectedRevision === undefined ? {} : { expectedRevision }),
        ...(expectedModelRevision === undefined ? {} : { expectedModelRevision }),
        ...(expectedLayoutRevision === undefined ? {} : { expectedLayoutRevision }),
        ...(expectedGroupMetadata === undefined ? {} : { expectedGroupMetadata }),
        ...(closeGroupId === undefined ? {} : { closeGroupId }),
        captureTabIds: [...targets].filter(([, value]) => value.capture).map(([id]) => id) },
      (id, reload, reply) => {
        void this.deps.confirmBeforeUnload(id, reload).then(value => reply(Boolean(targets.get(id)?.current() && value)), () => reply(false))
      }, id => id === 0 && closeGroupId !== undefined ? current() : targets.get(id)?.current() === true)
    const recorded = new Set<number>()
    const entries: BrowserShellRecentlyClosedTabEntry[] = []
    for (const receipt of result.receipts) {
      const target = targets.get(receipt.tabId)
      if (!target || recorded.has(receipt.tabId) || !result.closedTabIds.includes(receipt.tabId) || !receipt.closed) {
        this.deps.report(Error('Native close batch returned an invalid undo target'))
        continue
      }
      recorded.add(receipt.tabId)
      if (target.capture) {
        const entry = this.closeEntry(receipt.tabId, receipt, target.current)
        if (entry) entries.push(entry)
      }
    }
    let group: BrowserShellRecentlyClosedTabGroupEntry | null = null
    if (closeGroupId !== undefined && result.groupRemoved && result.groupSessionJSON
      && entries.length === tabIds.length && entries.length > 0 && current()) {
      try {
        const saved = JSON.parse(result.groupSessionJSON)
        const descriptor = saved.window?.groups?.[0]
        if (saved.schemaVersion !== 1 || saved.window.groups.length !== 1
          || descriptor.nativeGroupId !== closeGroupId || saved.window.tabs.length !== tabIds.length
          || new Set(saved.window.tabs.map((tab: { browserTabId: number }) => tab.browserTabId)).size !== tabIds.length
          || saved.window.tabs.some((tab: { browserTabId: number }) => !recorded.has(tab.browserTabId))) throw Error('Invalid native group undo capture')
        const metadata = JSON.parse(descriptor.metadataJSON || '{}')
        group = normalizeBrowserShellRecentlyClosedTabGroupEntry({
          id: `closed-group-${randomUUID()}`, closedAt: Math.max(...entries.map(entry => entry.closedAt)),
          groupId: metadata.radius?.group?.id ?? metadata.electronPersistentTabGroup?.id ?? `native-${closeGroupId}`,
          title: descriptor.title, color: descriptor.color, collapsed: descriptor.collapsed,
          nativeSessionJSON: result.groupSessionJSON,
          tabs: [...entries].sort((a, b) => (a.tabIndex ?? 0) - (b.tabIndex ?? 0)).map(entry => {
            const { nativeSessionJSON: _nativeSessionJSON, ...tab } = entry
            return tab
          }),
        })
        if (!group) throw Error('Invalid native recently closed group')
      } catch (error) { this.deps.report(error) }
    }
    if (entries.length) {
      try {
        const store = this.deps.store(policy.profileId)
        if (group) {
          if (!store.recordGroup) throw Error('Native grouped undo ledger is unavailable')
          await store.recordGroup(group)
        } else if (store.recordBatch) await store.recordBatch(entries)
        else for (const entry of entries) await store.record(entry)
        this.deps.changed()
      } catch (error) { this.deps.report(error) }
    }
    // Raw native history stays on main. The adapter receives only acceptance.
    return { acceptedRevision: result.acceptedRevision, acceptedLayoutRevision: result.acceptedLayoutRevision,
      ids: result.ids, activeTabId: result.activeTabId, closedTabIds: result.closedTabIds,
      blockedTabIds: result.blockedTabIds, results: result.results, windowDestroyed: result.windowDestroyed,
      ...(result.groupRemoved === undefined ? {} : { groupRemoved: result.groupRemoved }) }
  }

  private shouldCapture(tabId: number, policy: NativeUndoPolicy): boolean {
    if (!policy.persistent || policy.isTabExcluded(tabId)) return false
    const tab = this.deps.window.getBrowserTab(tabId)
    const url = toUserFacingInternalPageUrl(tab?.url ?? '')
    return Boolean(url) && url !== 'about:blank' && !isNewtabUrl(url) && !url.startsWith('chrome://print')
  }

  private async recordClose(tabId: number, receipt: NativeCloseReceipt, policy: NativeUndoPolicy, current: () => boolean): Promise<void> {
    const entry = this.closeEntry(tabId, receipt, current)
    if (!entry) return
    try {
      await this.deps.store(policy.profileId).record(entry)
      this.deps.changed()
    } catch (error) { this.deps.report(error) }
  }

  private closeEntry(tabId: number, receipt: NativeCloseReceipt, current: () => boolean): BrowserShellRecentlyClosedTabEntry | null {
    if (!receipt.closed || !current()) return null
    try {
      if (receipt.flags !== 0 || !receipt.sessionJSON || receipt.captureError
        || typeof receipt.warnings !== 'number' || receipt.warnings > 7) {
        throw Error(`Native close has no persistable undo capture: ${receipt.captureError ?? 'invalid flags'}`)
      }
      const saved = JSON.parse(receipt.sessionJSON)
      const closed = saved.window?.tabs?.[0]
      if (saved.schemaVersion !== 1 || saved.window.tabs.length !== 1 || closed.browserTabId !== tabId) {
        throw Error('Native close returned a different tab')
      }
      const entry = normalizeBrowserShellRecentlyClosedTabEntry({ ...closed,
        id: `closed-tab-${randomUUID()}`, closedAt: receipt.closedAt, tabIndex: closed.restoreTabIndex,
        nativeSessionJSON: receipt.sessionJSON })
      if (!entry) throw Error('Invalid native recently closed entry')
      return entry
    } catch (error) { this.deps.report(error) }
    // Failure to persist cannot make an already committed close look cancelled.
    return null
  }

  async execute(command: string, argument: unknown): Promise<unknown> {
    if (command !== 'restore') throw Error('Unsupported recently-closed command')
    const policy = this.deps.policy(), current = this.fence(policy, this.deps.authorization())
    if (!current()) throw Error('Native undo is not authorized')
    if (!policy.persistent) return { restored: false }
    let target: BrowserShellRecentlyClosedEntryRemoveRequest | undefined
    if (argument !== undefined) {
      if (!argument || typeof argument !== 'object' || Array.isArray(argument)) throw Error('Invalid undo target')
      const value = argument as Record<string, unknown>
      if (typeof value.id !== 'string' || !value.id || Object.keys(value).some(key => !['id', 'type'].includes(key))
        || value.type !== undefined && !['tab', 'tabGroup', 'window'].includes(String(value.type))) throw Error('Invalid undo target')
      target = value as BrowserShellRecentlyClosedEntryRemoveRequest
    }
    if (restoringProfiles.has(policy.profileId)) throw Error('An entry is already being restored for this profile')
    restoringProfiles.add(policy.profileId)
    try { return await this.restore(policy, current, target) }
    finally { restoringProfiles.delete(policy.profileId) }
  }

  private async restore(policy: NativeUndoPolicy, current: () => boolean, target?: BrowserShellRecentlyClosedEntryRemoveRequest): Promise<unknown> {
    const store = this.deps.store(policy.profileId)
    let entry: BrowserShellRecentlyClosedEntry | null
    if (store.lookup) entry = await store.lookup(target)
    else {
      if (!store.list) throw Error('Native undo lookup is unavailable')
      const snapshot = await store.list()
      entry = target ? findBrowserShellRecentlyClosedEntry(snapshot, target) : newestBrowserShellRecentlyClosedEntry(snapshot)
    }
    if (!entry) return { restored: false }
    const key = JSON.stringify([policy.profileId, entry.type, entry.id])
    if (restoring.has(key)) throw Error('This entry is already being restored')
    if (unconsumed.has(key)) throw Error('This entry has an unconsumed native restore; automatic retry is unsafe')
    restoring.add(key)
    try {
      if (!current()) throw Error('Native undo is not authorized')
      if (entry.type === 'window') {
        if (!this.deps.restoreWindow(entry.entry)) return { restored: false }
      } else {
        let json = entry.entry.nativeSessionJSON
        if (!json) {
          const group = liveGroup(this.deps.window.getBrowserTabModelSnapshot(), entry.entry.groupId)
          json = legacyNativeJSON(entry.type === 'tab'
            ? tabSessionSnapshotForRecentlyClosedTab(entry.entry, group)
            : tabSessionSnapshotForRecentlyClosedTabGroup(entry.entry, group),
          entry.type === 'tab' ? [entry.entry.tabIndex] : entry.entry.tabs.map(tab => tab.tabIndex))
        }
        const result = await this.restorePreparedNativeSession(json, current)
        if (!result.restoredIds.length || result.diagnostics.skippedTabCount || result.diagnostics.skippedGroupCount || result.diagnostics.layoutError) {
          if (result.restoredIds.length) unconsumed.add(key)
          throw Error('Native undo did not completely restore the saved entry')
        }
      }
      // A native commit already happened. Consume once even if window/auth
      // changed after commit; leaving it available would duplicate the restore.
      unconsumed.add(key)
      await store.remove({ id: entry.id, type: entry.type })
      unconsumed.delete(key)
      this.deps.changed()
      return { restored: true, entryId: entry.id }
    } finally { restoring.delete(key) }
  }

  private async restorePreparedNativeSession(json: string, current: () => boolean) {
    for (let attempt = 0; attempt < 5; attempt++) {
      if (!current()) throw Error('Native undo is not authorized')
      try {
        return await this.deps.window.restoreBrowserTabSession(json, this.deps.restoreOptions(), current)
      } catch (error) {
        // This exact native rejection occurs only before RestoreWindowSession
        // starts. Keep the same reserved entry and payload; never replay a
        // partial commit, a generic error, or an already-unconsumed receipt.
        if (!(error instanceof Error) || error.message !== 'Native browser changed during restore'
          || attempt === 4) throw error
        await new Promise<void>(resolve => setImmediate(resolve))
      }
    }
    throw Error('Native undo preparation did not settle')
  }

  dispose(): void { this.disposed = true }
}
