import { prepareChatCreationDocument } from './chat-creation-presentation'
import { updateSplitPaneShortcutScope } from '@main/lib/keybindings/split-pane-shortcut-scope'
import { readChatCreationSeed } from '@shared/chat/chat-creation-seed'
import { SpaceLookProjection, spaceLookUsesDarkAppearance } from './space-look-projection'
import { syncPdfSplitView } from '../pdf/pdf-split-view'
import type { SpaceLook } from '@shared/profiles/space-look'
import { recordStartupReadiness } from '@main/lib/observability/startup-readiness'
import type { CreateSpaceInput } from '@shared/profiles/spaces'
import { profileSpaceHost, activeProfileSpaceWindow, stableProfileWindowEnabled } from '../profiles/window-manager/profile-space-presentation'
import { chatTextColor } from '@shared/appearance/chat-text'
import { SPACE_THEME_UPDATED_EVENT } from '@shared/profiles/channels'
import { chatBubbleColor } from '@shared/appearance/chat-bubble'
import {
  BrowserWindow,
  nativeTheme,
  ipcMain,
  webContents as electronWebContents,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron'

import { getNativeBrowserShellBridge } from './native-browser-shell-bridge'
import { captureTearOutContentSnapshot } from '../tabs/tab-tearout-snapshot'
import { onRampartPreviewPolicyChanged, rampartPreviewPolicy } from '../rampart/preview-policy-state'
import { NativeAgentControlFocusController } from './agent-control-focus'
import { NativeShellReadiness, type NativeShellAttachRefusal } from './native-shell-readiness'
import { NativeSpaceCommandRouter } from './native-space-command-router'
import { NativeUpdateCommandRouter } from './native-update-command-router'
import { NativeTabActivationRouter } from './native-tab-activation-router'
import { restoreNativeComposerFocus } from './native-composer-focus'
import { getNativeSidebarUpdatePresentation, type NativeSidebarUpdatePresentation } from '@shared/updates/native-update-presentation'
import type { BrowserShellUpdateActionResult, BrowserShellUpdateState } from '@shared/updates/contracts'
import { NativeBrowserShellPaneResizeController } from './native-browser-shell-pane-resize'
import {
  emitBrowserHarnessPaneResized,
  hasBrowserHarnessPaneResizeListeners,
} from '../browser-harness/session/pane-resize-events'
import {
  NATIVE_BROWSER_SHELL_COMMAND_RESULT_CHANNEL,
  NATIVE_BROWSER_SHELL_HIDE_CHANNEL,
  NATIVE_BROWSER_SHELL_INTENT_EVENT,
  NATIVE_BROWSER_SHELL_SHOW_CHANNEL,
  NATIVE_BROWSER_SHELL_UPDATE_CHANNEL,
  NATIVE_BROWSER_SHELL_VIEWPORT_DIAGNOSTICS_CHANNEL,
  NATIVE_BROWSER_SHELL_VIEWPORTS_READY_EVENT,
  type NativeBrowserShellCommandResult,
  type NativeBrowserShellIntent,
  type NativeBrowserShellGeometry,
  type NativeBrowserShellRect,
  type NativeBrowserShellState,
  type NativeBrowserShellViewportDiagnostics,
  type NativeBrowserShellViewportsReady,
} from '@shared/native-shell/contracts'
import {
  sanitizeNativeBrowserShellCommandResult,
  sanitizeNativeBrowserShellState,
} from '@shared/native-shell/sanitize'
import {
  NativeBrowserShellMainRendererGeometryController,
  NativeBrowserShellViewportGeometryController,
  type NativeBrowserShellMainRendererTarget,
  type NativeBrowserShellViewportHostTarget,
} from '@shared/native-shell/viewport-geometry-controller'
import type {
  NativeTearOutTargetPresentationEvent,
  TearOutTargetBarLayoutRequest,
} from '@shared/tabs/tab-tearout'
import { resolveNativeBrowserShellViewportRect, resolveNativeBrowserShellPreviewVisibility } from './native-browser-shell-viewport-geometry'
import { resolvePageWindowDragRect } from '../window/page-window-drag-policy'
import {
  NativeBrowserShellViewportFocusController,
  type NativeViewportFocusTarget,
} from './native-browser-shell-viewport-focus'

type NativeShellBrowserWindow = BrowserWindow
  & Partial<NativeBrowserShellMainRendererTarget>
  & Partial<NativeBrowserShellViewportHostTarget>
  & Partial<NativeViewportFocusTarget>
  & {
  getMainWebContentsViewBounds?: () => NativeBrowserShellRect | null
  attachDetachedBrowserSurface?: (webContentsHandleId: number) => boolean
}
type ContentViewWebContentsRegistry = typeof electronWebContents & {
  _getContentViewHandleDevToolsTopologyForTest?: (id: number) => unknown
}

type NativeBrowserShellOwner = {
  sender: WebContents
  sourceWindow: NativeShellBrowserWindow
  onDestroyed: () => void
  onNavigation?: (event: Electron.Event, url: string, isInPlace: boolean, isMainFrame: boolean) => void
  state: NativeBrowserShellState
  mainRendererGeometry: NativeBrowserShellMainRendererGeometryController
  viewportGeometry: NativeBrowserShellViewportGeometryController
  viewportFocus: NativeBrowserShellViewportFocusController
  agentControlFocus: NativeAgentControlFocusController
  geometryRetryTimer: ReturnType<typeof setTimeout> | null
  geometryRetryAttempts: number
  publishedThemeColor?: string
  latestGeometry: NativeBrowserShellGeometry | null
  pendingViewportDocument?: Promise<void>
  lastForwardedViewportGeometrySequence?: number
  requestedRevision?: number
  spaceCommands?: NativeSpaceCommandRouter | null
  panePreviewPolicyCleanup?: () => void
}

const owners = new Map<string, NativeBrowserShellOwner>()

/** Main session selection does not wait for a host document or React cell.
 * Its input handoff is completed by the owning AppKit viewport publication. */
export function requestNativeBrowserShellSelectionFocus(window: BrowserWindow,
  tabId: number | null, authorize: () => boolean, complete: () => void, removedHandleId?: number): void {
  const owner = [...owners.values()].find(candidate => candidate.sourceWindow === window)
  if (!owner || owner.sender.isDestroyed() || window.isDestroyed()) throw Error('Native viewport focus owner is unavailable')
  owner.viewportFocus.requestFocus(tabId, authorize, complete, removedHandleId)
}

/** Trusted in-process adapter. A document may enrich presentation, never own it. */
export interface MainNativeShellAdapter {
  present(state: NativeBrowserShellState): boolean
  detach(shellId?: string): boolean
  acknowledge(result: NativeBrowserShellCommandResult): boolean
}
export interface MainNativeShellPort {
  show(sender: WebContents, state: NativeBrowserShellState, intent: (value: NativeBrowserShellIntent) => void): boolean
  update(sender: WebContents, state: NativeBrowserShellState): boolean
  hide(sender: WebContents, shellId: string): boolean
  acknowledge(result: NativeBrowserShellCommandResult): boolean
  showContextMenu(sender: WebContents, shellId: string,
    request: import('./native-browser-shell-bridge').NativeBrowserShellContextMenuRequest):
      import('@shared/tabs/tab-context-menu').TabContextMenuShowResponse | null
}
let mainShellPort: MainNativeShellPort | null = null
export function getMainNativeShellPort(): MainNativeShellPort {
  if (!mainShellPort) throw Error('Native browser shell handlers must be registered before windows are created')
  return mainShellPort
}
const presentationListeners = new Map<number, Set<() => void>>()
const viewportPresentedListeners = new Map<number, Set<(tabId: number) => void>>()

/** Reuse the geometry controller's frame receipt; a second native wait would
 * cancel its transition/focus fence for the same tab. */
export function subscribeNativeBrowserShellViewportPresented(sender: WebContents, listener: (tabId: number) => void): () => void {
  const listeners = viewportPresentedListeners.get(sender.id) ?? new Set<(tabId: number) => void>()
  viewportPresentedListeners.set(sender.id, listeners)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) viewportPresentedListeners.delete(sender.id)
  }
}

export function subscribeNativeBrowserShellPresentation(sender: WebContents, listener: () => void): () => void {
  const listeners = presentationListeners.get(sender.id) ?? new Set<() => void>()
  presentationListeners.set(sender.id, listeners)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) presentationListeners.delete(sender.id)
  }
}

function notifyPresentation(owner: NativeBrowserShellOwner): void {
  updateSplitPaneShortcutScope(owner.sender.id, owners.has(owner.state.shellId) ? owner.state : null)
  syncPdfSplitView(owner.state.shellId, owners.has(owner.state.shellId) ? owner.state.splitLayout.slots : null)
  // A small window-scoped push keeps previews live without reloading Profiles
  // or broadcasting a different Space's theme to other browser windows.
  if (owner.publishedThemeColor !== owner.state.accentColor && !owner.sender.isDestroyed()) {
    owner.publishedThemeColor = owner.state.accentColor
    owner.sender.send(SPACE_THEME_UPDATED_EVENT, owner.state.accentColor)
  }
  if (!owner.sourceWindow.isDestroyed()) {
    owner.agentControlFocus.update(owner.state)
  }
  for (const listener of presentationListeners.get(owner.sender.id) ?? []) {
    try { listener() } catch (error) { console.warn('[native-shell] presentation listener failed', error) }
  }
}
const shellReadiness = new NativeShellReadiness()
const GEOMETRY_RETRY_DELAY_MILLISECONDS = 25
const GEOMETRY_RETRY_LIMIT = 80
const NATIVE_SHELL_TRACE = typeof process !== 'undefined' && process.env?.RADIUS_NATIVE_SHELL_TRACE === '1'
function traceNativeShell(event: string, detail: Record<string, unknown>): void {
  if (!NATIVE_SHELL_TRACE) return
  console.log(`[native-shell-trace] ${event} ${JSON.stringify(detail)}`)
}
function traceStateSummary(state: NativeBrowserShellState): Record<string, unknown> {
  const leavesOf = (node: NativeBrowserShellState['splitLayout']['slots'][number]['root']): number[] =>
    node.kind === 'leaf' ? [node.tabId] : node.children.flatMap(leavesOf)
  return {
    revision: state.revision,
    nativeLayoutRevision: state.nativeLayoutRevision,
    activeTabId: state.activeTabId,
    singlePane: { enabled: state.singlePaneLayout.enabled, target: state.singlePaneLayout.targetWebContentsId, layoutRevision: state.singlePaneLayout.layoutRevision },
    tabs: state.tabs.length,
    splitLayout: {
      activeSlotId: state.splitLayout.activeSlotId,
      focusedCellId: state.splitLayout.focusedCellId,
      slots: state.splitLayout.slots.slice(0, 12).map((slot) => ({ id: slot.id, leaves: leavesOf(slot.root) })),
    },
  }
}

function ownerForWindowId(windowId: number): NativeBrowserShellOwner | null {
  for (const owner of owners.values()) {
    if (owner.sourceWindow.id === windowId) return owner
  }
  return null
}

export function getNativeBrowserShellTheme(windowId: number) {
  const owner = ownerForWindowId(windowId)
  return owner ? { accentColor: owner.state.accentColor, dark: owner.state.dark } : null
}

function ownerForSender(sender: WebContents): NativeBrowserShellOwner | null {
  for (const owner of owners.values()) {
    if (owner.sender === sender) return owner
  }
  return null
}

/** Resolve the target's owning window, which can differ from the chat's window. */
export function getNativeBrowserShellCursorPresentation(targetWebContentsId: number) {
  for (const owner of owners.values()) {
    if (owner.sourceWindow.isDestroyed() || owner.sender.isDestroyed()) continue
    if (!owner.sourceWindow.getBrowserTabs().some(tab => tab.webContents?.id === targetWebContentsId)) continue
    return {
      window: profileSpaceHost(owner.sourceWindow),
      sender: owner.sender,
      accentColor: chatBubbleColor(owner.state.accentColor, owner.state.dark, owner.state.privateWindow),
      textColor: owner.state.chatTextColor ?? chatTextColor(owner.state.dark, owner.state.privateWindow),
      viewport: activeProfileSpaceWindow(owner.sourceWindow) === owner.sourceWindow
        && profileSpaceHost(owner.sourceWindow).isVisible() && !profileSpaceHost(owner.sourceWindow).isMinimized()
        ? resolveNativeBrowserShellViewportRect(owner.state, owner.latestGeometry, targetWebContentsId, { includeUnfocused: true })
        : null,
    }
  }
  return null
}

/** A resumed chat must itself be authoritatively presented before answering. */
export function getNativeBrowserShellPreviewResumeSnapshot(sender: WebContents, chatId: number, targetIds: number[]) {
  const chat = getNativeBrowserShellCursorPresentation(chatId)
  if (!chat?.viewport || chat.sender !== sender) return null
  const revisions: string[] = []
  const targets = targetIds.map(targetWebContentsId => {
    const owner = [...owners.values()].find(candidate => !candidate.sourceWindow.isDestroyed()
      && !candidate.sender.isDestroyed()
      && candidate.sourceWindow.getBrowserTabs().some(tab => tab.webContents?.id === targetWebContentsId))
    if (!owner) return { targetWebContentsId, targetVisible: null }
    const geometry = owner.latestGeometry
    const known = resolveNativeBrowserShellPreviewVisibility(owner.state, geometry, targetWebContentsId)
    if (known === null || !geometry) return { targetWebContentsId, targetVisible: null }
    revisions.push(`${owner.sender.id}:${owner.state.revision}:${geometry.nativeLayoutRevision}:${geometry.sequence}`)
    const presented = activeProfileSpaceWindow(owner.sourceWindow) === owner.sourceWindow
      && profileSpaceHost(owner.sourceWindow).isVisible() && !profileSpaceHost(owner.sourceWindow).isMinimized()
    return { targetWebContentsId, targetVisible: presented && known }
  })
  const chatOwner = ownerForSender(sender)
  if (!chatOwner?.latestGeometry) return null
  revisions.unshift(`${sender.id}:${chatOwner.state.revision}:${chatOwner.latestGeometry.sequence}`)
  return { revision: revisions.join('/'), targets }
}

/**
 * Undefined means this renderer has no native shell and may use DOM geometry.
 * Null means AppKit owns geometry but has no visible matching viewport, so a
 * stale renderer rectangle must not be used as a fallback.
 */
export function getNativeBrowserShellViewportRect(
  sender: WebContents,
  targetWebContentsId: number | null | undefined,
): NativeBrowserShellRect | null | undefined {
  const owner = ownerForSender(sender)
  if (!owner) return undefined
  if (
    typeof targetWebContentsId !== 'number'
    || !Number.isSafeInteger(targetWebContentsId)
    || targetWebContentsId <= 0
  ) return null
  return resolveNativeBrowserShellViewportRect(
    owner.state,
    owner.latestGeometry,
    targetWebContentsId,
  )
}

/** Page dialogs remain visible in unfocused split panes, but must not take keyboard focus. */
export function getNativeBrowserShellDialogPresentation(sender: WebContents, targetWebContentsId: number) {
  const owner = ownerForSender(sender)
  if (!owner) return undefined
  if (activeProfileSpaceWindow(owner.sourceWindow) !== owner.sourceWindow) {
    return { pageViewportBounds: undefined, visible: false, keyboardActive: false }
  }
  const pageViewportBounds = resolveNativeBrowserShellViewportRect(
    owner.state, owner.latestGeometry, targetWebContentsId, { includeUnfocused: true },
  ) ?? undefined
  return { pageViewportBounds, visible: Boolean(pageViewportBounds),
    keyboardActive: Boolean(pageViewportBounds) && owner.state.activeTabId === targetWebContentsId }
}

function screenRect(
  rect: NativeBrowserShellRect,
  contentBounds: Electron.Rectangle,
): NativeBrowserShellRect {
  return {
    x: contentBounds.x + rect.x,
    y: contentBounds.y + rect.y,
    width: rect.width,
    height: rect.height,
  }
}

export function getNativeBrowserShellPageWindowDragRect(sender: WebContents, targetId: number): NativeBrowserShellRect | null {
  const owner = ownerForSender(sender)
  if (!owner || owner.sourceWindow.isDestroyed()
    || activeProfileSpaceWindow(owner.sourceWindow) !== owner.sourceWindow
    || profileSpaceHost(owner.sourceWindow).isFullScreen()
    || profileSpaceHost(owner.sourceWindow).isSimpleFullScreen()) return null
  const tab = owner.sourceWindow.getBrowserTabs().find(tab =>
    (tab as typeof tab & { webContentsHandleId?: number }).webContentsHandleId === targetId,
  )
  if (!tab?.active || !tab.webContents || tab.webContents.isDestroyed()) return null
  const rect = resolvePageWindowDragRect(owner.state, owner.latestGeometry, targetId, tab.webContents.getZoomFactor())
  return rect ? screenRect(rect, profileSpaceHost(owner.sourceWindow).getContentBounds()) : null
}

/**
 * Returns undefined when the window has no AppKit shell, null when AppKit is
 * attached but not currently a tear-out target, and screen-space geometry
 * otherwise. This distinction prevents the native path from falling back to
 * stale hidden DOM measurements.
 */
export function getNativeBrowserShellTearOutTargetLayout(
  windowId: number,
): TearOutTargetBarLayoutRequest | null | undefined {
  const owner = ownerForWindowId(windowId)
  if (!owner) return undefined
  const layout = owner.latestGeometry?.tearOutTargetLayout ?? null
  if (!layout) return null
  const contentBounds = profileSpaceHost(owner.sourceWindow).getContentBounds()
  return {
    orientation: 'vertical',
    tabBarRect: screenRect(layout.tabBarRect, contentBounds),
    slots: layout.slots.map((slot) => ({
      tabId: slot.tabId,
      tabIds: [...slot.tabIds],
      rect: screenRect(slot.rect, contentBounds),
    })),
  }
}

export function updateNativeBrowserShellTearOutTarget(
  windowId: number,
  event: NativeTearOutTargetPresentationEvent,
): boolean {
  const owner = ownerForWindowId(windowId)
  if (!owner) return false
  return getNativeBrowserShellBridge().updateTearOutTarget(owner.state.shellId, event)
}

export function nativeBrowserShellTearOutSource(
  windowId: number, operationId: string, tabId: number,
  action: 'capture' | 'claim' | 'release' | 'position',
  returnFromRect?: NativeBrowserShellRect,
) {
  const owner = ownerForWindowId(windowId)
  if (!owner || owner.sourceWindow.isDestroyed()) return null
  return getNativeBrowserShellBridge().tearOutSource(owner.state.shellId, operationId, tabId, action, returnFromRect)
}

function windowContentBounds(window: BrowserWindow): NativeBrowserShellRect {
  const bounds = profileSpaceHost(window).getContentBounds()
  return { x: 0, y: 0, width: bounds.width, height: bounds.height }
}

function createMainRendererGeometryController(
  window: NativeShellBrowserWindow,
): NativeBrowserShellMainRendererGeometryController | null {
  if (typeof window.setMainWebContentsViewBoundsOverride !== 'function') return null
  const primaryWebContents = window.webContents
  return new NativeBrowserShellMainRendererGeometryController({
    setMainWebContentsViewBoundsOverride: (rect) => {
      // WebContents emits destroyed before BrowserWindow always reports it.
      // Its primary view is already gone; clearing that view must be a no-op
      // so teardown can still release viewport subscriptions and shell owners.
      if (window.isDestroyed() || primaryWebContents.isDestroyed()) return rect === null
      return window.setMainWebContentsViewBoundsOverride?.(rect) === true
    },
  })
}

function createViewportGeometryController(
  window: NativeShellBrowserWindow,
  viewportFocus: NativeBrowserShellViewportFocusController,
  onViewportsReady: (receipt: NativeBrowserShellViewportsReady) => void,
  onViewportPresented: (sequence: number, webContentsHandleId: number) => void,
): NativeBrowserShellViewportGeometryController | null {
  if (typeof window.setBrowserTabViewports !== 'function') return null
  const waitForPresentation = window.waitForBrowserTabViewportPresentation?.bind(window)
  const paneResize = new NativeBrowserShellPaneResizeController({
    getBrowserTabs: () => window.getBrowserTabs?.() ?? [],
  }, {
    hasListeners: hasBrowserHarnessPaneResizeListeners,
    emit: emitBrowserHarnessPaneResized,
  })
  return new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: (viewports) => {
      const applied = viewportFocus.setViewports(viewports)
      if (applied) paneResize.publish(viewports)
      return applied
    },
    focusBrowserTabViewport: (webContentsId) => (
      window.focusBrowserTabViewport?.(webContentsId) === true
    ),
    // Native validates the holder, owning window, visible viewport, contents
    // lifetime and presentation revision. Re-enumerating every browser tab here
    // is redundant and confuses a holder ID with a WebContents ID.
    waitForBrowserTabViewportPresentation: waitForPresentation,
  }, onViewportsReady, onViewportPresented)
}

function readRect(value: unknown): NativeBrowserShellRect | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const rect = value as Partial<NativeBrowserShellRect>
  if (
    typeof rect.x !== 'number'
    || typeof rect.y !== 'number'
    || typeof rect.width !== 'number'
    || typeof rect.height !== 'number'
  ) return null
  return {
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
  }
}

function readViewportDiagnostics(
  owner: NativeBrowserShellOwner,
  webContentsId: number,
): NativeBrowserShellViewportDiagnostics | null {
  const geometryOwnsTarget =
    owner.state.singlePaneLayout.targetWebContentsId === webContentsId
    || owner.latestGeometry?.managedViewportTargetWebContentsIds.includes(webContentsId) === true
    || owner.latestGeometry?.splitViewports.some(
      (viewport) => viewport.targetWebContentsId === webContentsId,
    ) === true
  if (!geometryOwnsTarget) return null
  const registry = electronWebContents as ContentViewWebContentsRegistry
  const raw = registry._getContentViewHandleDevToolsTopologyForTest?.(webContentsId)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const topology = raw as Record<string, unknown>
  return {
    geometry: owner.latestGeometry,
    pinnedFavicons: getNativeBrowserShellBridge().getPinnedFaviconDiagnosticsForTest(owner.state.shellId),
    mainRendererBounds: readRect(owner.sourceWindow.getMainWebContentsViewBounds?.()),
    viewportOwner: topology.viewportOwner === 'browser-window'
      || topology.viewportOwner === 'renderer-element'
      || topology.viewportOwner === 'none'
      ? topology.viewportOwner
      : null,
    hostViewportRectOverrideActive: topology.hostViewportRectOverrideActive === true,
    hostViewportRectOverride: readRect(topology.hostViewportRectOverride),
    hostViewportVisibilityOverrideActive:
      topology.hostViewportVisibilityOverrideActive === true,
    hostViewportVisibilityOverride:
      typeof topology.hostViewportVisibilityOverride === 'boolean'
        ? topology.hostViewportVisibilityOverride
        : null,
    rendererViewportRect: readRect(topology.rendererViewportRect),
    viewportVisible: typeof topology.viewportVisible === 'boolean'
      ? topology.viewportVisible
      : null,
    viewportRect: readRect(topology.viewportRect),
    guestNativeBoundsInWindow: readRect(topology.guestNativeBoundsInWindow),
  }
}

function clearGeometryRetry(owner: NativeBrowserShellOwner): void {
  if (owner.geometryRetryTimer === null) return
  clearTimeout(owner.geometryRetryTimer)
  owner.geometryRetryTimer = null
}

// Publish the sidebar immediately. Keep the outgoing single pane in place
// until the incoming chat paints, provided that pane still belongs to the window.
function applyViewportGeometry(owner: NativeBrowserShellOwner, geometry?: NativeBrowserShellGeometry) {
  const state = owner.state
  const target = geometry ?? owner.latestGeometry
  const pane = state.singlePaneLayout
  const tab = pane.enabled && !state.browserContentHidden && !state.contentFullscreen && !target?.spaceCreationActive
    ? state.tabs.find(candidate => candidate.tabId === pane.targetWebContentsId) : undefined
  const contents = tab && electronWebContents.fromId(tab.tabId)
  const pending = contents && prepareChatCreationDocument(contents, readChatCreationSeed(tab.url))
  if (pending && owner.viewportGeometry.retainedVisibleWebContentsIds.every(id => state.tabs.some(tab => tab.tabId === id))) {
    if (owner.pendingViewportDocument !== pending) {
      owner.pendingViewportDocument = pending
      void Promise.allSettled([pending]).then(() => {
        if (owner.pendingViewportDocument !== pending || owners.get(state.shellId) !== owner ||
          owner.sender.isDestroyed() || owner.sourceWindow.isDestroyed()) return
        owner.pendingViewportDocument = undefined
        reconcileGeometry(owner)
      })
    }
    return 'applied'
  }
  owner.pendingViewportDocument = undefined
  if (target && target.sequence > (owner.lastForwardedViewportGeometrySequence ?? -1)) {
    owner.lastForwardedViewportGeometrySequence = target.sequence
    return owner.viewportGeometry.receive(target, state)
  }
  return owner.viewportGeometry.reconcile(state)
}

function scheduleGeometryRetry(owner: NativeBrowserShellOwner): void {
  if (
    owner.geometryRetryTimer !== null
    || owner.geometryRetryAttempts >= GEOMETRY_RETRY_LIMIT
  ) return
  owner.geometryRetryAttempts += 1
  owner.geometryRetryTimer = setTimeout(() => {
    owner.geometryRetryTimer = null
    if (owners.get(owner.state.shellId) !== owner) return
    const mainRendererResult = applyMainRendererGeometry(owner)
    const viewportResult = applyViewportGeometry(owner)
    notifyPresentation(owner)
    if (mainRendererResult === 'pending' || viewportResult === 'pending') {
      scheduleGeometryRetry(owner)
    } else owner.geometryRetryAttempts = 0
  }, GEOMETRY_RETRY_DELAY_MILLISECONDS)
}

function applyMainRendererGeometry(
  owner: NativeBrowserShellOwner,
): ReturnType<NativeBrowserShellMainRendererGeometryController['reapplyLatest']> {

  return owner.mainRendererGeometry.reapplyLatest(owner.state)
}

function reconcileGeometry(owner: NativeBrowserShellOwner): void {
  const mainRendererResult = applyMainRendererGeometry(owner)
  const viewportResult = applyViewportGeometry(owner)
  notifyPresentation(owner)
  if (mainRendererResult === 'pending' || viewportResult === 'pending') {
    scheduleGeometryRetry(owner)
  } else {
    clearGeometryRetry(owner)
    owner.geometryRetryAttempts = 0
  }
}

export function getNativeBrowserShellIdForWebContents(
  sender: WebContents,
): string | null {
  for (const [shellId, owner] of owners) {
    if (owner.sender === sender) return shellId
  }
  return null
}

/** Whether this page has ever mounted its browser shell. A reload releases the
 * shell until the next document attaches, so this is history, not the current
 * attachment. True where there is no native shell to attach, so an unsupported
 * platform never reads as a page that has not mounted its shell. */
export function hasNativeBrowserShellMounted(sender: WebContents): boolean {
  return !getNativeBrowserShellBridge().isAvailable() || shellReadiness.hasEverAttached(sender)
}

export function waitForNativeBrowserShell(sender: WebContents): Promise<void> {
  return getNativeBrowserShellBridge().isAvailable() ? shellReadiness.wait(sender) : Promise.resolve()
}

/** Startup needs both chrome and its restored content viewports. Shell attach
 * can precede the renderer's first native-tab projection. Wait on geometry
 * events, not first paint (which an inactive Space cannot produce). */
export async function waitForNativeBrowserSpace(sender: WebContents): Promise<void> {
  if (!getNativeBrowserShellBridge().isAvailable()) {
    if (stableProfileWindowEnabled) throw new Error('Same-window Spaces require the native browser shell.')
    return
  }
  await shellReadiness.wait(sender)
  const window = ownerForSender(sender)?.sourceWindow
  if (sender.isDestroyed() || !window || window.isDestroyed()) {
    throw new Error('Space was closed before its content viewports were ready.')
  }
  // Retained sessions defer all content at construction. Release that native
  // gate only after the authenticated shell attaches, otherwise its selected
  // tab cannot acquire the viewport this readiness barrier is waiting for.
  // This does not present/focus the Space; unselected tabs stay native-lazy.
  if (!window.activateBrowserTabSession()) {
    throw new Error('The Space could not prepare its saved tabs.')
  }
  await new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer)
      unsubscribe()
      sender.removeListener('destroyed', destroyed)
      if (error) reject(error); else resolve()
    }
    const destroyed = () => finish(new Error('Space was closed before its content viewports were ready.'))
    const check = () => {
      if (sender.isDestroyed()) { destroyed(); return }
      const owner = ownerForSender(sender)
      if (!owner || owner.sourceWindow.isDestroyed() || !shellReadiness.isAttached(sender)) return
      if (owner.viewportGeometry.hasReadyViewports
        || (owner.state.tabs.length === 0 && owner.sourceWindow.getBrowserTabs().length === 0)) finish()
    }
    const timer = setTimeout(() => finish(new Error('The Space content viewports did not finish opening. Try again.')), 30_000)
    const unsubscribe = subscribeNativeBrowserShellPresentation(sender, check)
    sender.once('destroyed', destroyed)
    check()
  })
}

export function transitionNativeBrowserShellSpace(source: WebContents, target: WebContents, direction: -1 | 1): boolean {
  const sourceId = getNativeBrowserShellIdForWebContents(source)
  const targetId = getNativeBrowserShellIdForWebContents(target)
  return Boolean(sourceId && targetId && getNativeBrowserShellBridge().transitionSpace(sourceId, targetId, direction))
}

export function presentNativeBrowserShellSpace(source: WebContents, target: WebContents, direction: -1 | 1): boolean {
  const sourceId = getNativeBrowserShellIdForWebContents(source)
  const targetId = getNativeBrowserShellIdForWebContents(target)
  if (!sourceId || !targetId || !getNativeBrowserShellBridge().presentSpace(sourceId, targetId, direction)) return false
  // Electron has selected the target before chrome hands off. Warm switches
  // need no layout update, but a receipt attempted while hidden is no longer
  // valid. Renew it here rather than waiting for navigation/reload to repaint.
  const owner = ownerForSender(target)
  if (owner) {
    const result = owner.pendingViewportDocument || (owner.latestGeometry &&
      owner.latestGeometry.sequence > (owner.lastForwardedViewportGeometrySequence ?? -1))
      ? applyViewportGeometry(owner) : owner.viewportGeometry.resumePresentation(owner.state)
    if (result === 'pending') scheduleGeometryRetry(owner)
  }
  return true
}

export function rehostNativeBrowserShell(sender: WebContents): boolean {
  const owner = ownerForSender(sender)
  // Cold runtimes resolve their host when they eventually attach.
  if (!owner) return true
  if (sender.isDestroyed() || owner.sourceWindow.isDestroyed()) return false
  const host = profileSpaceHost(owner.sourceWindow)
  const bridge = getNativeBrowserShellBridge()
  if (!bridge.rehost(owner.state.shellId, host.getNativeWindowHandle())) return false
  if (!bridge.setSpacePresented(owner.state.shellId, activeProfileSpaceWindow(owner.sourceWindow) === owner.sourceWindow)) return false
  reconcileGeometry(owner)
  return true
}

export function openNativeBrowserShellTabSearch(
  sender: WebContents,
  allowCollapsedSidebarReveal: boolean,
): boolean {
  const shellId = getNativeBrowserShellIdForWebContents(sender)
  if (!shellId) return false
  return getNativeBrowserShellBridge().openTabSearch(
    shellId,
    allowCollapsedSidebarReveal,
  )
}

export function requestNativeBrowserShellSidebarToggle(sender: WebContents): boolean {
  const shellId = getNativeBrowserShellIdForWebContents(sender)
  if (!shellId) return false
  return getNativeBrowserShellBridge().requestSidebarToggle(shellId)
}

export function requestNativeBrowserShellSplitMenu(sender: WebContents): boolean {
  const shellId = getNativeBrowserShellIdForWebContents(sender)
  if (!shellId) return false
  return getNativeBrowserShellBridge().requestSplitMenu(shellId)
}

export function registerNativeBrowserShellHandlers(options: {
  windowAdapterForSender?: (sender: WebContents) => MainNativeShellAdapter | null
  spacesForSender?: (sender: WebContents) => NativeBrowserShellState['spaces']
  spaceSwipeHaptics?: () => boolean
  sidebarOnRight?: () => boolean
  stackSplitTabFavicons?: () => boolean
  pageReadinessChanged?: (window: BrowserWindow, ready: boolean) => void
  spaceCreationForSender?: (sender: WebContents) => NativeBrowserShellState['spaceCreation']
  spaceLookForSender?: (sender: WebContents) => SpaceLook | null
  spaceAccentForSender?: (sender: WebContents) => string | null
  openSpaceMenu?: (source: BrowserWindow, spaceId: string, anchor: { x: number; y: number; width: number; height: number }) => void
  reorderSpaces?: (source: BrowserWindow, spaceIds: string[]) => Promise<void>
  warmSpace?: (source: BrowserWindow, spaceId: string) => Promise<void>
  selectSpace?: (source: BrowserWindow, spaceId: string) => Promise<void>
  updates?: {
    getState: () => BrowserShellUpdateState
    subscribe: (listener: (state: BrowserShellUpdateState) => void) => () => void
    run: (action: NativeSidebarUpdatePresentation['action']) => Promise<BrowserShellUpdateActionResult>
  }
  createSpace?: (source: BrowserWindow, input: CreateSpaceInput, draftId: string, signal: AbortSignal) => Promise<void>
} = {}): () => void {
  const bridge = getNativeBrowserShellBridge()
  options.updates?.subscribe((state) => {
    const presentation = getNativeSidebarUpdatePresentation(state)
    for (const [shellId, owner] of owners) {
      if (!owner.sender.isDestroyed() && !owner.sourceWindow.isDestroyed()) {
        bridge.updateAppUpdate(shellId, presentation)
      }
    }
  })
  const lookProjections = new WeakMap<WebContents, Map<string, SpaceLookProjection>>()
  const siteColors = new WeakMap<WebContents, string | null>()
  let publishSpaces = () => {}
  const watchSiteColor = (page: WebContents | null): string | null => {
    if (!page || page.isDestroyed()) return null
    if (!siteColors.has(page)) {
      siteColors.set(page, null)
      const setColor = (color: unknown) => {
        const next = typeof color === 'string' && /^#[\da-f]{6}$/i.test(color) ? color : null
        if (siteColors.get(page) !== next) { siteColors.set(page, next); publishSpaces() }
      }
      let navigationGeneration = 0
      page.on('did-change-theme-color', (_event, color) => { navigationGeneration++; setColor(color) })
      page.on('did-start-navigation', (_event, _url, inPlace, isMainFrame) => {
        if (isMainFrame && !inPlace) { navigationGeneration++; setColor(null) }
      })
      const readThemeColor = () => {
        const generation = navigationGeneration
        // Resolve CSS color syntax and media-specific meta tags in the page's
        // own color engine, then only admit the resulting RGB bytes.
        void page.executeJavaScript(`(() => {
          const meta = [...document.querySelectorAll('meta[name="theme-color"]')]
            .find(item => !item.media || matchMedia(item.media).matches);
          if (!meta || !CSS.supports('color', meta.content)) return null;
          const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
          const context = canvas.getContext('2d'); if (!context) return null;
          context.fillStyle = meta.content; context.fillRect(0, 0, 1, 1);
          const bytes = context.getImageData(0, 0, 1, 1).data;
          return bytes[3] ? '#' + [...bytes].slice(0, 3).map(value => value.toString(16).padStart(2, '0')).join('') : null;
        })()`).then(color => { if (generation === navigationGeneration) setColor(color) }).catch(() => {})
      }
      page.on('did-finish-load', readThemeColor)
      readThemeColor()
    }
    return siteColors.get(page) ?? null
  }
  const projectSpaces = (state: NativeBrowserShellState, sender: WebContents) => {
    state.spaceSwipeHaptics = options.spaceSwipeHaptics?.() ?? true
    state.sidebarOnRight = options.sidebarOnRight?.() ?? false
    state.stackSplitTabFavicons = options.stackSplitTabFavicons?.() ?? false
    if (options.spacesForSender) state.spaces = options.spacesForSender(sender)
    if (options.spaceCreationForSender) state.spaceCreation = options.spaceCreationForSender(sender)
    const accent = options.spaceAccentForSender?.(sender)
    if (accent) state.accentColor = accent
    const look = options.spaceLookForSender?.(sender)
    // Always resolve inheritance from the app, including removal of an override
    // on a retained shell whose previous snapshot was already forced dark/light.
    if (options.spaceLookForSender) state.dark = spaceLookUsesDarkAppearance(look, nativeTheme.shouldUseDarkColors, state.privateWindow === true)
    delete state.spaceLook
    if (look) {
      let projections = lookProjections.get(sender)
      if (!projections) { projections = new Map(); lookProjections.set(sender, projections) }
      const id = state.spaces?.find(space => space.active)?.id ?? sender.id.toString()
      let projection = projections.get(id)
      if (!projection) { projection = new SpaceLookProjection(); projections.set(id, projection) }
      const pageId = state.singlePaneLayout.targetWebContentsId
        ?? state.activeTabId
      const page = look.takeSiteColor && pageId ? electronWebContents.fromId(pageId) : null
      state.spaceLook = projection.resolve(look, state.tabs.map(tab => tab.tabId), watchSiteColor(page ?? null))
      state.accentColor = state.spaceLook.colors[0].hex
    }
    return state
  }

  const releaseOwner = (shellId: string, hide: boolean): boolean => {
    const owner = owners.get(shellId)
    if (owner) {
      recordStartupReadiness('native-shell:detached', { windowId: owner.sourceWindow.id, webContentsId: owner.sender.id })
      shellReadiness.markDetached(owner.sender)
      options.pageReadinessChanged?.(owner.sourceWindow, false)
      clearGeometryRetry(owner)
      owner.viewportFocus.release()
      owner.agentControlFocus.release()
      owner.mainRendererGeometry.release()
      owner.viewportGeometry.release()
      owner.sender.removeListener('destroyed', owner.onDestroyed)
      if (owner.onNavigation && typeof owner.sender.removeListener === 'function') {
        owner.sender.removeListener('did-start-navigation', owner.onNavigation)
      }
      owners.delete(shellId)
      owner.spaceCommands?.dispose()
      owner.panePreviewPolicyCleanup?.()
      notifyPresentation(owner)
    }
    return hide ? bridge.hide(shellId) : owner !== undefined
  }

  const attachNativeBrowserShell = (event: Pick<IpcMainInvokeEvent, 'sender'>, rawState: NativeBrowserShellState,
    mainIntent?: (intent: NativeBrowserShellIntent) => void): boolean => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      const diagnostic = (phase: string) => recordStartupReadiness(phase, {
        windowId: sourceWindow?.id, webContentsId: event.sender.id,
      })
      // Startup diagnostics stop after launch; readiness keeps the reason so a
      // later attach that never completes can still say why.
      const refuse = (reason: NativeShellAttachRefusal): false => {
        diagnostic(`native-shell:${reason}`)
        shellReadiness.markRefused(event.sender, reason)
        return false
      }
      diagnostic('native-shell:attach-request')
      shellReadiness.markRequested(event.sender)
      if (!sourceWindow || sourceWindow.isDestroyed() || !bridge.isAvailable()) return refuse('source-unavailable')
      const state = projectSpaces(sanitizeNativeBrowserShellState(rawState), event.sender)
      if (!state.shellId) return refuse('missing-shell-id')
      const nativeSourceWindow = sourceWindow as NativeShellBrowserWindow
      if (typeof nativeSourceWindow.getBrowserTabs !== 'function'
        || typeof nativeSourceWindow.setBrowserTabHighlighted !== 'function'
        || typeof nativeSourceWindow.setBrowserTabViewports !== 'function') {
        console.error('[native-shell] Required native viewport focus APIs are unavailable.')
        return refuse('viewport-api-unavailable')
      }
      const viewportFocus = new NativeBrowserShellViewportFocusController(
        nativeSourceWindow as NativeViewportFocusTarget,
        (error) => console.error('[native-shell] Failed to activate focused split pane', error),
      )
      const mainRendererGeometry = createMainRendererGeometryController(nativeSourceWindow)
      const viewportGeometry = createViewportGeometryController(nativeSourceWindow, viewportFocus, (receipt) => {
        const currentOwner = owners.get(state.shellId)
        if (
          currentOwner?.viewportGeometry !== viewportGeometry
          || currentOwner.sender !== event.sender
          || event.sender.isDestroyed()
        ) return
        event.sender.send(NATIVE_BROWSER_SHELL_VIEWPORTS_READY_EVENT, receipt)
      }, (sequence, id) => {
        const currentOwner = owners.get(state.shellId)
        if (currentOwner?.viewportGeometry !== viewportGeometry || currentOwner.sender !== event.sender
          || event.sender.isDestroyed()) return
        bridge.acknowledgeViewportPresentation(state.shellId, sequence, id)
        for (const listener of viewportPresentedListeners.get(event.sender.id) ?? []) {
          try { listener(id) } catch (error) { console.warn('[native-shell] viewport receipt listener failed', error) }
        }
      })
      if (!mainRendererGeometry || !viewportGeometry) return refuse('geometry-unavailable')
      const sender = event.sender
      // A host document mints its own shellId. When the renderer reloads (HMR,
      // crash recovery) the old document never hides its shell, so without
      // this sweep the previous Swift controller and its root view stay in the
      // window underneath the new one and keep painting stale pane chrome.
      for (const [otherShellId, other] of owners) {
        if (otherShellId !== state.shellId && other.sender.id === sender.id) {
          traceNativeShell('release-previous-document-shell', { shellId: otherShellId, next: state.shellId })
          releaseOwner(otherShellId, true)
        }
      }
      const existingOwner = owners.get(state.shellId)
      if (existingOwner && existingOwner.sender.id !== sender.id) return refuse('shell-owned-by-another-page')
      if (existingOwner) releaseOwner(state.shellId, true)
      traceNativeShell('show', { replacedOwner: Boolean(existingOwner), state: traceStateSummary(state) })
      if (
        mainRendererGeometry.applyState(state, windowContentBounds(sourceWindow)) !== 'applied'
      ) return refuse('initial-geometry-pending')
      const onDestroyed = () => {
        if (owners.get(state.shellId)?.sender !== sender) return
        releaseOwner(state.shellId, true)
      }
      // The shell belongs to this document. A main-frame navigation (reload)
      // replaces it; release before the next document shows its own shell so
      // the two never overlap in the window.
      const onNavigation = (_event: Electron.Event, _url: string, isInPlace: boolean, isMainFrame: boolean) => {
        if (!isMainFrame || isInPlace) return
        if (owners.get(state.shellId)?.sender !== sender) return
        traceNativeShell('release-on-navigation', { shellId: state.shellId })
        releaseOwner(state.shellId, true)
      }
      const owner: NativeBrowserShellOwner = {
        sender,
        sourceWindow: nativeSourceWindow,
        onDestroyed,
        state,
        mainRendererGeometry,
        viewportGeometry,
        viewportFocus,
        agentControlFocus: new NativeAgentControlFocusController(
          () => nativeSourceWindow.isDestroyed() ? [] : nativeSourceWindow.getBrowserTabs(),
          tabId => bridge.focusAgentControls(state.shellId, tabId),
        ),
        geometryRetryTimer: null,
        geometryRetryAttempts: 0,
        latestGeometry: null,
      }
      owners.set(state.shellId, owner)
      sender.once('destroyed', onDestroyed)
      if (!mainIntent && typeof sender.on === 'function') {
        sender.on('did-start-navigation', onNavigation)
        owner.onNavigation = onNavigation
      }
      const selectSpace = options.selectSpace
      const createSpace = options.createSpace
      const reorderSpaces = options.reorderSpaces
      const spaceCommands = selectSpace ? new NativeSpaceCommandRouter({
        current: () => owners.get(state.shellId) === owner && !sender.isDestroyed() &&
          !sourceWindow.isDestroyed() && sourceWindow.webContents === sender ? owner.state : null,
        warm: id => options.warmSpace?.(sourceWindow, id),
        select: spaceId => selectSpace(sourceWindow, spaceId),
        reorder: reorderSpaces ? ids => reorderSpaces(sourceWindow, ids) : undefined,
        create: createSpace ? (input, draftId, signal) => createSpace(sourceWindow, input, draftId, signal) : undefined,
        acknowledge: result => { bridge.acknowledgeCommand(state.shellId, result) },
      }) : null
      owner.spaceCommands = spaceCommands
      const updateCommands = options.updates ? new NativeUpdateCommandRouter({
        current: () => owners.get(state.shellId) === owner && !sender.isDestroyed() &&
          !sourceWindow.isDestroyed() ? owner.state : null,
        run: options.updates.run,
        acknowledge: result => { bridge.acknowledgeCommand(state.shellId, result) },
      }) : null
      const tabActivation = new NativeTabActivationRouter({
        current: () => owners.get(state.shellId) === owner && !sender.isDestroyed()
          && !nativeSourceWindow.isDestroyed() ? owner.state : null,
        activate: (handleId) => {
          const tab = (nativeSourceWindow as NativeViewportFocusTarget).getBrowserTabs()
            .find((candidate) => candidate.webContentsHandleId === handleId)
          if (!tab) return false
          // BrowserWindow mutations use browser-tab identity, not holder IDs.
          const accepted = nativeSourceWindow.setBrowserTabHighlighted(tab.id, true)
          if (accepted?.id !== tab.id || accepted.focused !== true) return false
          nativeSourceWindow.focusBrowserTabViewport?.(handleId)
          const page = nativeSourceWindow.getBrowserTab(tab.id)?.webContents
          if (page) restoreNativeComposerFocus(page, () => !nativeSourceWindow.isDestroyed()
            && nativeSourceWindow.getBrowserTab(tab.id)?.focused === true)
          return true
        },
        acknowledge: (result) => { bridge.acknowledgeCommand(state.shellId, result) },
      })
      const shown = bridge.show(
        state.shellId,
        profileSpaceHost(sourceWindow).getNativeWindowHandle(),
        state,
        (intent) => {
          if (owners.get(state.shellId) === owner && !sender.isDestroyed()) {
            // A main-owned window already has a native selection command. The
            // legacy highlighted setter publishes intermediate selection state
            // without its final layout/revision receipt, which can settle drag
            // restoration before a pane drop is safe to commit.
            if (intent.action === 'activate-tab' && !mainIntent) {
              tabActivation.dispatch(intent)
              return
            }
            if (intent.action === 'open-space-context-menu') {
              if (!sourceWindow.isDestroyed() && owner.state.spaces?.some(space => space.id === intent.spaceId)) {
                options.openSpaceMenu?.(sourceWindow, intent.spaceId, intent.anchorRect)
              }
              return
            }
            if (intent.action === 'run-app-update') {
              void updateCommands?.dispatch(intent)
              return
            }
            if ((intent.action === 'warm-space' || intent.action === 'select-space' || intent.action === 'create-space' || intent.action === 'cancel-space-creation' || intent.action === 'reorder-spaces') && spaceCommands) {
              void spaceCommands.dispatch(intent)
              return
            }
            if (mainIntent) mainIntent(intent)
            else sender.send(NATIVE_BROWSER_SHELL_INTENT_EVENT, intent)
          }
        },
        (geometry) => {
          if (owners.get(state.shellId) === owner && !sender.isDestroyed()) {
            if (owner.latestGeometry && geometry.sequence <= owner.latestGeometry.sequence) return
            owner.latestGeometry = geometry
            owner.mainRendererGeometry.receive(geometry, owner.state)
            const mainRendererResult = applyMainRendererGeometry(owner)
            clearGeometryRetry(owner)
            owner.geometryRetryAttempts = 0
            const viewportResult = applyViewportGeometry(owner, geometry)
            traceNativeShell('geometry', { sequence: geometry.sequence, nativeLayoutRevision: geometry.nativeLayoutRevision, layoutRevision: geometry.layoutRevision, enabled: geometry.enabled, target: geometry.targetWebContentsId, managed: geometry.managedViewportTargetWebContentsIds, visible: geometry.visibleViewportTargetWebContentsIds, authoritative: geometry.viewportVisibilityAuthoritative, mainRendererResult, viewportResult, state: traceStateSummary(owner.state) })
            notifyPresentation(owner)
            if (mainRendererResult === 'pending' || viewportResult === 'pending') {
              scheduleGeometryRetry(owner)
            }
          }
        },
        (operationId, tabId) => {
          if (owners.get(state.shellId) !== owner || sender.isDestroyed() ||
              sourceWindow.isDestroyed() || !owner.state.tabs.some(tab => tab.tabId === tabId)) return
          const contents = sourceWindow.getBrowserTab(tabId)?.webContents
          if (!contents || contents.isDestroyed()) return
          void captureTearOutContentSnapshot(sourceWindow, { tabId, webContentsId: contents.id }, 420).then(image => {
            if (owners.get(state.shellId) === owner && !sender.isDestroyed() && !sourceWindow.isDestroyed()) {
              bridge.updatePanePreview?.(state.shellId, operationId, image ?? null)
            }
          })
        },
        nativeSourceWindow.getNativeWindowHandle(),
      )
      if (!shown) {
        releaseOwner(state.shellId, false)
        return refuse('bridge-show-failed')
      }
      owner.panePreviewPolicyCleanup = onRampartPreviewPolicyChanged(() => {
        bridge.setPaneColorCaptureAllowed?.(state.shellId, !rampartPreviewPolicy().enabled)
        if (rampartPreviewPolicy().enabled) bridge.updatePanePreview?.(state.shellId, '', null)
      })
      bridge.setPaneColorCaptureAllowed?.(state.shellId, !rampartPreviewPolicy().enabled)
      if (typeof nativeSourceWindow.waitForBrowserTabViewportPresentation === 'function') {
        bridge.enableViewportPresentation(state.shellId, true)
      }
      if (stableProfileWindowEnabled && !bridge.setSpacePresented(state.shellId,
        activeProfileSpaceWindow(sourceWindow) === sourceWindow)) {
        releaseOwner(state.shellId, true)
        return refuse('space-presentation-failed')
      }
      if (options.updates) {
        bridge.updateAppUpdate(state.shellId, getNativeSidebarUpdatePresentation(options.updates.getState()))
      }
      reconcileGeometry(owner)
      diagnostic('native-shell:attached')
      shellReadiness.markAttached(sender)
      options.pageReadinessChanged?.(sourceWindow, true)
      return true
  }
  ipcMain.handle(NATIVE_BROWSER_SHELL_SHOW_CHANNEL, (event, rawState: NativeBrowserShellState): boolean => {
    try {
      const adapter = options.windowAdapterForSender?.(event.sender)
      if (adapter) return adapter.present(sanitizeNativeBrowserShellState(rawState))
      return attachNativeBrowserShell(event, rawState)
    } catch (error) {
      shellReadiness.markRefused(event.sender, 'threw')
      throw error
    }
  })

  const updateNativeBrowserShell = (event: Pick<IpcMainInvokeEvent, 'sender'>, rawState: NativeBrowserShellState): boolean => {
      const state = projectSpaces(sanitizeNativeBrowserShellState(rawState), event.sender)
      if (!state.shellId) return false
      const owner = owners.get(state.shellId)
      if (
        !owner
        || owner.sender !== event.sender
        || state.revision < (owner.requestedRevision ?? owner.state.revision)
      ) {
        traceNativeShell('update-rejected', { reason: !owner ? 'no-owner' : owner.sender !== event.sender ? 'sender-mismatch' : 'stale-revision', ownerRevision: owner?.state.revision, state: traceStateSummary(state) })
        return false
      }
      owner.requestedRevision = state.revision
      const previousState = owner.state
      owner.state = state
      traceNativeShell('update', traceStateSummary(state))
      const bounds = windowContentBounds(owner.sourceWindow)
      if (owner.mainRendererGeometry.applyState(state, bounds) !== 'applied' || !bridge.update(state.shellId, state)) {
        owner.state = previousState
        owner.mainRendererGeometry.applyState(previousState, bounds)
        return false
      }
      reconcileGeometry(owner)
      return true
  }
  ipcMain.handle(NATIVE_BROWSER_SHELL_UPDATE_CHANNEL, (event, rawState: NativeBrowserShellState) => {
    const adapter = options.windowAdapterForSender?.(event.sender)
    return adapter ? adapter.present(sanitizeNativeBrowserShellState(rawState)) : updateNativeBrowserShell(event, rawState)
  })

  mainShellPort = {
    show: (sender, state, intent) => attachNativeBrowserShell({ sender }, state, intent),
    update: (sender, state) => updateNativeBrowserShell({ sender }, state),
    hide: (sender, shellId) => owners.get(shellId)?.sender === sender && releaseOwner(shellId, true),
    acknowledge: result => bridge.acknowledgeCommand(result.shellId, result),
    showContextMenu: (sender, shellId, request) => owners.get(shellId)?.sender === sender
      && !sender.isDestroyed() ? bridge.showContextMenu(shellId, request) : null,
  }

  ipcMain.handle(
    NATIVE_BROWSER_SHELL_COMMAND_RESULT_CHANNEL,
    (event, rawResult: NativeBrowserShellCommandResult): boolean => {
      const result = sanitizeNativeBrowserShellCommandResult(rawResult)
      if (!result) return false
      const adapter = options.windowAdapterForSender?.(event.sender)
      if (adapter) return adapter.acknowledge(result)
      const owner = owners.get(result.shellId)
      if (
        !owner ||
        owner.sender !== event.sender ||
        result.sourceRevision > owner.state.revision
      ) return false
      return bridge.acknowledgeCommand(result.shellId, result)
    },
  )

  ipcMain.handle(NATIVE_BROWSER_SHELL_HIDE_CHANNEL, (event, rawShellId: string): boolean => {
    const adapter = options.windowAdapterForSender?.(event.sender)
    if (adapter) return adapter.detach(String(rawShellId ?? '').slice(0, 256))
    const shellId = String(rawShellId ?? '').slice(0, 256)
    if (!shellId || owners.get(shellId)?.sender !== event.sender) return false
    return releaseOwner(shellId, true)
  })

  ipcMain.handle(
    NATIVE_BROWSER_SHELL_VIEWPORT_DIAGNOSTICS_CHANNEL,
    (event, rawWebContentsId: number): NativeBrowserShellViewportDiagnostics | null => {
      const shellId = getNativeBrowserShellIdForWebContents(event.sender)
      const owner = shellId ? owners.get(shellId) : null
      const webContentsId = Number(rawWebContentsId)
      if (!owner || !Number.isInteger(webContentsId) || webContentsId <= 0) return null
      return readViewportDiagnostics(owner, webContentsId)
    },
  )
  // Registry mutations update retained/hidden windows synchronously, before a
  // later renderer IPC can publish a stale singleton bootstrap projection.
  publishSpaces = () => {
    if (!options.spacesForSender) return
    for (const owner of owners.values()) {
      if (owner.sender.isDestroyed()) continue
      const next = projectSpaces({ ...owner.state }, owner.sender)
      if (JSON.stringify(next.spaces) === JSON.stringify(owner.state.spaces)
        && next.spaceSwipeHaptics === owner.state.spaceSwipeHaptics
        && next.sidebarOnRight === owner.state.sidebarOnRight
        && next.stackSplitTabFavicons === owner.state.stackSplitTabFavicons
        && JSON.stringify(next.spaceCreation) === JSON.stringify(owner.state.spaceCreation)
        && next.accentColor === owner.state.accentColor && next.dark === owner.state.dark
        && JSON.stringify(next.spaceLook) === JSON.stringify(owner.state.spaceLook)) continue
      const previous = owner.state
      owner.state = next
      if (!bridge.update(next.shellId, next)) owner.state = previous
      notifyPresentation(owner)
    }
  }
  return publishSpaces
}
