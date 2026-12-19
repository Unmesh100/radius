import type {
  BrowserWindow,
  BrowserWindowConstructorOptions,
  Rectangle,
  WebPreferences,
} from 'electron'

import type { TabLayoutPreference } from '../../shared/settings/contracts.ts'
import type {
  BrowserShellPersistedNavigationHistory,
  BrowserShellTabSessionSnapshot,
  BrowserShellTabSessionRestorePolicy,
} from '../../shared/tabs/tab-session.ts'
import { browserShellTabSessionSnapshotForNativeRestore } from '../../shared/tabs/tab-session.ts'
import {
  metadataWithRadiusCoreSurfaceInstanceForInternalPageUrl,
  resolveInternalPageAlias,
} from '../../shared/internal-pages/urls.ts'

/**
 * Per-layout macOS traffic-light positions. The lights live in the
 * native window chrome (positioned by AppKit, not the renderer), so
 * the offset has to round-trip through `BrowserWindow` rather than
 * CSS. Values are window-local top-left-origin pixels — same units
 * as `trafficLightPosition`.
 *
 * `top-of-window` matches Apple's natural placement for `hiddenInset`
 * title bars (close to Safari / Notes); the previous `y: 14` was a
 * hold-over that read visibly low against the tab strip. `sidebar`
 * pushes them down a few extra pixels so they sit level with the
 * profile pill / chevron row in the sidebar header instead of riding
 * above it.
 */
const TRAFFIC_LIGHT_POSITIONS: Record<TabLayoutPreference, { x: number; y: number }> = {
  'top-of-window': { x: 16, y: 13 },
  sidebar: { x: 16, y: 18 },
}

export type BrowserWindowChromeStyle = 'browser' | 'page-popup'

const PAGE_POPUP_WINDOW_MIN_SIZE = {
  width: 320,
  height: 240,
} as const

export const BROWSER_WINDOW_DEFAULT_SIZE = {
  width: 1280,
  height: 840,
  minWidth: 900,
  minHeight: 640,
} as const

type WithWindowButtonControls = BrowserWindow & {
  setWindowButtonPosition?: (position: { x: number; y: number } | null) => void
  setWindowButtonVisibility?: (visible: boolean) => void
}

const requestedTrafficLightVisibility = new WeakMap<BrowserWindow, boolean>()

type BrowserTabSessionWindowOptions = BrowserWindowConstructorOptions & {
  profilePersistentTabs?: boolean
  browserTabSessionWindow?: BrowserShellTabSessionSnapshot
  browserTabSessionOptions?: {
    allowPopups?: boolean
    allowChromeHistory?: boolean
    allowChromeSettings?: boolean
    allowChromeWebUI?: boolean
    preloadPath?: string
    webPreferences?: string
    maxTabs?: number
    partition?: string
    deferUntilWindowActivation?: boolean
  }
}

function resolveNavigationHistoryLoadUrls(
  navigationHistory: BrowserShellPersistedNavigationHistory | undefined,
): BrowserShellPersistedNavigationHistory | undefined {
  if (!navigationHistory) return undefined
  let changed = false
  const entries = navigationHistory.entries.map((entry) => {
    // Opaque state names the native URL. Rewriting only its JSON label would
    // break native integrity validation and invalidate session history.
    if (entry.pageState !== undefined) return entry
    const url = resolveInternalPageAlias(entry.url)
    if (url === entry.url) return entry
    changed = true
    return { ...entry, url }
  })
  return changed ? { ...navigationHistory, entries } : navigationHistory
}

function resolveBrowserTabSessionWindowUrls(
  snapshot: BrowserShellTabSessionSnapshot | null,
): BrowserShellTabSessionSnapshot | null {
  if (!snapshot?.tabs.length) return snapshot

  let changed = false
  const tabs = snapshot.tabs.map((tab) => {
    const url = resolveInternalPageAlias(tab.url)
    const navigationHistory = resolveNavigationHistoryLoadUrls(tab.navigationHistory)
    const metadata = metadataWithRadiusCoreSurfaceInstanceForInternalPageUrl(tab.metadata, url)
    if (url === tab.url && navigationHistory === tab.navigationHistory && metadata === tab.metadata) return tab
    changed = true
    const nextTab: BrowserShellTabSessionSnapshot['tabs'][number] = {
      ...tab,
      url,
      ...(navigationHistory ? { navigationHistory } : {}),
    }
    if (metadata !== undefined) {
      nextTab.metadata = metadata
    } else {
      delete nextTab.metadata
    }
    return nextTab
  })

  return changed ? { ...snapshot, tabs } : snapshot
}

export function getTrafficLightPositionForLayout(
  layout: TabLayoutPreference,
): { x: number; y: number } {
  return TRAFFIC_LIGHT_POSITIONS[layout] ?? TRAFFIC_LIGHT_POSITIONS['top-of-window']
}

/**
 * Push a fresh traffic-light position into a live `BrowserWindow`.
 * Used by the settings IPC handler so toggling Settings → Tabs →
 * Sidebar reflows the lights immediately, no relaunch required.
 */
export function applyTrafficLightPositionForLayout(
  window: BrowserWindow,
  layout: TabLayoutPreference,
): void {
  if (window.isDestroyed()) return
  const position = getTrafficLightPositionForLayout(layout)
  const candidate = window as WithWindowButtonControls
  if (typeof candidate.setWindowButtonPosition === 'function') {
    candidate.setWindowButtonPosition(position)
  }
}

export function applyTrafficLightPositionForPagePopup(window: BrowserWindow): void {
  if (window.isDestroyed()) return
  const candidate = window as WithWindowButtonControls
  if (typeof candidate.setWindowButtonPosition === 'function') {
    candidate.setWindowButtonPosition(null)
  }
}

function applyTrafficLightVisibility(
  window: BrowserWindow,
  visible: boolean,
): void {
  if (window.isDestroyed()) return
  const candidate = window as WithWindowButtonControls
  if (typeof candidate.setWindowButtonVisibility === 'function') {
    candidate.setWindowButtonVisibility(visible)
  }
}

export function setTrafficLightVisibility(
  window: BrowserWindow,
  visible: boolean,
): void {
  if (window.isDestroyed()) return
  requestedTrafficLightVisibility.set(window, visible)
  applyTrafficLightVisibility(window, window.isFullScreen() ? true : visible)
}

export function refreshTrafficLightVisibilityForFullscreenState(window: BrowserWindow): void {
  if (window.isDestroyed()) return
  const requestedVisibility = requestedTrafficLightVisibility.get(window) ?? true
  applyTrafficLightVisibility(window, window.isFullScreen() ? true : requestedVisibility)
}

export function keepTrafficLightsVisibleInFullscreen(
  window: BrowserWindow,
  onFullscreenChanged?: (fullscreen: boolean) => void,
): void {
  window.on('enter-full-screen', () => {
    refreshTrafficLightVisibilityForFullscreenState(window)
    onFullscreenChanged?.(true)
  })
  window.on('leave-full-screen', () => {
    refreshTrafficLightVisibilityForFullscreenState(window)
    onFullscreenChanged?.(false)
  })
}

/** Never silently send an ignored defer flag to an older native runtime. */
export function assertBrowserTabSessionRestoreSupport(
  policy: BrowserShellTabSessionRestorePolicy,
  browserWindowPrototype: object,
): void {
  if (policy === 'inactive-space'
    && typeof (browserWindowPrototype as { activateBrowserTabSession?: unknown }).activateBrowserTabSession !== 'function') {
    throw new Error('Inactive Space restore requires native deferUntilWindowActivation and activateBrowserTabSession support')
  }
}

export function resolveLowGraphicsMode(
  envValue: string | undefined = process.env.RADIUS_LOW_GRAPHICS,
  nativeLowGraphicsMode = false,
): boolean {
  const normalized = envValue?.trim().toLowerCase()
  if (normalized === '1' || normalized === 'true') return true
  if (normalized === '0' || normalized === 'false') return false
  return nativeLowGraphicsMode
}

export function buildBrowserWindowOptions(
  bounds: Rectangle | undefined,
  hostPreloadPath: string,
  contentPreloadPath: string,
  show = true,
  layout: TabLayoutPreference = 'top-of-window',
  additionalArguments: string[] = [],
  browserTabSessionWindow: BrowserShellTabSessionSnapshot | null = null,
  contentPartition?: string,
  chromeStyle: BrowserWindowChromeStyle = 'browser',
  hostPartition?: string,
  restoreContentPolicy: BrowserShellTabSessionRestorePolicy = 'foreground',
  nativeLowGraphicsMode = false,
): BrowserTabSessionWindowOptions {
  const resolvedBrowserTabSessionWindow = resolveBrowserTabSessionWindowUrls(browserTabSessionWindow)
  const disableWindowEffectsForResizeDebug =
    process.env.RADIUS_DISABLE_WINDOW_EFFECTS_FOR_RESIZE_DEBUG === '1'
  // Transparent windows only look right with macOS vibrancy behind them; on
  // Windows and Linux a transparent window shows the desktop through the chrome.
  const lowGraphicsMode = process.platform !== 'darwin' || resolveLowGraphicsMode(
    process.env.RADIUS_LOW_GRAPHICS,
    nativeLowGraphicsMode,
  )
  const isPagePopup = chromeStyle === 'page-popup'
  const options: BrowserTabSessionWindowOptions = {
    ...(bounds
      ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
      : {
          width: BROWSER_WINDOW_DEFAULT_SIZE.width,
          height: BROWSER_WINDOW_DEFAULT_SIZE.height,
    }),
    show,
    paintWhenInitiallyHidden: true,
    minWidth: isPagePopup ? PAGE_POPUP_WINDOW_MIN_SIZE.width : BROWSER_WINDOW_DEFAULT_SIZE.minWidth,
    minHeight: isPagePopup ? PAGE_POPUP_WINDOW_MIN_SIZE.height : BROWSER_WINDOW_DEFAULT_SIZE.minHeight,
    resizable: true,
    maximizable: true,
    fullscreenable: true,
    ...(disableWindowEffectsForResizeDebug
      ? { frame: true }
      : isPagePopup
        ? { frame: true }
        : {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: getTrafficLightPositionForLayout(layout),
        }),
    // Known limitation: the `transparent + vibrancy` combination below is
    // what gives the window its translucent macOS chrome / Liquid-Glass
    // aesthetic, but it also causes Chromium to PAUSE renderer paint
    // frames during NSWindow live-resize (the user-perceptible symptom
    // is that the chat panel + tab strip + chrome appear "stuck" at
    // their old position while the page content next to them keeps
    // tracking the window edge — because the embedded `<contentview>`
    // runs on a separate compositor that isn't gated by the host
    // window's alpha/vibrancy coordination). Removing `vibrancy:
    // 'under-window'` (and possibly `transparent: true`) restores
    // smooth resize at the cost of the translucent chrome look. We've
    // intentionally kept the aesthetic; resize freeze is by design.
    transparent: !disableWindowEffectsForResizeDebug && !lowGraphicsMode && !isPagePopup,
    backgroundColor: disableWindowEffectsForResizeDebug
      ? '#24272d'
      : lowGraphicsMode
        ? '#f6f6f8'
        : isPagePopup
          ? '#f1f3f4'
          : '#00000000',
    ...(disableWindowEffectsForResizeDebug || lowGraphicsMode || isPagePopup
      ? {}
      : {
          vibrancy: 'under-window' as const,
          visualEffectState: 'followWindow' as const,
        }),
    // Spaces share a cookie partition, not their pinned tabs or projects.
    // Restore only the explicit per-space window snapshot below. Profile-wide
    // templates would also keep copying later project edits between Spaces.
    ...(!isPagePopup ? { profilePersistentTabs: false } : {}),
    webPreferences: {
      preload: hostPreloadPath,
      ...(hostPartition ? { partition: hostPartition } : {}),
      ...(additionalArguments.length > 0 ? { additionalArguments } : {}),
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      contentviewTag: true,
      webviewTag: false,
    } as WebPreferences,
  }
  options.browserTabSessionOptions = {
    allowPopups: true,
    allowChromeHistory: true,
    allowChromeSettings: true,
    allowChromeWebUI: true,
    // Native session restore creates each holder before the renderer adopts
    // it, so restored tabs need the same shortcut preload as newly created
    // tabs. Without this, website-first shortcuts have no fallback channel.
    preloadPath: contentPreloadPath,
    webPreferences: 'enableBlinkFeatures=WebBluetooth,AIPromptAPI,plugins=yes',
    maxTabs: isPagePopup
      ? 1
      : Math.max(resolvedBrowserTabSessionWindow?.tabs.length ?? 0, 1),
    ...(contentPartition ? { partition: contentPartition } : {}),
    ...(restoreContentPolicy === 'inactive-space' ? { deferUntilWindowActivation: true } : {}),
  }
  if (resolvedBrowserTabSessionWindow && (resolvedBrowserTabSessionWindow.tabs.length || resolvedBrowserTabSessionWindow.groups.length)) {
    options.browserTabSessionWindow = browserShellTabSessionSnapshotForNativeRestore(
      resolvedBrowserTabSessionWindow,
      restoreContentPolicy,
    )
  }
  return options
}
