import { app, BrowserWindow } from 'electron'
import { activeProfileSpaceWindow, profileSpaceHost } from '../profiles/window-manager/profile-space-presentation'

export type NativeBrowserSurfaceKind = 'find-in-page' | 'omnibar' | 'tab-switcher'

export type NativeBrowserSurfaceCloseReason =
  | 'completed'
  | 'explicit-hide'
  | 'replaced'
  | 'shortcut-gated'
  | 'transition'
  | 'window-cleanup'

export interface NativeBrowserSurfaceCloseContext {
  nextKind?: NativeBrowserSurfaceKind
  reason: NativeBrowserSurfaceCloseReason
}

export interface NativeBrowserSurfaceRegistration {
  close?: (context: NativeBrowserSurfaceCloseContext) => void
  kind: NativeBrowserSurfaceKind
  token: string
}

export interface ActiveNativeBrowserSurface {
  kind: NativeBrowserSurfaceKind
  openedAtMs: number
  token: string
  windowId: number
}

interface StoredNativeBrowserSurface extends ActiveNativeBrowserSurface {
  close?: (context: NativeBrowserSurfaceCloseContext) => void
}

export interface NativeBrowserSurfaceEnterResult {
  active: ActiveNativeBrowserSurface
  closedPrevious: boolean
  previous?: ActiveNativeBrowserSurface
}

const activeSurfacesByWindowId = new Map<number, StoredNativeBrowserSurface>()

function publicSurface(
  surface: StoredNativeBrowserSurface,
): ActiveNativeBrowserSurface {
  return {
    kind: surface.kind,
    openedAtMs: surface.openedAtMs,
    token: surface.token,
    windowId: surface.windowId,
  }
}

function invokeClose(
  surface: StoredNativeBrowserSurface,
  context: NativeBrowserSurfaceCloseContext,
): void {
  if (!surface.close) return
  try {
    surface.close(context)
  } catch {
    // Surface close callbacks are best-effort cleanup hooks.
  }
}

export function enterNativeBrowserSurface(
  windowId: number,
  registration: NativeBrowserSurfaceRegistration,
): NativeBrowserSurfaceEnterResult {
  const previous = activeSurfacesByWindowId.get(windowId)
  const active: StoredNativeBrowserSurface = {
    close: registration.close,
    kind: registration.kind,
    openedAtMs: Date.now(),
    token: registration.token,
    windowId,
  }

  if (previous?.token === registration.token && previous.kind === registration.kind) {
    activeSurfacesByWindowId.set(windowId, active)
    return {
      active: publicSurface(active),
      closedPrevious: false,
      previous: publicSurface(previous),
    }
  }

  if (previous) {
    activeSurfacesByWindowId.delete(windowId)
    invokeClose(previous, {
      nextKind: registration.kind,
      reason: previous.kind === registration.kind ? 'replaced' : 'transition',
    })
  }

  activeSurfacesByWindowId.set(windowId, active)
  return {
    active: publicSurface(active),
    closedPrevious: Boolean(previous),
    ...(previous ? { previous: publicSurface(previous) } : {}),
  }
}

export function leaveNativeBrowserSurface(
  windowId: number,
  kind: NativeBrowserSurfaceKind,
  token: string,
  _reason: NativeBrowserSurfaceCloseReason,
): boolean {
  const active = activeSurfacesByWindowId.get(windowId)
  if (!active || active.kind !== kind || active.token !== token) {
    return false
  }
  activeSurfacesByWindowId.delete(windowId)
  return true
}

export function closeNativeBrowserSurfaceForWindow(
  windowId: number,
  reason: NativeBrowserSurfaceCloseReason,
): boolean {
  const active = activeSurfacesByWindowId.get(windowId)
  if (!active) {
    return false
  }
  activeSurfacesByWindowId.delete(windowId)
  invokeClose(active, { reason })
  return true
}

export function getActiveNativeBrowserSurfaceForWindow(
  windowId: number,
): ActiveNativeBrowserSurface | null {
  const active = activeSurfacesByWindowId.get(windowId)
  return active ? publicSurface(active) : null
}

export function getActiveNativeBrowserSurfaceOwnerWindow(): BrowserWindow | null {
  const activeSurfaces = Array.from(activeSurfacesByWindowId.values())
    .sort((a, b) => b.openedAtMs - a.openedAtMs)
  for (const surface of activeSurfaces) {
    const window = BrowserWindow.fromId(surface.windowId)
    if (window && !window.isDestroyed() && activeProfileSpaceWindow(window) === window
      && profileSpaceHost(window).isVisible()) {
      return window
    }
    activeSurfacesByWindowId.delete(surface.windowId)
  }
  return null
}

export function isNativeBrowserSurfaceKeyboardScopeActive(): boolean {
  const active = process.platform === 'darwin' ? app.isActive() : BrowserWindow.getFocusedWindow() !== null
  if (app.isReady() && !active) return false
  return Boolean(getActiveNativeBrowserSurfaceOwnerWindow())
}
