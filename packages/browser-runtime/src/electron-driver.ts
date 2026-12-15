import type { BrowserWindowModel, BrowserWindowCommand, BrowserGroupObservation, BrowserWindowCloseBatchResult, BrowserTabPlacement, BrowserTabSplitCommand } from './contracts'
import type { BrowserWindowDriver } from './session'
import { validateBrowserTabNavigation, validateBrowserTabPlacement, validateBrowserTabSelection, type BrowserTabSelection } from './contracts'

export interface NativeClosePlan {
  tabIds: number[]
  expectedModelRevision: string
  expectedLayoutRevision?: string
  expectedGroupMetadata?: Record<string, string>
}

export interface NativeSessionWindow {
  isDestroyed(): boolean
  on(event: string, listener: (...args: unknown[]) => void): unknown
  removeListener(event: string, listener: (...args: unknown[]) => void): unknown
  getBrowserTabModelSnapshot(): BrowserWindowModel
  getBrowserTabIds(): number[]
  hasBrowserTab(tabId: number): boolean
  getBrowserTabObservationToken(): string | null
  getBrowserTabClosePlan?(tabId: number, mode: 'other' | 'right'): { tabIds: number[]; expectedModelRevision: string } | null
  getBrowserTabGroupClosePlan?(groupId: number, mode: 'other' | 'right' | 'members'): NativeClosePlan | null
  getBrowserTabCellClosePlan?(tabId: number, cellId: string): NativeClosePlan | null
  getBrowserTab(tabId: number): { id: number; webContentsHandleId: number; focused?: boolean; loading?: boolean; url?: string } | null
  getBrowserTabGroups(): BrowserGroupObservation[]
  updateBrowserTabGroup(groupId: number, options: { collapsed?: boolean; title?: string; metadata?: unknown }): BrowserGroupObservation | null
  deleteBrowserTabGroup?(groupId: number): boolean
  materializeBrowserTab(tabId: number): { id: number; materialized: boolean } | null
  selectBrowserTab?(target: BrowserTabSelection): {
    success: boolean; error?: string; changed?: boolean; activeTabId?: number; revision?: number; layoutRevision?: number
  }
  createBrowserTab(options: Record<string, unknown>): unknown
  createPlacedBrowserTab?(options: Record<string, unknown>): {
    webContentsHandleId: number; acceptedRevision: number; acceptedLayoutRevision: number
  } | null
  duplicateBrowserTab(tabId: number, options: { active: boolean }): { id: number } | null
  setBrowserTabPinned(tabId: number, pinned: boolean): unknown
  setBrowserTabMuted(tabId: number, muted: boolean): unknown
  setBrowserTabHighlighted(tabId: number, active: boolean): { focused?: boolean } | null
  focusBrowserTabViewport(handleId: number): boolean
  requestCloseBrowserTab(tabId: number, prompt: (isReload: boolean, reply: (accepted: boolean) => void) => void): Promise<boolean>
  requestCloseBrowserTabsSession?(tabIds: readonly number[], options: { expectedRevision?: number; expectedModelRevision?: string; expectedLayoutRevision?: string; expectedGroupMetadata?: Record<string, string>; closeGroupId?: number; captureTabIds?: number[] },
    prompt: (tabId: number, reload: boolean, reply: (accepted: boolean) => void) => void,
    authorize: (tabId: number) => boolean): Promise<BrowserWindowCloseBatchResult>
  goBackBrowserTab(tabId: number): unknown
  goForwardBrowserTab(tabId: number): unknown
  reloadBrowserTab(tabId: number, options?: { ignoreCache?: boolean }): unknown
  stopBrowserTab(tabId: number): unknown
  navigateBrowserTab(tabId: number, url: string, options?: { replaceCurrentEntry?: boolean }): unknown
  navigateBrowserTabWithOptions?(tabId: number, url: string, options: { replaceCurrentEntry: boolean }): unknown
  applyBrowserTabModelTransaction(plan: Record<string, unknown>): { success: boolean; error: string; revision: number; layoutRevision: number; groupIds?: Record<string, number> }
  applyBrowserTabSplitCommand?(command: BrowserTabSplitCommand): { success: boolean; error: string; revision: number; layoutRevision: number }
}

export interface WindowSessionPolicy {
  /** Only trusted application code chooses profiles, preloads and web preferences.
   * model, when supplied, is the caller's validated placement snapshot; native
   * creation still enforces its revision fence. It is never renderer input. */
  newTabOptions(url?: string, placement?: BrowserTabPlacement, model?: BrowserWindowModel): Record<string, unknown>
  confirmBeforeUnload(tabId: number, isReload: boolean): Promise<boolean>
  didActivate?(tabId: number, focus?: 'default' | 'content'): void
  /** UI hosting may finish after selection. The application can own a fenced,
   * viewport-ready focus handoff; preserve cancels an earlier pending request. */
  requestFocus?(tabId: number, focus: 'default' | 'content' | 'preserve'): void
}

/** Resolve the active close once, on main, before asynchronous close policy. */
export function resolveActiveCloseCommand(window: Pick<NativeSessionWindow, 'getBrowserTabModelSnapshot'>,
  command: BrowserWindowCommand): Exclude<BrowserWindowCommand, { type: 'close-active' }> | null {
  if (command.type !== 'close-active') return command
  const tabId = window.getBrowserTabModelSnapshot().activeTabId
  if (tabId === null) return null
  if (!Number.isSafeInteger(tabId) || tabId <= 0) throw Error('Invalid native active tab identity')
  return { type: 'close', tabId }
}

/** Resolve native semantic targets once before any asynchronous application policy. */
export function resolveCloseCommand(window: Pick<NativeSessionWindow, 'getBrowserTabModelSnapshot' | 'getBrowserTabClosePlan' | 'getBrowserTabGroupClosePlan' | 'getBrowserTabCellClosePlan'>,
  intent: BrowserWindowCommand): Exclude<BrowserWindowCommand, { type: 'close-active' | 'close-other' | 'close-right' | 'close-outside-group' | 'close-right-of-group' | 'close-group' | 'close-cell' }> | null {
  const command = resolveActiveCloseCommand(window, intent)
  if (!command) return command
  let plan: NativeClosePlan | null
  let retainedTabId: number | undefined
  if (command.type === 'close-cell') {
    if (!Number.isSafeInteger(command.tabId) || command.tabId <= 0 || command.tabId > 0x7fff_ffff
      || typeof command.cellId !== 'string' || !command.cellId || command.cellId.length > 256) throw Error('Invalid native cell identity')
    if (typeof window.getBrowserTabCellClosePlan !== 'function') throw Error('The Electron fork must provide BrowserWindow.getBrowserTabCellClosePlan()')
    plan = window.getBrowserTabCellClosePlan(command.tabId, command.cellId)
  } else if (command.type === 'close-outside-group' || command.type === 'close-right-of-group' || command.type === 'close-group') {
    if (!Number.isSafeInteger(command.groupId) || command.groupId <= 0 || command.groupId > 0x7fff_ffff) throw Error('Invalid native group identity')
    if (typeof window.getBrowserTabGroupClosePlan !== 'function') throw Error('The Electron fork must provide BrowserWindow.getBrowserTabGroupClosePlan()')
    plan = window.getBrowserTabGroupClosePlan(command.groupId, command.type === 'close-group' ? 'members' : command.type === 'close-outside-group' ? 'other' : 'right')
  } else if (command.type === 'close-other' || command.type === 'close-right') {
    if (!Number.isSafeInteger(command.tabId) || command.tabId <= 0 || command.tabId > 0x7fff_ffff) throw Error('Invalid native close anchor')
    if (typeof window.getBrowserTabClosePlan !== 'function') throw Error('The Electron fork must provide BrowserWindow.getBrowserTabClosePlan()')
    retainedTabId = command.tabId
    plan = window.getBrowserTabClosePlan(command.tabId, command.type === 'close-other' ? 'other' : 'right')
  } else return command
  if (!plan || !Array.isArray(plan.tabIds) || plan.tabIds.length > 1000
    || plan.tabIds.some(id => !Number.isSafeInteger(id) || id <= 0 || id > 0x7fff_ffff || id === retainedTabId)
    || new Set(plan.tabIds).size !== plan.tabIds.length
    || typeof plan.expectedModelRevision !== 'string' || !/^(0|[1-9]\d{0,19})$/.test(plan.expectedModelRevision)
    || BigInt(plan.expectedModelRevision) > 0xffff_ffff_ffff_ffffn) throw Error('Invalid native close plan')
  if (command.type === 'close-cell' && (plan.tabIds.length !== 1 || plan.tabIds[0] !== command.tabId
    || typeof plan.expectedLayoutRevision !== 'string' || !/^(0|[1-9]\d{0,19})$/.test(plan.expectedLayoutRevision)
    || BigInt(plan.expectedLayoutRevision) > 0xffff_ffff_ffff_ffffn)) throw Error('Invalid native cell close plan')
  if (command.type === 'close-group' && (!plan.expectedGroupMetadata
    || Object.keys(plan.expectedGroupMetadata).length !== 1
    || typeof plan.expectedGroupMetadata[command.groupId] !== 'string')) throw Error('Invalid native group close fence')
  return { type: 'close-tabs', tabIds: [...plan.tabIds], expectedModelRevision: plan.expectedModelRevision,
    ...(command.type === 'close-group' ? { closeGroupId: command.groupId, expectedGroupMetadata: { ...plan.expectedGroupMetadata } } : {}),
    ...(command.type === 'close-cell' ? { expectedLayoutRevision: plan.expectedLayoutRevision } : {}) }
}

export function electronWindowDriver(window: NativeSessionWindow, policy: WindowSessionPolicy): BrowserWindowDriver {
  for (const key of ['getBrowserTabModelSnapshot', 'getBrowserTabObservationToken', 'applyBrowserTabModelTransaction', 'requestCloseBrowserTab'] as const) {
    if (typeof window[key] !== 'function') throw Error(`The Electron fork must provide BrowserWindow.${key}()`)
  }
  const assertLive = () => { if (window.isDestroyed()) throw Error('Browser window is closed') }
  return {
    read: () => { assertLive(); return window.getBrowserTabModelSnapshot() },
    observationToken: () => {
      assertLive()
      const token = window.getBrowserTabObservationToken()
      if (token !== null && (typeof token !== 'string' || !token)) throw Error('Invalid native tab observation token')
      return token ?? undefined
    },
    observe(changed, closed) {
      window.on('browser-tab-model-changed', changed)
      window.on('closed', closed)
      return () => {
        window.removeListener('browser-tab-model-changed', changed)
        window.removeListener('closed', closed)
      }
    },
    async execute(intent: BrowserWindowCommand) {
      assertLive()
      let command = resolveCloseCommand(window, intent)
      if (!command) return { closed: false }
      if (command.type === 'navigate') validateBrowserTabNavigation(command)
      // Explicit optimistic-concurrency intent is checked at execution, after
      // any IPC/queue delay. Target-only commands still avoid a full model read.
      if ((command.type === 'navigate' || command.type === 'select') && command.expectedRevision !== undefined) {
        if (!Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 0
          || command.expectedRevision !== window.getBrowserTabModelSnapshot().revision) throw Error('The native command is stale')
      }
      if (command.type === 'navigate-active') {
        const tabId = window.getBrowserTabModelSnapshot().activeTabId
        if (tabId === null) return { accepted: false, reason: 'empty-window' }
        if (!Number.isSafeInteger(tabId) || tabId <= 0) throw Error('Invalid native active tab identity')
        command = command.action === 'reload-or-stop'
          ? { type: command.action, tabId, ignoreCache: command.ignoreCache }
          : { type: command.action, tabId }
      }
      if (command.type === 'capability') throw Error('Capabilities are dispatched by the window session')
      if (command.type === 'select') {
        validateBrowserTabSelection(command.target, command.focus, command.expectedRevision)
        if (typeof window.selectBrowserTab !== 'function') throw Error('The Electron fork must provide BrowserWindow.selectBrowserTab()')
        const result = window.selectBrowserTab(command.target)
        if (!result?.success) throw Error(result?.error || 'Native selection was rejected')
        const tabId = result.activeTabId
        if (!Number.isSafeInteger(tabId) || (tabId as number) <= 0 || typeof result.changed !== 'boolean'
          || !Number.isSafeInteger(result.revision) || (result.revision as number) < 0
          || !Number.isSafeInteger(result.layoutRevision) || (result.layoutRevision as number) < 0
          || command.target.kind === 'tab' && tabId !== command.target.tabId) throw Error('Invalid native selection receipt')
        if (policy.requestFocus) {
          policy.requestFocus(tabId!, command.focus ?? 'default')
          return { ...result, focusRequested: command.focus !== 'preserve' }
        }
        const focused = command.focus !== 'preserve' && window.focusBrowserTabViewport(tabId!)
        if (focused) policy.didActivate?.(tabId!, command.focus === 'content' ? 'content' : 'default')
        return { ...result, focused }
      }
      if (command.type === 'close-tabs') {
        if (typeof window.requestCloseBrowserTabsSession !== 'function') throw Error('The Electron fork must provide BrowserWindow.requestCloseBrowserTabsSession()')
        const result = await window.requestCloseBrowserTabsSession(command.tabIds,
          { ...(command.expectedRevision === undefined ? {} : { expectedRevision: command.expectedRevision }),
            ...(command.expectedModelRevision === undefined ? {} : { expectedModelRevision: command.expectedModelRevision }),
            ...(command.expectedLayoutRevision === undefined ? {} : { expectedLayoutRevision: command.expectedLayoutRevision }),
            ...(command.expectedGroupMetadata === undefined ? {} : { expectedGroupMetadata: command.expectedGroupMetadata }),
            ...(command.closeGroupId === undefined ? {} : { closeGroupId: command.closeGroupId }), captureTabIds: [] },
          (id, reload, reply) => { void policy.confirmBeforeUnload(id, reload).then(reply, () => reply(false)) },
          () => !window.isDestroyed())
        // Never publish native history/undo payloads to a UI client.
        return { acceptedRevision: result.acceptedRevision, acceptedLayoutRevision: result.acceptedLayoutRevision,
          ids: result.ids, activeTabId: result.activeTabId, closedTabIds: result.closedTabIds,
          blockedTabIds: result.blockedTabIds, results: result.results, windowDestroyed: result.windowDestroyed,
          ...(result.groupRemoved === undefined ? {} : { groupRemoved: result.groupRemoved }) }
      }
      if (command.type === 'open') {
        validateBrowserTabPlacement(command.placement, command.expectedRevision)
        if (command.placement) {
          if (typeof window.createPlacedBrowserTab !== 'function') throw Error('The Electron fork must provide BrowserWindow.createPlacedBrowserTab()')
          const created = window.createPlacedBrowserTab({ ...policy.newTabOptions(command.url, command.placement),
            ...(command.active === undefined ? {} : { active: command.active, highlighted: command.active }),
            placement: { ...command.placement }, expectedRevision: command.expectedRevision,
          })
          if (!created || !Number.isSafeInteger(created.webContentsHandleId) || created.webContentsHandleId <= 0
            || !Number.isSafeInteger(created.acceptedRevision) || created.acceptedRevision < 0
            || !Number.isSafeInteger(created.acceptedLayoutRevision) || created.acceptedLayoutRevision < 0) {
            throw Error('Native semantic tab creation was rejected')
          }
          return { tabId: created.webContentsHandleId, acceptedRevision: created.acceptedRevision,
            acceptedLayoutRevision: created.acceptedLayoutRevision }
        }
        const created = window.createBrowserTab({ ...policy.newTabOptions(command.url),
          ...(command.active === undefined ? {} : { active: command.active, highlighted: command.active }),
        }) as { webContentsHandleId?: number } | null
        if (!created?.webContentsHandleId) throw Error('Native tab creation was rejected')
        return { tabId: created.webContentsHandleId }
      }
      if (command.type === 'transaction') {
        const result = window.applyBrowserTabModelTransaction(command.plan)
        if (!result.success) throw Error(result.error)
        return result
      }
      if (command.type === 'split-command') {
        if (typeof window.applyBrowserTabSplitCommand !== 'function') throw Error('The Electron fork must provide BrowserWindow.applyBrowserTabSplitCommand()')
        const result = window.applyBrowserTabSplitCommand(command.command)
        if (!result.success) throw Error(result.error)
        if (!Number.isSafeInteger(result.revision) || !Number.isSafeInteger(result.layoutRevision)) throw Error('Native split command returned no committed revisions')
        return result
      }
      if (command.type === 'toggle-group-collapsed') {
        if (!Number.isSafeInteger(command.groupId) || command.groupId <= 0) throw Error('Invalid native group identity')
        for (const method of ['getBrowserTabGroups', 'updateBrowserTabGroup'] as const) {
          if (typeof window[method] !== 'function') throw Error(`The Electron fork must provide BrowserWindow.${method}()`)
        }
        // Read only native groups, not every tab/history/layout. No asynchronous
        // boundary separates this native read from the single property update.
        // Never create a missing group or repair membership as part of collapse.
        const group = window.getBrowserTabGroups().find(group => group.id === command.groupId)
        if (!group) throw Error('Group is not owned by this browser window')
        const collapsed = !group.collapsed
        const updated = window.updateBrowserTabGroup(group.id, { collapsed })
        if (!updated || updated.id !== group.id || updated.collapsed !== collapsed) throw Error('Native group update was rejected')
        return { groupId: group.id, collapsed }
      }
      // Fork holder ids and browser tab ids share the native SessionID. Read
      // only the target, not a serialized list of every tab on every command.
      const targetId = command.type === 'navigate' && command.tabId === undefined
        ? window.getBrowserTabModelSnapshot().activeTabId : command.tabId
      if (targetId === null) return { accepted: false, reason: 'empty-window' }
      if (!Number.isSafeInteger(targetId) || targetId === undefined || targetId <= 0) throw Error('Invalid native tab identity')
      const tab = window.getBrowserTab(targetId)
      if (!tab) throw Error('Tab is not owned by this browser window')
      switch (command.type) {
        case 'set-pinned':
        case 'set-muted': {
          const method = command.type === 'set-pinned' ? 'setBrowserTabPinned' : 'setBrowserTabMuted'
          if (typeof window[method] !== 'function') throw Error(`The Electron fork must provide BrowserWindow.${method}()`)
          if (!window[method](tab.id, command.value)) throw Error('Native tab update was rejected')
          return { tabId: tab.id, accepted: true }
        }
        case 'duplicate': {
          if (typeof window.duplicateBrowserTab !== 'function') throw Error('The Electron fork must provide BrowserWindow.duplicateBrowserTab()')
          const result = window.duplicateBrowserTab(tab.id, { active: command.active !== false })
          if (!result?.id) throw Error('Native tab duplication was rejected')
          return { tabId: result.id }
        }
        case 'materialize': {
          if (typeof window.materializeBrowserTab !== 'function') throw Error('The Electron fork must provide BrowserWindow.materializeBrowserTab()')
          const result = window.materializeBrowserTab(tab.id)
          if (!result?.materialized) throw Error('Native background materialization was rejected')
          return { tabId: result.id, materialized: true }
        }
        case 'navigate': {
          if (command.replaceCurrentEntry !== undefined && typeof window.navigateBrowserTabWithOptions !== 'function') {
            throw Error('The Electron fork must provide BrowserWindow.navigateBrowserTabWithOptions()')
          }
          const accepted = command.replaceCurrentEntry === undefined
            ? window.navigateBrowserTab(tab.id, command.url)
            : window.navigateBrowserTabWithOptions!(tab.id, command.url, { replaceCurrentEntry: command.replaceCurrentEntry })
          if (!accepted) throw Error('Native navigation was rejected')
          // Loading a background target must not select it or steal focus.
          // A selected viewport handoff is still main-owned and authorization
          // fenced; neither the receipt nor the UI predicts the loaded state.
          if (command.focus !== undefined && tab.focused === true) {
            if (policy.requestFocus) policy.requestFocus(tab.id, command.focus)
            else if (command.focus !== 'preserve' && window.focusBrowserTabViewport(tab.id)) {
              policy.didActivate?.(tab.id, command.focus === 'content' ? 'content' : 'default')
            }
          }
          return { tabId: tab.id, accepted: true }
        }
        case 'activate': {
          const result = window.setBrowserTabHighlighted(tab.id, true)
          if (!result?.focused) throw Error('Native tab activation was rejected')
          window.focusBrowserTabViewport(command.tabId)
          policy.didActivate?.(command.tabId)
          return { activated: true }
        }
        case 'close-page':
        case 'close': {
          const tabId = command.tabId
          return { closed: await window.requestCloseBrowserTab(tab.id, (isReload, reply) => {
            void policy.confirmBeforeUnload(tabId, isReload).then(reply, () => reply(false))
          }) }
        }
        case 'back': window.goBackBrowserTab(tab.id); break
        case 'forward': window.goForwardBrowserTab(tab.id); break
        case 'reload':
        case 'reload-or-stop': {
          if (command.ignoreCache !== undefined && typeof command.ignoreCache !== 'boolean') throw Error('Invalid reload cache policy')
          if (command.type === 'reload-or-stop' && typeof tab.loading !== 'boolean') throw Error('Native tab loading state is unavailable')
          const stopped = command.type === 'reload-or-stop' && tab.loading
          const result = stopped ? window.stopBrowserTab(tab.id)
            : window.reloadBrowserTab(tab.id, { ignoreCache: command.ignoreCache === true })
          if (!result) throw Error('Native navigation was rejected')
          return { accepted: true, action: stopped ? 'stop' : 'reload' }
        }
        case 'stop': window.stopBrowserTab(tab.id); break
      }
      return { accepted: true }
    },
  }
}
