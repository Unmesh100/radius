import { startChatSubmissionTrace } from '@renderer/lib/observability/chat-submission-trace'
import { readHostChatInspector, refreshChatInspector } from '@renderer/features/chat/inspector/inspector-client'
import { subscribeChatInspectorOpen } from '@renderer/features/chat/inspector/inspector-navigation'
import {
  getCoronaSurfaceCapabilitySnapshot,
  getRadiusCoreHostApiRequestGroupPaths,
  getRadiusCoreHostApiSubscriptionGroupPaths,
  isCoronaCapabilityAllowedForSurface,
} from '@shared/radius-core-surfaces/capabilities'
import { CORONA_API_VERSION } from '@shared/radius-core-surfaces/corona-api'
import { parseModelFavorites } from '@shared/chat/model-favorites'
import { registerTabDocumentCleanup, unregisterTabDocumentCleanup } from '@renderer/features/tabs/state/tab-document-cleanup'
import type { CoronaSurfaceState } from '@shared/radius-core-surfaces/corona-api'
import type { RadiusCoreSurfaceName } from '@shared/radius-core-surfaces/manifest'
import { parseDialogPlaygroundRequest } from '@shared/dialogs/playground'
import type {
  NativeBrowserCredentialChooseRequest,
  NativeBrowserCredentialChooseResponse,
  NativeBrowserCredentialFillRequest,
  NativeBrowserCredentialSuggestionsRequest,
  NativeBrowserTabGroupSnapshot,
  NativeBrowserTabsSnapshot,
  NativeBrowserTabSnapshot,
} from '@shared/native-browser/contracts'
import {
  attachBrowserShellChatTurnControl,
  observeBrowserShellChatTurn,
} from '@renderer/features/chat/transport/browser-shell-chat-turn-subscription'
import { agentBrowserPreviewStore, installAgentBrowserPreviewBridge } from '@renderer/features/browser-harness/agent-browser-preview-store'
import { rendererAgentTabsBridgeService } from '@renderer/features/tabs/agent-tabs/renderer-agent-tabs-bridge-service'
import { focusedLeaf, type TabSlotsState } from '@renderer/features/tabs/lib/tab-slots'
import { activeTabIdFromNativeSnapshot } from '@renderer/features/tabs/runtime/renderer-native-tab-snapshot-policy'

const runtimeMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('runtime'))
const capabilityMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('capabilities'))
const permissionMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('permissions'))
const viewMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('views'))
const clipboardMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('clipboard'))
const tabsReadMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('tabsRead'))
const tabsMutateMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('tabsMutate'))
const credentialsMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('credentials'))
const windowsReadMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('windowsRead'))
const windowsMutateMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('windowsMutate'))
const profilesReadMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('profilesRead'))
const profilesMutateMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('profilesMutate'))
const commandsMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('commands'))
const workspaceMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('workspace'))
const fsMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('fs'))
const agentMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('agent'))
const projectGitMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('projectGit'))
const projectSettingsMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('projectSettings'))
const worktreeSetupMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('worktreeSetup'))
const debugLogMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('debugLog'))
const terminalMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('terminal'))
const settingsMethodPaths = new Set([
  ...getRadiusCoreHostApiRequestGroupPaths('settings'),
  ...getRadiusCoreHostApiRequestGroupPaths('settingsMutate'),
])
const skillsMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('skills'))
const chatMethodPaths = new Set(getRadiusCoreHostApiRequestGroupPaths('chat'))

const runtimeSubscriptionPaths = new Set(getRadiusCoreHostApiSubscriptionGroupPaths('runtime'))
const permissionSubscriptionPaths = new Set(getRadiusCoreHostApiSubscriptionGroupPaths('permissions'))
const tabsSubscriptionPaths = new Set(getRadiusCoreHostApiSubscriptionGroupPaths('tabs'))
const windowsSubscriptionPaths = new Set(getRadiusCoreHostApiSubscriptionGroupPaths('windows'))
const profilesSubscriptionPaths = new Set(getRadiusCoreHostApiSubscriptionGroupPaths('profiles'))
const commandsSubscriptionPaths = new Set(getRadiusCoreHostApiSubscriptionGroupPaths('commands'))
const workspaceSubscriptionPaths = new Set(getRadiusCoreHostApiSubscriptionGroupPaths('workspace'))
const agentSubscriptionPaths = new Set(getRadiusCoreHostApiSubscriptionGroupPaths('agent'))
const projectGitSubscriptionPaths = new Set(getRadiusCoreHostApiSubscriptionGroupPaths('projectGit'))
const projectSettingsSubscriptionPaths = new Set(getRadiusCoreHostApiSubscriptionGroupPaths('projectSettings'))
const terminalSubscriptionPaths = new Set(getRadiusCoreHostApiSubscriptionGroupPaths('terminal'))
const settingsSubscriptionPaths = new Set(getRadiusCoreHostApiSubscriptionGroupPaths('settings'))
const skillsSubscriptionPaths = new Set(getRadiusCoreHostApiSubscriptionGroupPaths('skills'))
const chatSubscriptionPaths = new Set(getRadiusCoreHostApiSubscriptionGroupPaths('chat'))

/**
 * The identity the host binds to a surface, derived from the surface's own URL
 * and host metadata. The extension page can use this as a convenient default,
 * but cannot forge it in request payloads.
 */
export interface RadiusCoreSurfaceScope {
  chatConversationId: string | null
  /** Host-stamped identity for one mounted internal surface. */
  surfaceId?: string | null
  surfaceName?: RadiusCoreSurfaceName | null
  href?: string | null
  browserTabId?: number
  /** Host-stamped handle id, including for terminal and chat internal pages. */
  webContentsId?: number
}

const chatConversationScopedPaths = new Set<string>([
  'chat.visualizationLoad',
  'chat.visualizationSaveState',
  'chat.visualizationPrepareFrame',
  'chat.visualizationReleaseFrame',
  'chat.hydrateConversation',
  'chat.activeTurnForConversation',
  'chat.resumeTurn',
  'chat.resumeAdvice',
  'chat.stopBackgroundTask',
  'agent.hydrateConversation',
  'agent.activeTurnForConversation',
  'agent.resumeTurn',
  'agent.resumeAdvice',
  'agent.getSubagents',
  'agent.inspector',
  'agent.sendSubagentMessage',
  'agent.getBackgroundTasks',
  'agent.stopBackgroundTask',
  'agent.replyToPermission',
  'agent.replyToPlan',
  'agent.resolveQuestion',
  'agent.focusBrowserPreviewTarget',
  'agent.resumeBrowserPreview',
  'agent.cloudVmAction',
])

const currentWindowGroupKeys = new Map<string, number>()

function toRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
}

function toStringValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function toNumberValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const numberValue = Number(value)
    return Number.isFinite(numberValue) ? numberValue : null
  }
  return null
}

function firstArg(args: unknown[]): Record<string, unknown> {
  return toRecord(args[0])
}

function capabilityFromArg(value: unknown): string {
  if (typeof value === 'string') return value
  const record = toRecord(value)
  return toStringValue(record.capability) || toStringValue(record.permission)
}

function requireChatConversationId(path: string, scope: RadiusCoreSurfaceScope | undefined): string {
  const conversationId = scope?.chatConversationId
  if (!conversationId) {
    throw new Error(`Corona agent path requires a bound conversation surface: ${path}`)
  }
  return conversationId
}

function nativeTabId(request: Record<string, unknown>): number {
  const tabId = toNumberValue(request.tabId ?? request.id)
  if (tabId === null) throw new Error('Corona tabs request requires a numeric tabId')
  return tabId
}

function withNativeTabId(args: unknown[]): Record<string, unknown> {
  const request = firstArg(args)
  return {
    ...request,
    tabId: nativeTabId(request),
  }
}

function numberListFromValue(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  const ids: number[] = []
  const seen = new Set<number>()
  for (const item of value) {
    const id = toNumberValue(item)
    if (id === null || id <= 0 || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

function groupKeyFromRequest(request: Record<string, unknown>): string {
  return toStringValue(request.groupKey).trim()
}

function rememberCurrentWindowGroupKey(request: Record<string, unknown>, groupId: number): void {
  const groupKey = groupKeyFromRequest(request)
  if (!groupKey || !Number.isFinite(groupId) || groupId <= 0) return
  currentWindowGroupKeys.set(groupKey, groupId)
}

function currentWindowGroupIdFromRequest(request: Record<string, unknown>): number | null {
  const directGroupId = toNumberValue(request.groupId ?? request.id)
  if (directGroupId !== null && directGroupId > 0) return directGroupId
  const groupKey = groupKeyFromRequest(request)
  return groupKey ? currentWindowGroupKeys.get(groupKey) ?? null : null
}

function currentWindowGroupOptionsFromRequest(
  request: Record<string, unknown>,
): BrowserShellElectronWebContentsTabGroupOptions {
  const options: BrowserShellElectronWebContentsTabGroupOptions = {}
  const groupId = currentWindowGroupIdFromRequest(request)
  const index = toNumberValue(request.index)
  if (groupId !== null) options.groupId = groupId
  if (index !== null) options.index = index
  if (typeof request.title === 'string') options.title = request.title
  if (typeof request.color === 'string') options.color = request.color
  if (typeof request.collapsed === 'boolean') options.collapsed = request.collapsed
  if (request.metadata !== undefined) options.metadata = request.metadata
  return options
}

function currentWindowGroupPropertiesFromRequest(
  request: Record<string, unknown>,
): { collapsed?: boolean; color?: string; title?: string; metadata?: unknown } {
  const properties: { collapsed?: boolean; color?: string; title?: string; metadata?: unknown } = {}
  if (typeof request.title === 'string') properties.title = request.title
  if (typeof request.color === 'string') properties.color = request.color
  if (typeof request.collapsed === 'boolean') properties.collapsed = request.collapsed
  if (request.metadata !== undefined) properties.metadata = request.metadata
  return properties
}

function currentWebContentsNamespace(): ElectronWebContentsNamespace {
  const namespace = window.webContents
  if (!namespace) throw new Error('Corona tabs require the current-window webContents API')
  return namespace
}

function browserTabIdFromState(state: ElectronWebContentsObservedState & { id: number }): number {
  return typeof state.browserTabId === 'number' && Number.isFinite(state.browserTabId) && state.browserTabId > 0
    ? state.browserTabId
    : state.id
}

type CurrentWindowTabState = ElectronWebContentsObservedState & { id: number }

// Index a snapshot's states by both webContents id and browser tab id. The
// first state (in snapshot order) to claim an id wins, matching a linear
// find() over the states.
function indexCurrentWindowStatesByTabId(
  snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
): Map<number, CurrentWindowTabState> {
  const statesByTabId = new Map<number, CurrentWindowTabState>()
  for (const state of snapshot.states) {
    if (!statesByTabId.has(state.id)) statesByTabId.set(state.id, state)
    if (typeof state.browserTabId === 'number' && !statesByTabId.has(state.browserTabId)) {
      statesByTabId.set(state.browserTabId, state)
    }
  }
  return statesByTabId
}

function resolveCurrentWindowHandle(
  tabId: number,
  state: CurrentWindowTabState | undefined,
  snapshotHandle: ElectronWebContents | undefined,
): ElectronWebContents {
  const namespace = currentWebContentsNamespace()
  if (state) {
    if (snapshotHandle && snapshotHandle.isDestroyed !== true) return snapshotHandle
    const byWebContentsId = namespace.fromId(state.id, {
      adopt: true,
      assumeInCurrentWindow: true,
      initialObservedState: state,
    })
    if (byWebContentsId) return byWebContentsId
  }

  const direct = namespace.fromId(tabId, {
    adopt: true,
    assumeInCurrentWindow: true,
  })
  if (direct) return direct

  throw new Error(`Corona tabs request could not resolve current-window tab: ${tabId}`)
}

// Single-tab requests call methods on the handle (loadURL, reload, ...), so
// they keep fromId()'s hydration and event-client rebind.
function currentWindowHandleForTabId(tabId: number): ElectronWebContents {
  const snapshot = currentWebContentsNamespace().getCurrentWindowSnapshot()
  return resolveCurrentWindowHandle(tabId, indexCurrentWindowStatesByTabId(snapshot).get(tabId), undefined)
}

// Batch requests (group, ungroup) only read handle ids. Resolve every id from
// one snapshot and reuse the handles that snapshot already built, instead of
// a fresh snapshot plus a synchronous fromId() per tab.
function currentWindowHandlesForTabIds(
  tabIds: number[],
  snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot =
  currentWebContentsNamespace().getCurrentWindowSnapshot(),
): ElectronWebContents[] {
  const statesByTabId = indexCurrentWindowStatesByTabId(snapshot)
  const handlesByWebContentsId = new Map<number, ElectronWebContents>()
  for (const handle of snapshot.handles ?? []) handlesByWebContentsId.set(handle.id, handle)
  return tabIds.map((tabId) => {
    const state = statesByTabId.get(tabId)
    return resolveCurrentWindowHandle(tabId, state, state ? handlesByWebContentsId.get(state.id) : undefined)
  })
}

function setCurrentWindowTabHighlighted(handle: ElectronWebContents, highlighted: boolean): boolean {
  if (typeof handle.setHighlighted !== 'function') {
    throw new Error('Corona tabs require ElectronWebContents.setHighlighted')
  }
  return handle.setHighlighted(highlighted)
}

function setCurrentWindowTabMuted(handle: ElectronWebContents, muted: boolean): void {
  if (typeof handle.setAudioMuted !== 'function') {
    throw new Error('Corona tabs require ElectronWebContents.setAudioMuted')
  }
  handle.setAudioMuted(muted)
}

function setCurrentWindowTabFrozen(handle: ElectronWebContents, frozen: boolean): boolean {
  if (typeof handle.setFrozen !== 'function') {
    throw new Error('Corona tabs require ElectronWebContents.setFrozen')
  }
  return handle.setFrozen(frozen)
}

function setCurrentWindowTabAutoDiscardable(handle: ElectronWebContents, autoDiscardable: boolean): boolean {
  if (typeof handle.setAutoDiscardable !== 'function') {
    throw new Error('Corona tabs require ElectronWebContents.setAutoDiscardable')
  }
  return handle.setAutoDiscardable(autoDiscardable)
}

function currentWindowTabIdsForGroupId(
  snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  groupId: number,
): number[] {
  return snapshot.states
    .filter((state) => state.groupId === groupId)
    .map((state) => browserTabIdFromState(state))
}

function nativeGroupSnapshotFromCurrentWindow(
  snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  group: BrowserShellElectronWebContentsTabGroup,
): NativeBrowserTabGroupSnapshot {
  return {
    collapsed: group.collapsed,
    color: group.color,
    id: group.groupId,
    shared: group.shared,
    tabIds: snapshot.states
      .filter((state) => state.groupId === group.groupId)
      .map((state) => browserTabIdFromState(state)),
    title: group.title ?? '',
    windowId: group.windowId,
  }
}

function activeTabIdForCurrentWindowSnapshot(
  snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
): number | null {
  const focusedSlotTabId = snapshot.layout
    ? (focusedLeaf(snapshot.layout as TabSlotsState)?.tabId ?? null)
    : null
  return activeTabIdFromNativeSnapshot(snapshot, focusedSlotTabId)
}

function nativeTabSnapshotFromCurrentWindow(
  state: CurrentWindowTabState,
  index: number,
  activeTabId: number | null,
): NativeBrowserTabSnapshot {
  const highlighted = state.highlighted === true
  const active = activeTabId !== null && state.id === activeTabId
  return {
    active,
    audible: state.audible === true,
    autoDiscardable: state.autoDiscardable !== false,
    browserSurfaceHosted: false,
    crashed: false,
    discarded: state.discarded === true,
    focused: active,
    frozen: state.frozen === true,
    groupId: typeof state.groupId === 'number' ? state.groupId : -1,
    highlighted,
    id: browserTabIdFromState(state),
    index,
    loading: state.loading === true,
    muted: state.muted === true,
    needsAttention: state.needsAttention === true,
    openerTabId: typeof state.openerTabId === 'number' ? state.openerTabId : -1,
    pinned: state.pinned === true,
    selected: active,
    title: typeof state.title === 'string' ? state.title : '',
    url: typeof state.url === 'string' ? state.url : '',
    webContentsId: state.id,
    windowId: typeof state.browserWindowId === 'number' ? state.browserWindowId : 0,
  }
}

function currentWindowNativeTabsSnapshot(): NativeBrowserTabsSnapshot {
  const snapshot = currentWebContentsNamespace().getCurrentWindowSnapshot()
  const activeTabId = activeTabIdForCurrentWindowSnapshot(snapshot)
  const indexById = new Map<number, number>()
  snapshot.ids.forEach((id, index) => {
    if (!indexById.has(id)) indexById.set(id, index)
  })
  return {
    groups: snapshot.groups.map((group) => nativeGroupSnapshotFromCurrentWindow(snapshot, group)),
    surfaceTabs: [],
    tabs: snapshot.states.map((state) => (
      nativeTabSnapshotFromCurrentWindow(state, indexById.get(state.id) ?? -1, activeTabId)
    )),
    windowId: snapshot.states.find((state) => typeof state.browserWindowId === 'number')?.browserWindowId ?? 0,
  }
}

function currentWindowNativeTabSnapshot(tabId: number): NativeBrowserTabSnapshot | null {
  const snapshot = currentWebContentsNamespace().getCurrentWindowSnapshot()
  const state = indexCurrentWindowStatesByTabId(snapshot).get(tabId)
  return state
    ? nativeTabSnapshotFromCurrentWindow(state, snapshot.ids.indexOf(state.id), activeTabIdForCurrentWindowSnapshot(snapshot))
    : null
}

function currentWindowNativeGroupSnapshot(groupId: number): NativeBrowserTabGroupSnapshot | null {
  const snapshot = currentWebContentsNamespace().getCurrentWindowSnapshot()
  const group = snapshot.groups.find((candidate) => candidate.groupId === groupId || candidate.id === groupId)
  return group ? nativeGroupSnapshotFromCurrentWindow(snapshot, group) : null
}

function permissionResult(scope: RadiusCoreSurfaceScope | undefined, permission: string) {
  const granted = isCoronaCapabilityAllowedForSurface(scope?.surfaceName ?? null, permission)
  return {
    permission,
    state: granted ? 'granted' : 'denied',
    ...(granted ? {} : { reason: 'Capability is not declared for this surface.' }),
  }
}

/**
 * Stamp the surface's own conversation onto a conversation-scoped chat request,
 * overwriting any caller-supplied conversation id. Pure so the scoping rule can
 * be unit-tested without the IPC bridge.
 */
export function scopeChatRequestArgs(
  path: string,
  args: unknown[],
  scope: RadiusCoreSurfaceScope | undefined,
): unknown[] {
  if (!chatConversationScopedPaths.has(path)) return args
  const conversationId = requireChatConversationId(path, scope)
  return [{ ...toRecord(args[0]), conversationId }]
}

const sharedChatTurnControlAttachments = new Map<string, {
  refCount: number
  release: () => void
}>()

function retainChatTurnControlAttachment(
  turnId: string,
  conversationId: string,
  surfaceId: string | null | undefined,
): (() => void) | null {
  const normalizedSurfaceId = surfaceId?.trim()
  if (!normalizedSurfaceId) return null
  const key = `${normalizedSurfaceId}\u0000${conversationId}\u0000${turnId}`
  const existing = sharedChatTurnControlAttachments.get(key)
  if (existing) {
    existing.refCount += 1
  } else {
    const attachment = attachBrowserShellChatTurnControl(
      turnId,
      conversationId,
      normalizedSurfaceId,
      'host-api-surface',
    )
    sharedChatTurnControlAttachments.set(key, {
      refCount: 1,
      release: () => attachment.release(),
    })
  }
  let released = false
  return () => {
    if (released) return
    released = true
    const current = sharedChatTurnControlAttachments.get(key)
    if (!current) return
    current.refCount -= 1
    if (current.refCount > 0) return
    sharedChatTurnControlAttachments.delete(key)
    current.release()
  }
}

export function subscribeChatTurnStream(
  kind: 'events' | 'end',
  turnId: string,
  conversationId: string,
  emit: (payload: unknown) => void,
  surfaceId?: string | null,
): () => void {
  const shell = window.browserShell
  const off = kind === 'events'
    ? shell.onChatTurnEvents(turnId, (payload) => emit(payload))
    : shell.onChatTurnEnd(turnId, (payload) => emit(payload))
  const observer = observeBrowserShellChatTurn(
    turnId,
    conversationId,
    kind === 'events' ? 'host-api-events' : 'host-api-end',
  )
  const releaseControl = retainChatTurnControlAttachment(
    turnId,
    conversationId,
    surfaceId,
  )
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    off()
    observer.release()
    releaseControl?.()
  }
}

function getRuntimeContext(scope?: RadiusCoreSurfaceScope) {
  return {
    apiVersion: CORONA_API_VERSION,
    surfaceName: scope?.surfaceName ?? null,
    href: scope?.href ?? (typeof window.location?.href === 'string' ? window.location.href : null),
    hostReady: true,
    chatConversationId: scope?.chatConversationId ?? null,
  }
}

function getRuntimeSurfaceState(scope?: RadiusCoreSurfaceScope): CoronaSurfaceState {
  const context = getRuntimeContext(scope)
  return {
    ...context,
    namespace: 'corona',
    disposed: false,
    webContentsId: 0,
    page: null,
    activeSubscriptions: [],
    webContents: {
      id: 0,
      url: context.href,
      ready: true,
      destroyed: false,
      state: {},
    },
  }
}

async function invokeTabsPath(path: string, args: unknown[]): Promise<unknown> {
  const nativeBrowser = window.browserShell.nativeBrowser
  if (path === 'tabs.getSnapshot') return currentWindowNativeTabsSnapshot()
  if (path === 'tabs.list') return currentWindowNativeTabsSnapshot().tabs
  if (path === 'tabs.get') {
    const tabId = nativeTabId(firstArg(args))
    return currentWindowNativeTabSnapshot(tabId)
  }
  if (path === 'tabs.activate') {
    const tabId = nativeTabId(firstArg(args))
    const handle = currentWindowHandleForTabId(tabId)
    const activated = setCurrentWindowTabHighlighted(handle, true)
    return activated === false ? null : currentWindowNativeTabSnapshot(tabId)
  }
  if (path === 'tabs.move') {
    const request = withNativeTabId(args)
    const index = toNumberValue(request.index)
    if (index === null) throw new Error('Corona tabs.move requires a numeric index')
    const handle = currentWindowHandleForTabId(request.tabId as number)
    currentWebContentsNamespace().moveTabs([handle], { placement: { index } })
    return currentWindowNativeTabSnapshot(request.tabId as number)
  }
  if (path === 'tabs.close') {
    const tabId = nativeTabId(firstArg(args))
    const handle = currentWindowHandleForTabId(tabId)
    const result = await currentWebContentsNamespace().closeTabs([handle], {
      chromePhase: 'fast-if-no-beforeunload',
      snapshotMode: 'full',
      cause: { source: 'extension', label: 'radius-core.tabs.close' },
    })
    return result.closedTabIds.includes(handle.id) && !result.blockedTabIds.includes(handle.id)
  }
  if (path === 'tabs.duplicate') {
    const tabId = nativeTabId(firstArg(args))
    const duplicated = currentWebContentsNamespace().duplicateTab(currentWindowHandleForTabId(tabId))
    return currentWindowNativeTabSnapshot(duplicated.browserTabId ?? duplicated.id)
  }
  if (path === 'tabs.navigate') {
    const request = withNativeTabId(args)
    const tabId = request.tabId as number
    await Promise.resolve(currentWindowHandleForTabId(tabId).loadURL(toStringValue(request.url)))
    return currentWindowNativeTabSnapshot(tabId)
  }
  if (path === 'tabs.reload') {
    const request = withNativeTabId(args)
    const tabId = request.tabId as number
    currentWindowHandleForTabId(tabId).reload({ ignoreCache: request.bypassCache === true })
    return currentWindowNativeTabSnapshot(tabId)
  }
  if (path === 'tabs.goBack') {
    const tabId = nativeTabId(firstArg(args))
    currentWindowHandleForTabId(tabId).goBack()
    return currentWindowNativeTabSnapshot(tabId)
  }
  if (path === 'tabs.goForward') {
    const tabId = nativeTabId(firstArg(args))
    currentWindowHandleForTabId(tabId).goForward()
    return currentWindowNativeTabSnapshot(tabId)
  }
  if (path === 'tabs.stop') {
    const tabId = nativeTabId(firstArg(args))
    currentWindowHandleForTabId(tabId).stop()
    return currentWindowNativeTabSnapshot(tabId)
  }
  if (path === 'tabs.group') {
    const request = firstArg(args)
    const tabIds = numberListFromValue(request.tabIds)
    if (!tabIds.length) return null
    const groupId = currentWebContentsNamespace().groupTabs(
      currentWindowHandlesForTabIds(tabIds),
      currentWindowGroupOptionsFromRequest(request),
    )
    rememberCurrentWindowGroupKey(request, groupId)
    return currentWindowNativeGroupSnapshot(groupId)
  }
  if (path === 'tabs.ungroup') {
    const request = firstArg(args)
    const groupId = currentWindowGroupIdFromRequest(request)
    const tabIds = numberListFromValue(request.tabIds)
    if (!tabIds.length && groupId === null) return true
    const snapshot = currentWebContentsNamespace().getCurrentWindowSnapshot()
    const ungroupTabIds = tabIds.length || groupId === null ? tabIds : currentWindowTabIdsForGroupId(snapshot, groupId)
    if (!ungroupTabIds.length) return true
    return currentWebContentsNamespace().ungroupTabs(currentWindowHandlesForTabIds(ungroupTabIds, snapshot))
  }
  if (path === 'tabs.updateGroup') {
    const request = firstArg(args)
    const groupId = currentWindowGroupIdFromRequest(request)
    if (groupId === null) return null
    const group = currentWebContentsNamespace().updateTabGroup(
      groupId,
      currentWindowGroupPropertiesFromRequest(request),
    )
    rememberCurrentWindowGroupKey(request, group.groupId)
    return currentWindowNativeGroupSnapshot(group.groupId)
  }
  if (path === 'tabs.moveGroup') {
    const request = firstArg(args)
    const groupId = currentWindowGroupIdFromRequest(request)
    const index = toNumberValue(request.index)
    if (groupId === null || index === null) return null
    const group = currentWebContentsNamespace().moveTabGroup(groupId, index)
    rememberCurrentWindowGroupKey(request, group.groupId)
    return currentWindowNativeGroupSnapshot(group.groupId)
  }
  if (path === 'tabs.getSession') return await nativeBrowser.getSession()
  if (path === 'tabs.getSessionWindow') return await nativeBrowser.getSessionWindow(args[0] as never)
  if (path === 'tabs.getSessionWindows') return await nativeBrowser.getSessionWindows()
  if (path === 'tabs.setSessionWindow') return await nativeBrowser.setSessionWindow(firstArg(args) as never)
  if (path === 'tabs.getRecentlyClosed') return await nativeBrowser.getRecentlyClosed()
  if (path === 'tabs.getSavedGroups') return await nativeBrowser.getSavedGroups()
  if (path === 'tabs.openSavedGroup') return await nativeBrowser.openSavedGroup(firstArg(args) as never)
  if (path === 'tabs.removeSavedGroup') return await nativeBrowser.removeSavedGroup(firstArg(args) as never)
  if (path === 'tabs.update') {
    const request = withNativeTabId(args)
    const tabId = request.tabId as number
    const handle = currentWindowHandleForTabId(tabId)
    if (typeof request.url === 'string') await Promise.resolve(handle.loadURL(request.url))
    if (typeof request.active === 'boolean' && request.active) setCurrentWindowTabHighlighted(handle, true)
    if (typeof request.pinned === 'boolean') currentWebContentsNamespace().setTabPinned(handle, request.pinned)
    if (typeof request.muted === 'boolean') setCurrentWindowTabMuted(handle, request.muted)
    if (typeof request.highlighted === 'boolean') setCurrentWindowTabHighlighted(handle, request.highlighted)
    if (typeof request.frozen === 'boolean') setCurrentWindowTabFrozen(handle, request.frozen)
    if (typeof request.autoDiscardable === 'boolean') {
      setCurrentWindowTabAutoDiscardable(handle, request.autoDiscardable)
    }
    return currentWindowNativeTabSnapshot(tabId)
  }
  throw new Error(`Corona tabs method unavailable: ${path}`)
}

function suggestionIdFromRequest(request: Record<string, unknown>): string {
  const suggestionId = toStringValue(request.suggestionId)
  return suggestionId || toStringValue(request.id)
}

async function invokeCredentialsPath(path: string, args: unknown[]): Promise<unknown> {
  const nativeBrowser = window.browserShell.nativeBrowser
  const request = firstArg(args)
  const tabId = nativeTabId(request)
  if (path === 'credentials.getSuggestions') {
    return await nativeBrowser.getCredentialSuggestions({
      tabId,
      ...(request.reason === 'login' ? { reason: 'login' as const } : {}),
    } satisfies NativeBrowserCredentialSuggestionsRequest)
  }

  if (path === 'credentials.choose') {
    const suggestionId = suggestionIdFromRequest(request)
    if (!suggestionId) {
      throw new Error('Corona credentials.choose requires a suggestionId')
    }
    const choice = await nativeBrowser.chooseCredential({
      tabId,
      suggestionId,
    } satisfies NativeBrowserCredentialChooseRequest) as NativeBrowserCredentialChooseResponse
    if (!choice.credentialRef || !choice.username) {
      throw new Error(choice.reason || 'Corona credentials.choose could not find the requested suggestion')
    }
    return {
      credentialRef: choice.credentialRef,
      username: choice.username,
    }
  }

  if (path === 'credentials.fill') {
    const credentialRef = toStringValue(request.credentialRef)
    const suggestionId = suggestionIdFromRequest(request)
    const username = toStringValue(request.username)
    const fieldHint = request.fieldHint === 'username' || request.fieldHint === 'password'
      ? request.fieldHint
      : null
    return await nativeBrowser.fillCredential({
      tabId,
      ...(credentialRef ? { credentialRef } : {}),
      ...(suggestionId ? { suggestionId } : {}),
      ...(username ? { username } : {}),
      ...(fieldHint ? { fieldHint } : {}),
      submit: request.submit === true,
    } satisfies NativeBrowserCredentialFillRequest)
  }

  throw new Error(`Corona credentials method unavailable: ${path}`)
}

async function invokeWindowsPath(path: string, args: unknown[]): Promise<unknown> {
  const nativeBrowser = window.browserShell.nativeBrowser
  if (path === 'windows.getSnapshot' || path === 'windows.list') return await nativeBrowser.getSessionWindows()
  if (path === 'windows.get') return await nativeBrowser.getSessionWindow(args[0] as never)
  if (path === 'windows.update') return await nativeBrowser.setSessionWindow(firstArg(args) as never)
  if (path === 'windows.focus') {
    throw new Error('Corona windows.focus is not available in this host build')
  }
  throw new Error(`Corona windows method unavailable: ${path}`)
}

async function invokeProfilesPath(path: string, args: unknown[]): Promise<unknown> {
  const profiles = window.browserShell.profiles
  if (path === 'profiles.list') return await profiles.listProfiles()
  if (path === 'profiles.getCurrent') return await profiles.getCurrentProfile()
  if (path === 'profiles.openWindow') return await profiles.openProfileWindow(toStringValue(args[0]))
  if (path === 'profiles.switch') return await profiles.switchProfile(toStringValue(args[0]))
  throw new Error(`Corona profiles method unavailable: ${path}`)
}

async function invokeCommandsPath(path: string, args: unknown[]): Promise<unknown> {
  const extensions = window.browserShell.extensions
  if (path === 'commands.list') return await extensions.getCommands(args[0] as never)
  if (path === 'commands.execute') return await extensions.executeCommand(firstArg(args) as never)
  throw new Error(`Corona commands method unavailable: ${path}`)
}

async function invokeWorkspacePath(path: string, args: unknown[]): Promise<unknown> {
  const recentWorkspaces = window.browserShell.recentWorkspaces
  if (path === 'workspace.getSnapshot' || path === 'workspace.listRecent') {
    return await recentWorkspaces.list()
  }
  if (path === 'workspace.recordRecent') return await recentWorkspaces.record(firstArg(args) as never)
  if (path === 'workspace.removeRecent') return await recentWorkspaces.remove(firstArg(args) as never)
  if (path === 'workspace.clearRecent') return await recentWorkspaces.clear()
  throw new Error(`Corona workspace method unavailable: ${path}`)
}

async function invokeAgentPath(path: string, args: unknown[], scope?: RadiusCoreSurfaceScope): Promise<unknown> {
  const browserShell = window.browserShell
  const scopedArgs = scopeChatRequestArgs(path, args, scope)
  if (path === 'agent.resumeTurn') {
    return await browserShell.chatTurnResume(
      scopedArgs[0] as Parameters<typeof browserShell.chatTurnResume>[0],
    )
  }
  if (path === 'agent.activeTurnForConversation') {
    return await browserShell.chatTurnActiveForConversation(
      scopedArgs[0] as Parameters<typeof browserShell.chatTurnActiveForConversation>[0],
    )
  }
  if (path === 'agent.hydrateConversation') {
    return await browserShell.chatTurnHydrate(
      scopedArgs[0] as Parameters<typeof browserShell.chatTurnHydrate>[0],
    )
  }
  if (path === 'agent.resumeAdvice') {
    return await browserShell.chatTurnResumeAdvice(
      scopedArgs[0] as Parameters<typeof browserShell.chatTurnResumeAdvice>[0],
    )
  }
  if (path === 'agent.dismissResumeWarning') {
    return await browserShell.chatResumeWarningDismiss(
      scopedArgs[0] as Parameters<typeof browserShell.chatResumeWarningDismiss>[0],
    )
  }
  if (path === 'agent.connectAuth') {
    return await browserShell.connectAgentHarness(
      scopedArgs[0] as Parameters<typeof browserShell.connectAgentHarness>[0],
    )
  }
  if (path === 'agent.getSubagents') {
    return await browserShell.chatSubagentsGet(scopedArgs[0] as Parameters<typeof browserShell.chatSubagentsGet>[0])
  }
  if (path === 'agent.inspector') {
    const request = scopedArgs[0] as Parameters<typeof browserShell.chatInspector>[0]
    const snapshot = await browserShell.chatInspector(request)
    // The sidebar badges read this chat through this window's own client.
    if (request.action !== 'changes' && request.action !== 'get' && request.action !== 'open-worktree') refreshChatInspector(readHostChatInspector, request.conversationId)
    return snapshot
  }
  if (path === 'agent.sendSubagentMessage') {
    return await browserShell.chatSubagentMessageSend(scopedArgs[0] as Parameters<typeof browserShell.chatSubagentMessageSend>[0])
  }
  if (path === 'agent.getBackgroundTasks') {
    return await browserShell.chatBackgroundTasksGet(
      scopedArgs[0] as Parameters<typeof browserShell.chatBackgroundTasksGet>[0],
    )
  }
  if (path === 'agent.stopBackgroundTask') {
    return await browserShell.chatBackgroundTaskStop(
      scopedArgs[0] as Parameters<typeof browserShell.chatBackgroundTaskStop>[0],
    )
  }
  if (path === 'agent.replyToPermission') {
    return await browserShell.chatPermissionReply(
      scopedArgs[0] as Parameters<typeof browserShell.chatPermissionReply>[0],
    )
  }
  if (path === 'agent.resolveQuestion') {
    return await browserShell.chatQuestionResolve(
      scopedArgs[0] as Parameters<typeof browserShell.chatQuestionResolve>[0],
    )
  }
  if (path === 'agent.replyToPlan') {
    return await browserShell.chatPlanReply(
      scopedArgs[0] as Parameters<typeof browserShell.chatPlanReply>[0],
    )
  }
  if (path === 'agent.focusBrowserPreviewTarget') {
    // Only the tab this chat's own preview shows, never an arbitrary tab id.
    const request = toRecord(scopedArgs[0])
    const webContentsId = toNumberValue(request.webContentsId)
    const conversationId = toStringValue(request.conversationId)
    if (webContentsId === null || !agentBrowserPreviewStore.showsTarget(conversationId, webContentsId)) return false
    return await rendererAgentTabsBridgeService.focusTabByWebContentsId(webContentsId)
  }
  if (path === 'agent.resumeBrowserPreview') {
    const request = toRecord(scopedArgs[0])
    const conversationId = toStringValue(request.conversationId)
    const entry = agentBrowserPreviewStore.get(conversationId)
    const targets = request.targets
    if (scope?.surfaceName !== 'chat' || !Number.isSafeInteger(scope.webContentsId)
      || !entry || entry.ended || entry.frame.requestId !== request.requestId || entry.frame.turnId !== request.turnId
      || !Array.isArray(targets) || targets.length === 0 || targets.length > 6
      || targets.some(id => !Number.isSafeInteger(id) || !agentBrowserPreviewStore.showsTarget(conversationId, id))) return null
    return await browserShell.browserHarnessPreview?.queryVisibility?.({
      epoch: request.epoch as number, conversationId,
      requestId: entry.frame.requestId, turnId: entry.frame.turnId,
      targets, chatWebContentsId: scope.webContentsId as number,
    }) ?? null
  }
  if (path === 'agent.cloudVmAction') {
    const cloudVms = browserShell.cloudVms
    if (!cloudVms) return null
    const req = toRecord(scopedArgs[0])
    const op = toStringValue(req.op)
    const conversationId = toStringValue(req.conversationId)
    switch (op) {
      case 'list': return await cloudVms.list()
      case 'listMachines': return await cloudVms.listMachines()
      case 'create': return await cloudVms.create({ name: toStringValue(req.name) || undefined, identityTier: req.identityTier as 'agent_only' | 'subset' | 'full' | undefined })
      case 'wake': return await cloudVms.wake(toStringValue(req.vmId) ?? '')
      case 'stop': return await cloudVms.stop(toStringValue(req.vmId) ?? '')
      case 'delete': return await cloudVms.delete(toStringValue(req.vmId) ?? '')
      case 'getHealth': return await cloudVms.getHealth(toStringValue(req.vmId) ?? '')
      case 'getConversationMachine': return conversationId ? await cloudVms.getConversationMachine(conversationId) : null
      case 'setInitialMachine':
        return conversationId
          ? await cloudVms.setInitialMachine({
              conversationId,
              kind: (toStringValue(req.kind) || 'local') as 'local' | 'other-mac' | 'cloud-mac',
              name: toStringValue(req.name) || undefined,
              target: toStringValue(req.target) || undefined,
              vmId: toStringValue(req.vmId) || undefined,
            })
          : null
      case 'getTurnCredentials': return await cloudVms.getTurnCredentials(toStringValue(req.vmId) ?? '')
      case 'openWebRtcOffer': return await cloudVms.openWebRtcOffer({ vmId: toStringValue(req.vmId) ?? '', sdp: toStringValue(req.sdp) ?? '' })
      case 'sendWebRtcIce': return await cloudVms.sendWebRtcIce({ sessionId: toStringValue(req.sessionId) ?? '', candidate: toRecord(req.candidate) })
      case 'closeWebRtcSession': return await cloudVms.closeWebRtcSession(toStringValue(req.sessionId) ?? '')
      case 'launchGuestRadius': return await cloudVms.launchGuestRadius(toStringValue(req.vmId) ?? '')
      case 'getSession': return conversationId ? await cloudVms.getSession(conversationId) : null
      case 'attachConversation':
        return conversationId
          ? await cloudVms.attachConversation({ conversationId, vmId: toStringValue(req.vmId) ?? '', vmName: toStringValue(req.vmName) ?? 'Cloud Mac' })
          : null
      case 'detachConversation': return conversationId ? await cloudVms.detachConversation(conversationId) : false
      case 'setKeyboardCapture': return await (cloudVms.setKeyboardCapture?.(req.active === true) ?? false)
      case 'getEnvironmentStatus': {
        const projectPath = toStringValue(req.projectPath)
        return projectPath ? await (cloudVms.getEnvironmentStatus?.(projectPath) ?? null) : null
      }
      case 'prepareEnvironmentReview': {
        const projectPath = toStringValue(req.projectPath)
        return projectPath ? await (cloudVms.prepareEnvironmentReview?.(projectPath) ?? null) : null
      }
      case 'saveEnvironmentReview': {
        return await (cloudVms.saveEnvironmentReview?.(req.request as never) ?? null)
      }
      case 'bindEnvironmentToVm': {
        return await (cloudVms.bindEnvironmentToVm?.(req.request as never) ?? null)
      }
      default: return null
    }
  }
  if (path === 'agent.resolveApplicationIcon') {
    // Historical tool rows can resolve icons without an active/bound turn.
    // Forward only app identity, never arbitrary tool arguments or file data.
    const request = firstArg(args)
    const applicationId = typeof request.applicationId === 'string' ? request.applicationId : undefined
    const applicationName = typeof request.applicationName === 'string' ? request.applicationName : undefined
    if (!applicationId && !applicationName) return null
    return await browserShell.resolveChatApplicationIcon({
      ...(applicationId ? { applicationId } : {}),
      ...(applicationName ? { applicationName } : {}),
    })
  }
  if (path === 'agent.start') {
    const request = args[0] as Parameters<typeof browserShell.chatTurnStart>[0]
    const submission = startChatSubmissionTrace(request.requestId)
    try {
      const result = await browserShell.chatTurnStart({ ...request, trace: submission.trace })
      submission.finish(result.ok)
      return result
    } catch (error) { submission.finish(false); throw error }
  }
  if (path === 'agent.send') return await browserShell.chatTurnContinue(args[0] as never)
  if (path === 'agent.steer') return await browserShell.chatTurnSteer(args[0] as never)
  if (path === 'agent.stop') {
    browserShell.chatTurnCancel(args[0] as never)
    return null
  }
  throw new Error(`Corona agent method unavailable: ${path}`)
}

export async function invokeRadiusCoreBrowserShellPath(
  path: string,
  args: unknown[],
  scope?: RadiusCoreSurfaceScope,
): Promise<unknown> {
  const browserShell = window.browserShell
  if (path === 'dialogPlayground.show' || path === 'dialogPlayground.cancel') {
    if (scope?.surfaceName !== 'dialog-playground' || !Number.isSafeInteger(scope.browserTabId)) {
      throw new Error('Dialog previews are only available in the playground')
    }
    const ownerBrowserTabId = scope.browserTabId as number
    return path === 'dialogPlayground.show'
      ? browserShell.dialogPlayground.show({ ...parseDialogPlaygroundRequest(args[0]), ownerBrowserTabId })
      : browserShell.dialogPlayground.cancel({ ownerBrowserTabId })
  }
  if (runtimeMethodPaths.has(path)) {
    if (path === 'runtime.getSentryDiagnosticState') return browserShell.sentryDiagnostics.getState()
    const context = getRuntimeContext(scope)
    if (path === 'runtime.getContext') return context
    const surfaceState = getRuntimeSurfaceState(scope)
    if (path === 'runtime.getSurfaceState') return surfaceState
    return {
      context,
      surfaceState,
      capabilities: getCoronaSurfaceCapabilitySnapshot(scope?.surfaceName ?? null),
      transport: {
        kind: 'contentview',
        privateChannels: true,
      },
    }
  }
  if (capabilityMethodPaths.has(path)) {
    const snapshot = getCoronaSurfaceCapabilitySnapshot(scope?.surfaceName ?? null)
    const capability = capabilityFromArg(args[0])
    if (path === 'capabilities.get') return snapshot
    if (path === 'capabilities.list') return snapshot.actions
    if (path === 'capabilities.has') {
      return isCoronaCapabilityAllowedForSurface(scope?.surfaceName ?? null, capability)
    }
    if (path === 'capabilities.require') {
      if (isCoronaCapabilityAllowedForSurface(scope?.surfaceName ?? null, capability)) return true
      throw new Error(`Missing Corona capability: ${capability}`)
    }
  }
  if (permissionMethodPaths.has(path)) {
    const permission = capabilityFromArg(args[0])
    if (path === 'permissions.revoke') {
      return {
        permission,
        state: 'denied',
        reason: 'First-party Corona permissions are manifest-controlled in v1.',
      }
    }
    return permissionResult(scope, permission)
  }
  if (viewMethodPaths.has(path)) {
    if (path === 'views.openSettings') return await browserShell.openSettings(firstArg(args))
  }
  if (clipboardMethodPaths.has(path)) {
    const rawRequest = args[0]
    const text = typeof rawRequest === 'string' ? rawRequest : firstArg(args).text
    if (typeof text !== 'string') throw new Error('Corona clipboard.writeText requires text')
    return await browserShell.writeClipboardText(text)
  }
  if (tabsReadMethodPaths.has(path) || tabsMutateMethodPaths.has(path)) return await invokeTabsPath(path, args)
  if (credentialsMethodPaths.has(path)) return await invokeCredentialsPath(path, args)
  if (windowsReadMethodPaths.has(path) || windowsMutateMethodPaths.has(path)) return await invokeWindowsPath(path, args)
  if (profilesReadMethodPaths.has(path) || profilesMutateMethodPaths.has(path)) return await invokeProfilesPath(path, args)
  if (commandsMethodPaths.has(path)) return await invokeCommandsPath(path, args)
  if (workspaceMethodPaths.has(path)) return await invokeWorkspacePath(path, args)
  if (path === 'fs.write') {
    return await browserShell.writeTextFile(args[0] as Parameters<typeof browserShell.writeTextFile>[0])
  }
  if (fsMethodPaths.has(path)) {
    if (path === 'fs.read') return await browserShell.readTextFile(firstArg(args))
    if (path === 'fs.list') return await browserShell.listWorkspaceFiles(firstArg(args))
    throw new Error(`Corona fs method unavailable: ${path}`)
  }
  if (agentMethodPaths.has(path)) return await invokeAgentPath(path, args, scope)
  if (path === 'projectGit.reportHeightTrace') {
    browserShell.projectGit.reportHeightTrace?.(toRecord(args[0]))
    return null
  }
  if (debugLogMethodPaths.has(path)) {
    return await browserShell.debugLog(toRecord(args[0]) as Parameters<typeof browserShell.debugLog>[0])
  }
  if (projectGitMethodPaths.has(path)) {
    const method = path.slice('projectGit.'.length) as keyof typeof browserShell.projectGit
    const handler = browserShell.projectGit[method]
    if (typeof handler !== 'function') throw new Error(`projectGit method unavailable: ${method}`)
    return await (handler as (...methodArgs: unknown[]) => unknown)(...args)
  }
  if (projectSettingsMethodPaths.has(path)) {
    const method = path.slice('projectSettings.'.length) as keyof typeof browserShell.projectSettings
    const handler = browserShell.projectSettings[method]
    if (typeof handler !== 'function') throw new Error(`projectSettings method unavailable: ${method}`)
    return await (handler as (...methodArgs: unknown[]) => unknown)(...args)
  }
  if (worktreeSetupMethodPaths.has(path)) {
    if (path === 'worktrees.getSetup') return await browserShell.worktrees.getSetup(firstArg(args))
    if (path === 'worktrees.runSetup') return await browserShell.worktrees.runSetup(firstArg(args))
  }
  if (terminalMethodPaths.has(path)) {
    const method = path.slice('terminal.'.length) as keyof typeof browserShell.terminal
    const handler = browserShell.terminal[method]
    if (typeof handler !== 'function') throw new Error(`terminal method unavailable: ${method}`)
    const request = firstArg(args)
    const ownerId = typeof request.ownerId === 'string' && scope?.surfaceId && scope.webContentsId
      ? `${scope.surfaceId}:${request.ownerId}` : null
    const forwarded = ownerId ? [{ ...request, ownerId }, ...args.slice(1)] : args
    const key = ownerId ? `terminal-surface:${ownerId}` : null
    if (key && scope?.webContentsId && (method === 'stop' || method === 'stopSession')) {
      unregisterTabDocumentCleanup(scope.webContentsId, key)
    }
    let released = false
    let terminalId = ''
    const release = () => {
      released = true
      if (terminalId && ownerId) void browserShell.terminal.stop({ terminalId, ownerId }).catch(error => {
        console.warn('[terminal] failed to release internal-page owner', error)
      })
    }
    if (method === 'start' && ownerId && key && scope?.webContentsId) {
      // Register before awaiting IPC: a document can disappear while start is
      // in flight, even though its forwarding host remains alive.
      registerTabDocumentCleanup(scope.webContentsId, key, release)
    }
    let result: unknown
    try {
      result = await (handler as (...methodArgs: unknown[]) => unknown)(...forwarded)
    } catch (error) {
      if (method === 'start' && key && scope?.webContentsId) unregisterTabDocumentCleanup(scope.webContentsId, key)
      throw error
    }
    if (method === 'start' && ownerId && key && scope?.webContentsId) {
      const response = toRecord(result)
      terminalId = toStringValue(toRecord(response.snapshot).id)
      if (response.success === true && terminalId) {
        if (released) release()
      } else unregisterTabDocumentCleanup(scope.webContentsId, key)
    }
    return result
  }
  if (settingsMethodPaths.has(path)) {
    if (path === 'settings.getChatModelFavorites') {
      const preferences = await browserShell.getSettingsPreferences()
      return { chatModelFavorites: parseModelFavorites(preferences.chatModelFavorites) }
    }
    if (path === 'settings.updateChatModelFavorite') {
      const { key, favorite } = toRecord(args[0])
      if (typeof key !== 'string' || !key || key.length > 4096 || typeof favorite !== 'boolean') throw new Error('Invalid model favorite')
      const preferences = await browserShell.updateSettingsPreferences({ chatModelFavorites: { [key]: favorite } })
      return { chatModelFavorites: parseModelFavorites(preferences.chatModelFavorites) }
    }
    if (path === 'settings.getKeybindings') return await browserShell.getKeybindingsSnapshot()
    if (path === 'settings.getPreferences') return await browserShell.getSettingsPreferences()
    if (path === 'settings.updatePreferences') {
      if (scope?.surfaceName === 'chat') {
        // Chat's beta-header repair button may disable this one feature.
        // Never forward arbitrary settings patches from a chat surface.
        const patch = toRecord(args[0])
        if (args.length !== 1 || Object.keys(patch).length !== 1
          || patch.claudeCodeDisableExperimentalBetas !== true) {
          throw new Error('Chat may only disable Claude Code experimental beta headers.')
        }
        await browserShell.updateSettingsPreferences({ claudeCodeDisableExperimentalBetas: true })
        return { claudeCodeDisableExperimentalBetas: true }
      }
      return await browserShell.updateSettingsPreferences(firstArg(args))
    }
  }
  if (skillsMethodPaths.has(path)) {
    const method = path.slice('skills.'.length) as keyof typeof browserShell.skills
    const handler = browserShell.skills?.[method]
    if (typeof handler !== 'function') throw new Error(`skills method unavailable: ${method}`)
    return await (handler as (...methodArgs: unknown[]) => unknown)(...args)
  }
  if (chatMethodPaths.has(path)) {
    const scopedArgs = scopeChatRequestArgs(path, args, scope)
    if (path === 'chat.visualizationLoad') return await browserShell.visualizations.load(scopedArgs[0] as Parameters<typeof browserShell.visualizations.load>[0])
    if (path === 'chat.visualizationSaveState') return await browserShell.visualizations.saveState(scopedArgs[0] as Parameters<typeof browserShell.visualizations.saveState>[0])
    if (path === 'chat.visualizationPrepareFrame') return await browserShell.visualizations.prepareFrame(scopedArgs[0] as Parameters<typeof browserShell.visualizations.prepareFrame>[0])
    if (path === 'chat.visualizationReleaseFrame') return await browserShell.visualizations.releaseFrame(scopedArgs[0] as Parameters<typeof browserShell.visualizations.releaseFrame>[0])
    if (path === 'chat.resumeTurn') {
      return await browserShell.chatTurnResume(
        scopedArgs[0] as Parameters<typeof browserShell.chatTurnResume>[0],
      )
    }
    if (path === 'chat.activeTurnForConversation') {
      return await browserShell.chatTurnActiveForConversation(
        scopedArgs[0] as Parameters<typeof browserShell.chatTurnActiveForConversation>[0],
      )
    }
    if (path === 'chat.hydrateConversation') {
      return await browserShell.chatTurnHydrate(
        scopedArgs[0] as Parameters<typeof browserShell.chatTurnHydrate>[0],
      )
    }
    if (path === 'chat.resumeAdvice') {
      return await browserShell.chatTurnResumeAdvice(
        scopedArgs[0] as Parameters<typeof browserShell.chatTurnResumeAdvice>[0],
      )
    }
    if (path === 'chat.dismissResumeWarning') {
      return await browserShell.chatResumeWarningDismiss(
        scopedArgs[0] as Parameters<typeof browserShell.chatResumeWarningDismiss>[0],
      )
    }
    if (path === 'chat.stopBackgroundTask') {
      return await browserShell.chatBackgroundTaskStop(
        scopedArgs[0] as Parameters<typeof browserShell.chatBackgroundTaskStop>[0],
      )
    }
  }
  throw new Error(`Corona API path is not allowed: ${path}`)
}

export function subscribeRadiusCoreBrowserShellPath(
  path: string,
  args: unknown[],
  emit: (payload: unknown) => void,
  scope?: RadiusCoreSurfaceScope,
  /**
   * The surface's scope now, for subscriptions that outlive the conversation
   * the surface showed when it subscribed. Host-derived, like `scope`.
   */
  currentScope?: () => RadiusCoreSurfaceScope | undefined,
): (() => void) | null {
  if (runtimeSubscriptionPaths.has(path)) {
    if (path === 'runtime.onSentryDiagnosticStateChanged') {
      return window.browserShell.sentryDiagnostics.onChanged(emit)
    }
    emit(getRuntimeSurfaceState(scope))
    return () => {}
  }
  if (permissionSubscriptionPaths.has(path)) {
    emit({ permissions: getCoronaSurfaceCapabilitySnapshot(scope?.surfaceName ?? null).actions })
    return () => {}
  }
  if (tabsSubscriptionPaths.has(path)) {
    return window.browserShell.nativeBrowser.onTabsChanged((payload) => emit(payload))
  }
  if (windowsSubscriptionPaths.has(path)) {
    return window.browserShell.nativeBrowser.onTabsChanged(async () => {
      emit(await window.browserShell.nativeBrowser.getSessionWindows())
    })
  }
  if (profilesSubscriptionPaths.has(path)) {
    return window.browserShell.profiles.onProfilesUpdated(() => {
      void window.browserShell.profiles.listProfiles().then((profiles) => emit(profiles))
    })
  }
  if (commandsSubscriptionPaths.has(path)) {
    return window.browserShell.extensions.onCommandUpdated((payload) => emit(payload))
  }
  if (workspaceSubscriptionPaths.has(path)) {
    return window.browserShell.recentWorkspaces.onChanged((payload) => emit(payload))
  }
  if (agentSubscriptionPaths.has(path) || chatSubscriptionPaths.has(path)) {
    if (path === 'agent.inspectorOpen') {
      const conversationId = requireChatConversationId(path, scope)
      return subscribeChatInspectorOpen(conversationId, (target) => emit({ conversationId, target }))
    }
    if (path === 'agent.onChanged') return () => {}
    if (path === 'agent.backgroundTasksChanged') {
      const conversationId = requireChatConversationId(path, scope)
      return window.browserShell.onChatBackgroundTasksChanged((payload) => {
        if (payload.conversationId === conversationId) emit(payload)
      })
    }
    if (path === 'agent.browserPreview') {
      // Frames reach the host renderer (it owns turn control); forward this
      // chat's frames to its full-page chat surface. The page subscribes once
      // when it mounts, and a new chat has no conversation until its first
      // message, so the conversation is read per event, never at subscribe time.
      const preview = window.browserShell.browserHarnessPreview
      if (!preview) return () => {}
      installAgentBrowserPreviewBridge()
      const isThisChat = (event: { conversationId: string | null }) => {
        const conversationId = (currentScope ? currentScope() : scope)?.chatConversationId
        return Boolean(conversationId) && event.conversationId === conversationId
      }
      const kind = toStringValue(args[0])
      if (kind === 'end') return preview.onEnd((event) => { if (isThisChat(event)) emit(event) })
      if (kind === 'visibility') {
        return preview.onVisibility?.((event) => { if (isThisChat(event)) emit(event) }) ?? (() => {})
      }
      return preview.onFrame((frame) => { if (isThisChat(frame)) emit(frame) })
    }
    if (path === 'agent.cloudVm') {
      const cloudVms = window.browserShell.cloudVms
      if (!cloudVms) return () => {}
      const kind = toStringValue(args[0])
      if (kind === 'ice') {
        return cloudVms.onWebRtcIce((event) => emit(event))
      }
      const isThisChat = (event: { conversationId: string | null }) => {
        const conversationId = (currentScope ? currentScope() : scope)?.chatConversationId
        return Boolean(conversationId) && event.conversationId === conversationId
      }
      if (kind === 'machine') {
        return cloudVms.onMachineChanged((event) => { if (isThisChat(event)) emit(event) })
      }
      return cloudVms.onSessionChanged((event) => { if (isThisChat(event)) emit(event) })
    }
    // Conversation-scoped (no turn id): fires when main starts a turn the
    // renderer didn't request, e.g. a background-task follow-up.
    if (path === 'agent.turnStarted' || path === 'chat.turnStarted') {
      const conversationId = requireChatConversationId(path, scope)
      return window.browserShell.onChatConversationTurnStarted(conversationId, (payload) => emit(payload))
    }
    const turnId = toStringValue(args[0])
    if (!turnId) throw new Error(`${path} requires a turn id`)
    const conversationId = requireChatConversationId(path, scope)
    if (path === 'agent.turnEvents' || path === 'chat.turnEvents') {
      return subscribeChatTurnStream('events', turnId, conversationId, emit, scope?.surfaceId)
    }
    if (path === 'agent.turnEnd' || path === 'chat.turnEnd') {
      return subscribeChatTurnStream('end', turnId, conversationId, emit, scope?.surfaceId)
    }
  }
  if (projectGitSubscriptionPaths.has(path)) {
    return window.browserShell.projectGit.onChanged((payload) => emit(payload))
  }
  if (projectSettingsSubscriptionPaths.has(path)) {
    return window.browserShell.projectSettings.onChanged((payload) => emit(payload))
  }
  if (terminalSubscriptionPaths.has(path)) {
    const terminalId = toStringValue(args[0])
    if (!terminalId) throw new Error(`${path} requires a terminal id`)
    if (path === 'terminal.onData') {
      return window.browserShell.terminal.onData(terminalId, (payload) => emit(payload))
    }
    if (path === 'terminal.onState') {
      return window.browserShell.terminal.onState(terminalId, (payload) => emit(payload))
    }
  }
  if (settingsSubscriptionPaths.has(path)) {
    if (path === 'settings.onChatModelFavoritesUpdated') return window.browserShell.onSettingsPreferencesUpdated(preferences => emit({ chatModelFavorites: parseModelFavorites(preferences.chatModelFavorites) }))
    if (path === 'settings.onKeybindingsUpdated') return window.browserShell.onKeybindingsUpdated(emit)
    return window.browserShell.onSettingsPreferencesUpdated((preferences) => emit(preferences))
  }
  if (skillsSubscriptionPaths.has(path)) {
    return window.browserShell.skills.onChanged(() => emit({}))
  }
  throw new Error(`Corona API subscription is not allowed: ${path}`)
}
