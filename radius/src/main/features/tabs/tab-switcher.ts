import {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  nativeImage,
  net,
  webContents as webContentsModule,
  type Rectangle,
  type WebContents,
} from 'electron'
import {
  TAB_SWITCHER_END_CHANNEL,
  TAB_SWITCHER_INPUT_EVENT,
  TAB_SWITCHER_RESOLVE_FAVICON_CHANNEL,
  TAB_SWITCHER_SET_INDEX_CHANNEL,
  TAB_SWITCHER_START_CHANNEL,
  TAB_SWITCHER_UPDATE_CHANNEL,
  type TabSwitcherEndRequest,
  type TabSwitcherInputEvent,
  type TabSwitcherSetIndexRequest,
  type TabSwitcherStartRequest,
  type TabSwitcherUpdateRequest,
} from '@shared/tabs/tab-switcher'
import { createNativeTabSwitcherBridge } from '@main/features/tabs/native-tab-switcher-bridge'
import {
  activeProfileSpaceWindow,
  onProfileSpaceDeactivated,
  profileSpaceHost,
} from '@main/features/profiles/window-manager/profile-space-presentation'
import { rampartPreviewPolicy, onRampartPreviewPolicyChanged } from '../rampart/preview-policy-state'
import {
  findHostBrowserShellWindow,
  browserShellWindowForWindow,
  isBrowserShellWindow,
} from '@main/lib/browser-shell-windows'
import {
  enterNativeBrowserSurface,
  getActiveNativeBrowserSurfaceOwnerWindow,
  isNativeBrowserSurfaceKeyboardScopeActive,
  leaveNativeBrowserSurface,
} from '@main/features/browser-surfaces/native-surface-coordinator'

interface SessionState {
  windowId: number
}
const switcherBridge = createNativeTabSwitcherBridge()
const activeSessions = new Map<string, SessionState>()
const wiredWebContents = new WeakSet<WebContents>()
let isCtrlSwitcherSessionActive = false
let ctrlSwitcherOwnerWindowId: number | null = null
let ctrlSwitcherNativeReleasePoll: ReturnType<typeof setInterval> | null = null
let ctrlSwitcherNativeSessionId: string | null = null
let ctrlSwitcherSurfaceToken: string | null = null
let ctrlSwitcherSurfaceSequence = 0
let ctrlSwitcherDeactivateCleanup: (() => void) | null = null
const CTRL_SWITCHER_NATIVE_RELEASE_POLL_MS = 40

function getWindowContentBounds(window: BrowserWindow): Rectangle {
  return profileSpaceHost(window).getContentBounds()
}

function getCtrlSwitcherOwnerWindow(): BrowserWindow | null {
  if (ctrlSwitcherOwnerWindowId === null) return null
  const owner = BrowserWindow.fromId(ctrlSwitcherOwnerWindowId)
  if (!owner || owner.isDestroyed()) return null
  return owner
}

function clearCtrlSwitcherOwner(): void {
  ctrlSwitcherDeactivateCleanup?.()
  ctrlSwitcherDeactivateCleanup = null
  ctrlSwitcherOwnerWindowId = null
  ctrlSwitcherNativeSessionId = null
  ctrlSwitcherSurfaceToken = null
}

function unregisterCtrlTabShortcuts(): void {
  globalShortcut.unregister('Control+Tab')
  globalShortcut.unregister('Control+Shift+Tab')
}

function clearCtrlSwitcherNativeReleasePoll(): void {
  if (!ctrlSwitcherNativeReleasePoll) return
  clearInterval(ctrlSwitcherNativeReleasePoll)
  ctrlSwitcherNativeReleasePoll = null
}

function finishCtrlSwitcherSessionFromMain(
  input: TabSwitcherInputEvent,
  owner: BrowserWindow | null,
): boolean {
  clearCtrlSwitcherNativeReleasePoll()
  const surfaceWindowId = ctrlSwitcherOwnerWindowId
  const surfaceToken = ctrlSwitcherSurfaceToken
  isCtrlSwitcherSessionActive = false
  // Native presentation must not wait for an IPC round trip to a suspended,
  // deactivated or destroyed renderer. The renderer still owns tab activation.
  if (ctrlSwitcherNativeSessionId) {
    switcherBridge.endSession(ctrlSwitcherNativeSessionId)
    activeSessions.delete(ctrlSwitcherNativeSessionId)
  }
  if (surfaceWindowId !== null && surfaceToken) {
    leaveNativeBrowserSurface(
      surfaceWindowId,
      'tab-switcher',
      surfaceToken,
      input.kind === 'cancel' ? 'explicit-hide' : 'completed',
    )
  }
  const sent = dispatchTabSwitcherInput(input, owner)
  clearCtrlSwitcherOwner()
  const focused = BrowserWindow.getFocusedWindow()
  const focusedIsBrowserShell = Boolean(browserShellWindowForWindow(focused))
  const ownerCoversNativeKeyWindowGap = Boolean(
    !focused &&
      process.platform === 'darwin' &&
      app.isActive() &&
      owner &&
      !owner.isDestroyed() &&
      activeProfileSpaceWindow(owner) === owner && profileSpaceHost(owner).isVisible() &&
      isBrowserShellWindow(owner.id),
  )
  if (
    !focusedIsBrowserShell &&
    !isNativeBrowserSurfaceKeyboardScopeActive() &&
    !ownerCoversNativeKeyWindowGap
  ) {
    unregisterCtrlTabShortcuts()
  }
  return sent
}

function commitCtrlSwitcherIfControlAlreadyReleased(
  nativeSessionId: string,
  owner: BrowserWindow,
): void {
  setImmediate(() => {
    if (
      !isCtrlSwitcherSessionActive ||
      ctrlSwitcherOwnerWindowId !== owner.id ||
      ctrlSwitcherNativeSessionId !== nativeSessionId
    ) {
      return
    }
    // Escape may arrive after native presentation but before this queued
    // callback. Consume it before Control release can commit and tear down
    // the native session (and its pending cancellation flag).
    if (switcherBridge.consumeCancellation(nativeSessionId)) {
      finishCtrlSwitcherSessionFromMain({ kind: 'cancel' }, owner)
      return
    }
    if (switcherBridge.isControlModifierPressed()) return
    finishCtrlSwitcherSessionFromMain({ kind: 'commit' }, owner)
  })
}

function ensureCtrlSwitcherNativeReleasePoll(): void {
  if (ctrlSwitcherNativeReleasePoll) return
  const ownerWindowId = ctrlSwitcherOwnerWindowId
  ctrlSwitcherNativeReleasePoll = setInterval(() => {
    if (!isCtrlSwitcherSessionActive || ctrlSwitcherOwnerWindowId !== ownerWindowId) {
      clearCtrlSwitcherNativeReleasePoll()
      return
    }
    const nativeSessionId = ctrlSwitcherNativeSessionId
    if (!nativeSessionId) return
    if (switcherBridge.consumeCancellation(nativeSessionId)) {
      finishCtrlSwitcherSessionFromMain({ kind: 'cancel' }, getCtrlSwitcherOwnerWindow())
      return
    }
    const released = switcherBridge.consumeControlModifierRelease(nativeSessionId)
    if (!released && switcherBridge.isControlModifierPressed()) return
    finishCtrlSwitcherSessionFromMain(
      { kind: 'commit' },
      getCtrlSwitcherOwnerWindow(),
    )
  }, CTRL_SWITCHER_NATIVE_RELEASE_POLL_MS)
}

export function cleanupTabSwitcherSessionsForWindow(windowId: number): void {
  if (ctrlSwitcherOwnerWindowId === windowId) {
    clearCtrlSwitcherNativeReleasePoll()
    if (ctrlSwitcherSurfaceToken) {
      leaveNativeBrowserSurface(
        windowId,
        'tab-switcher',
        ctrlSwitcherSurfaceToken,
        'window-cleanup',
      )
    }
    isCtrlSwitcherSessionActive = false
    clearCtrlSwitcherOwner()
  }
  for (const [sessionId, state] of activeSessions) {
    if (state.windowId === windowId) {
      switcherBridge.endSession(sessionId)
      activeSessions.delete(sessionId)
    }
  }
}

export function registerTabSwitcherHandlers(): void {
  onRampartPreviewPolicyChanged(() => {
    if (!rampartPreviewPolicy().enabled) return
    if (isCtrlSwitcherSessionActive) {
      finishCtrlSwitcherSessionFromMain({ kind: 'cancel' }, getCtrlSwitcherOwnerWindow())
    }
    for (const sessionId of activeSessions.keys()) switcherBridge.endSession(sessionId)
    activeSessions.clear()
  })
  ipcMain.handle(
    TAB_SWITCHER_START_CHANNEL,
    (event, request: TabSwitcherStartRequest): boolean => {
      if (!switcherBridge.isAvailable()) {
        return false
      }
      const window = BrowserWindow.fromWebContents(event.sender)
      if (
        !window || !isCtrlSwitcherSessionActive ||
        ctrlSwitcherOwnerWindowId !== window.id ||
        activeProfileSpaceWindow(window) !== window
      ) {
        return false
      }
      if (request.tabs.length === 0 || rampartPreviewPolicy().enabled) {
        finishCtrlSwitcherSessionFromMain({ kind: 'cancel' }, window)
        return false
      }
      const handle = profileSpaceHost(window).getNativeWindowHandle()
      const bounds = getWindowContentBounds(window)
      const ok = switcherBridge.startSession(request.sessionId, handle, {
        bounds,
        tabs: request.tabs,
        selectedIndex: request.selectedIndex,
      })
      if (ok) {
        activeSessions.set(request.sessionId, { windowId: window.id })
        if (
          isCtrlSwitcherSessionActive &&
          ctrlSwitcherOwnerWindowId === window.id
        ) {
          ctrlSwitcherNativeSessionId = request.sessionId
          ensureCtrlSwitcherNativeReleasePoll()
          commitCtrlSwitcherIfControlAlreadyReleased(request.sessionId, window)
        }
      }
      return ok
    },
  )

  ipcMain.handle(
    TAB_SWITCHER_UPDATE_CHANNEL,
    (event, request: TabSwitcherUpdateRequest): boolean => {
      const window = BrowserWindow.fromWebContents(event.sender)
      if (!window || activeSessions.get(request.sessionId)?.windowId !== window.id) {
        return false
      }
      if (rampartPreviewPolicy().enabled) return false
      const bounds = getWindowContentBounds(window)
      const ok = switcherBridge.updateSession(request.sessionId, {
        bounds,
        tabs: request.tabs,
        selectedIndex: request.selectedIndex,
      })
      return ok
    },
  )

  ipcMain.handle(
    TAB_SWITCHER_SET_INDEX_CHANNEL,
    (_event, request: TabSwitcherSetIndexRequest): boolean => {
      const ok = switcherBridge.setSelectedIndex(request.sessionId, request.selectedIndex)
      return ok
    },
  )

  ipcMain.handle(
    TAB_SWITCHER_END_CHANNEL,
    (_event, request: TabSwitcherEndRequest): boolean => {
      const endedSession = activeSessions.get(request.sessionId)
      const ok = switcherBridge.endSession(request.sessionId)
      activeSessions.delete(request.sessionId)
      if (
        isCtrlSwitcherSessionActive &&
        endedSession &&
        endedSession.windowId === ctrlSwitcherOwnerWindowId
      ) {
        // Renderer-driven teardown can happen before the Control key-up reaches
        // main. Keep the main chord state aligned with the native session.
        clearCtrlSwitcherNativeReleasePoll()
        if (ctrlSwitcherSurfaceToken) {
          leaveNativeBrowserSurface(
            endedSession.windowId,
            'tab-switcher',
            ctrlSwitcherSurfaceToken,
            'completed',
          )
        }
        isCtrlSwitcherSessionActive = false
        clearCtrlSwitcherOwner()
      }
      return ok
    },
  )

  ipcMain.handle(
    TAB_SWITCHER_RESOLVE_FAVICON_CHANNEL,
    (_event, url: string): Promise<string | null> => {
      return resolveFaviconToDataUri(url)
    },
  )

  registerKeyForwarding()
  registerGlobalCtrlTabShortcut()
}
const faviconCache = new Map<string, string | null>()

function isExtensionResourceUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'chrome-extension:'
  } catch {
    return false
  }
}

async function resolveExtensionImageToDataUri(url: string): Promise<string | null> {
  try {
    const response = await net.fetch(url)
    if (!response.ok) return null
    const contentType = response.headers.get('content-type') ?? ''
    if (contentType && !contentType.toLowerCase().startsWith('image/')) {
      return null
    }
    const buffer = Buffer.from(await response.arrayBuffer())
    const image = nativeImage.createFromBuffer(buffer)
    if (image.isEmpty()) return null
    return image.resize({ width: 18, height: 18 }).toDataURL()
  } catch {
    return null
  }
}

async function resolveFaviconToDataUri(url: string): Promise<string | null> {
  if (typeof url !== 'string' || url.length === 0) return Promise.resolve(null)
  if (url.startsWith('data:')) return Promise.resolve(url)
  if (faviconCache.has(url)) return Promise.resolve(faviconCache.get(url) ?? null)
  if (isExtensionResourceUrl(url)) {
    const dataUri = await resolveExtensionImageToDataUri(url)
    faviconCache.set(url, dataUri)
    return dataUri
  }

  // Remote favicon URLs must never be fetched from the Radius app process. The
  // renderer/contentview layer may resolve cached page favicon bytes via
  // WebContents-scoped Chromium state; this legacy URL resolver only preserves
  // data URI passthrough and negative-caches remote URLs.
  faviconCache.set(url, null)
  return Promise.resolve(null)
}

let cloudVmKeyboardCaptureSuspended = false
let refreshCtrlTabRegistrationForCloudVm: (() => void) | null = null

export function setTabSwitcherCloudVmKeyboardCapture(active: boolean): void {
  if (cloudVmKeyboardCaptureSuspended === active) return
  cloudVmKeyboardCaptureSuspended = active
  if (active && isCtrlSwitcherSessionActive) {
    const owner = getCtrlSwitcherOwnerWindow()
    if (owner) finishCtrlSwitcherSessionFromMain({ kind: 'cancel' }, owner)
  }
  refreshCtrlTabRegistrationForCloudVm?.()
}

function registerGlobalCtrlTabShortcut(): void {
  const handle = (shiftKey: boolean) => {
    const target = getActiveNativeBrowserSurfaceOwnerWindow() ?? findHostBrowserShellWindow()
    if (!target) {
      return
    }

    // Main owns the Ctrl+Tab chord. The renderer still supplies tab snapshots
    // and commits/cancels the selected tab, but native/main owns surface
    // transition and modifier release.
    if (!isCtrlSwitcherSessionActive) {
      ctrlSwitcherOwnerWindowId = target.id
      ctrlSwitcherNativeSessionId = null
      ctrlSwitcherSurfaceSequence += 1
      ctrlSwitcherSurfaceToken = `tab-switcher:${target.id}:${ctrlSwitcherSurfaceSequence}`
      enterNativeBrowserSurface(target.id, {
        kind: 'tab-switcher',
        token: ctrlSwitcherSurfaceToken,
        close: () => {
          if (
            isCtrlSwitcherSessionActive &&
            ctrlSwitcherOwnerWindowId === target.id &&
            ctrlSwitcherSurfaceToken
          ) {
            finishCtrlSwitcherSessionFromMain(
              { kind: 'cancel' },
              target,
            )
          }
        },
      })
      isCtrlSwitcherSessionActive = true
      ctrlSwitcherDeactivateCleanup = onProfileSpaceDeactivated(target, () => {
        finishCtrlSwitcherSessionFromMain({ kind: 'cancel' }, target)
      })
      ensureCtrlSwitcherNativeReleasePoll()
    }

    target.webContents.send(TAB_SWITCHER_INPUT_EVENT, { kind: 'advance', shiftKey })
  }
  const updateRegistration = () => {
    const focused = BrowserWindow.getFocusedWindow()
    const focusedIsBrowserShell = Boolean(browserShellWindowForWindow(focused))
    const nativeSurfaceScopeActive = isNativeBrowserSurfaceKeyboardScopeActive()
    const shouldRegister =
      !cloudVmKeyboardCaptureSuspended && (
        focusedIsBrowserShell ||
        nativeSurfaceScopeActive ||
        (isCtrlSwitcherSessionActive && (process.platform === 'darwin' ? app.isActive() : Boolean(focused)))
      )
    if (shouldRegister) {
      if (!globalShortcut.isRegistered('Control+Tab')) {
        globalShortcut.register('Control+Tab', () => handle(false))
      }
      if (!globalShortcut.isRegistered('Control+Shift+Tab')) {
        globalShortcut.register('Control+Shift+Tab', () => handle(true))
      }
    } else {
      unregisterCtrlTabShortcuts()
    }
  }

  app.on('browser-window-focus', updateRegistration)
  app.on('browser-window-blur', (_event, window) => {
    const owner = getCtrlSwitcherOwnerWindow()
    if (owner && (window.id === owner.id || window.id === profileSpaceHost(owner).id)) {
      finishCtrlSwitcherSessionFromMain({ kind: 'cancel' }, owner)
    }
    updateRegistration()
  })
  refreshCtrlTabRegistrationForCloudVm = updateRegistration
  app.on('will-quit', () => {
    refreshCtrlTabRegistrationForCloudVm = null
    clearCtrlSwitcherNativeReleasePoll()
    globalShortcut.unregister('Control+Tab')
    globalShortcut.unregister('Control+Shift+Tab')
  })
  // Run once in case a window is already focused.
  updateRegistration()
}

function dispatchTabSwitcherInput(
  event: TabSwitcherInputEvent,
  preferredTarget?: BrowserWindow | null,
): boolean {
  const target =
    preferredTarget && !preferredTarget.isDestroyed()
      ? preferredTarget
      : findHostBrowserShellWindow()
  if (!target) {
    return false
  }
  target.webContents.send(TAB_SWITCHER_INPUT_EVENT, event)
  return true
}

function attachInputListener(webContents: WebContents): void {
  if (wiredWebContents.has(webContents)) {
    return
  }
  wiredWebContents.add(webContents)

  webContents.on('before-input-event', (inputEvent, input) => {
    const isControlKey = input.key === 'Control'
    const eventType = input.type
    // The Tab keydown is handled by globalShortcut because embedded
    // contentview tabs don't surface as real WebContents. Control release is
    // owned by the native switcher session monitor; renderer-visible keyup is
    // only logged as a diagnostic signal.
    if (isControlKey && eventType === 'keyUp' && isCtrlSwitcherSessionActive) {
      return
    }
    if (input.key === 'Escape' && eventType === 'keyDown' && isCtrlSwitcherSessionActive) {
      const owner = getCtrlSwitcherOwnerWindow()
      inputEvent.preventDefault()
      finishCtrlSwitcherSessionFromMain(
        { kind: 'cancel' },
        owner,
      )
    }
  })
}

function registerKeyForwarding(): void {
  for (const wc of webContentsModule.getAllWebContents()) {
    attachInputListener(wc)
  }
  app.on('web-contents-created', (_event, wc) => {
    attachInputListener(wc)
  })
}
