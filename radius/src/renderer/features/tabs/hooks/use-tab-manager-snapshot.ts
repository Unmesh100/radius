import * as React from 'react'
import { mayHaveUrlScheme } from '../../../../shared/radius-core-surfaces/urls.ts'
import type { BrowserState, BrowserTab } from './use-contentview-runtime.ts'
import type {
  TabManager,
  TabManagerSnapshot,
  WebContentsHandle,
  WebContentsObservedState,
} from '../runtime/tab-manager.ts'

type BrowserWebContentsHandle = WebContentsHandle & {
  readonly loadProgress?: number
  readonly devToolsOpened?: boolean
  readonly favicons?: string[]
  readonly favicon?: string
  readonly browserTabId?: number
  readonly browserWindowId?: number
  readonly openerTabId?: number
  readonly pinned?: boolean
  readonly highlighted?: boolean
  readonly groupId?: number
  readonly frozen?: boolean
  readonly discarded?: boolean
  readonly needsAttention?: boolean
  readonly autoDiscardable?: boolean
  readonly audible?: boolean
  readonly muted?: boolean
  readonly mediaCapture?: BrowserTab['mediaCapture']
  readonly topEdgeColor?: string | null
}

const EMPTY_MEDIA_CAPTURE: BrowserTab['mediaCapture'] = {
  capturingAudio: false,
  capturingVideo: false,
  capturingTab: false,
  capturingWindow: false,
  capturingDisplay: false,
  beingMirrored: false,
  beingCaptured: false,
}

function normalizeMediaCapture(value: unknown): BrowserTab['mediaCapture'] {
  if (!value || typeof value !== 'object') return EMPTY_MEDIA_CAPTURE
  const candidate = value as Partial<BrowserTab['mediaCapture']>
  return {
    capturingAudio: candidate.capturingAudio === true,
    capturingVideo: candidate.capturingVideo === true,
    capturingTab: candidate.capturingTab === true,
    capturingWindow: candidate.capturingWindow === true,
    capturingDisplay: candidate.capturingDisplay === true,
    beingMirrored: candidate.beingMirrored === true,
    beingCaptured: candidate.beingCaptured === true,
  }
}

function normalizeFavicons(
  favicons: readonly unknown[] | undefined,
  fallback: unknown,
): string[] {
  if (Array.isArray(favicons)) {
    return favicons
      .filter((favicon): favicon is string => typeof favicon === 'string' && favicon.length > 0)
  }
  return typeof fallback === 'string' && fallback.length > 0 ? [fallback] : []
}

function readNativeValue<T>(
  allowRead: boolean,
  read: () => T | undefined,
): T | undefined {
  if (!allowRead) return undefined
  try {
    return read()
  } catch {
    return undefined
  }
}

function readNativeString(
  allowRead: boolean,
  read: () => unknown,
  fallback = '',
): string {
  const value = readNativeValue(allowRead, read)
  return typeof value === 'string' ? value : fallback
}

function readNativeNumber(
  allowRead: boolean,
  read: () => unknown,
  fallback: number,
): number {
  const value = readNativeValue(allowRead, read)
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function readNativeBoolean(
  allowRead: boolean,
  read: () => unknown,
  fallback: boolean,
): boolean {
  const value = readNativeValue(allowRead, read)
  return typeof value === 'boolean' ? value : fallback
}

function extensionIdFromChromeExtensionUrl(url: string | undefined): string | null {
  if (!url || !mayHaveUrlScheme(url, 'chrome-extension')) return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'chrome-extension:' && parsed.hostname
      ? parsed.hostname
      : null
  } catch {
    return null
  }
}

function getWebContentsFavicons(
  webContents: WebContentsHandle,
  observedState: WebContentsObservedState | undefined,
  observedUrl: string,
  allowNativeFallback: boolean,
): string[] {
  const typed = webContents as BrowserWebContentsHandle
  const nativeFavicons = readNativeValue(allowNativeFallback, () => typed.favicons)
  const nativeFavicon = readNativeValue(allowNativeFallback, () => typed.favicon)
  const favicons = normalizeFavicons(
    observedState?.favicons ?? nativeFavicons,
    observedState?.favicon ?? nativeFavicon,
  )
  if (favicons.length > 0) return favicons

  const extensionId = extensionIdFromChromeExtensionUrl(observedUrl)
  const extensionIconUrl = extensionId
    ? window.__browserShellExtensionActionIconUrls?.get(extensionId)
    : undefined
  return extensionIconUrl ? [extensionIconUrl] : []
}

function tabFromWebContents(
  webContents: WebContentsHandle,
  activeTabId: number | null,
  observedState: WebContentsObservedState | undefined,
): BrowserTab {
  const typed = webContents as BrowserWebContentsHandle
  const active = webContents.id === activeTabId
  const browserTabId =
    typeof observedState?.browserTabId === 'number'
      ? observedState.browserTabId
      : readNativeNumber(active, () => typed.browserTabId, webContents.id)
  const browserWindowId =
    typeof observedState?.browserWindowId === 'number'
      ? observedState.browserWindowId
      : readNativeNumber(active, () => typed.browserWindowId, -1)
  const openerTabId =
    typeof observedState?.openerTabId === 'number'
      ? observedState.openerTabId
      : readNativeNumber(active, () => typed.openerTabId, -1)
  const url = observedState?.url ?? readNativeString(active, () => webContents.url)
  const title = observedState?.title ?? readNativeString(active, () => webContents.title)
  const loading = observedState?.loading ?? readNativeBoolean(active, () => webContents.loading, false)
  const loadProgress =
    typeof observedState?.loadProgress === 'number'
      ? Number(observedState.loadProgress)
      : readNativeNumber(active, () => typed.loadProgress, loading ? 0.1 : 1)
  return {
    tabId: webContents.id,
    webContentsId: webContents.id,
    openerTabId,
    browserTabId,
    browserOpenerTabId: openerTabId,
    browserWindowId,
    url,
    title,
    active,
    pinned:
      typeof observedState?.pinned === 'boolean'
        ? observedState.pinned
        : readNativeBoolean(active, () => typed.pinned, false),
    highlighted:
      typeof observedState?.highlighted === 'boolean'
        ? observedState.highlighted
        : active,
    groupId:
      typeof observedState?.groupId === 'number'
        ? observedState.groupId
        : readNativeNumber(active, () => typed.groupId, -1),
    frozen:
      typeof observedState?.frozen === 'boolean'
        ? observedState.frozen
        : readNativeBoolean(active, () => typed.frozen, false),
    discarded:
      typeof observedState?.discarded === 'boolean'
        ? observedState.discarded
        : readNativeBoolean(active, () => typed.discarded, false),
    needsAttention:
      typeof observedState?.needsAttention === 'boolean'
        ? observedState.needsAttention
        : readNativeBoolean(active, () => typed.needsAttention, false),
    autoDiscardable:
      typeof observedState?.autoDiscardable === 'boolean'
        ? observedState.autoDiscardable
        : readNativeBoolean(active, () => typed.autoDiscardable, true),
    audible:
      typeof observedState?.audible === 'boolean'
        ? observedState.audible
        : readNativeBoolean(active, () => typed.audible, false),
    muted:
      typeof observedState?.muted === 'boolean'
        ? observedState.muted
        : readNativeBoolean(active, () => typed.muted, false),
    mediaCapture: normalizeMediaCapture(
      observedState?.mediaCapture ?? readNativeValue(active, () => typed.mediaCapture),
    ),
    topEdgeColor:
      observedState?.topEdgeColor !== undefined
        ? observedState.topEdgeColor
        : readNativeString(active, () => typed.topEdgeColor, '') || null,
    loading: Boolean(loading),
    loadProgress,
    canGoBack: Boolean(observedState?.canGoBack ?? readNativeBoolean(active, () => webContents.canGoBack, false)),
    canGoForward: Boolean(observedState?.canGoForward ?? readNativeBoolean(active, () => webContents.canGoForward, false)),
    devToolsOpened: Boolean(observedState?.devToolsOpened ?? readNativeBoolean(active, () => typed.devToolsOpened, false)),
    favicons: getWebContentsFavicons(webContents, observedState, url, active),
    ...(observedState && Object.prototype.hasOwnProperty.call(observedState, 'metadata')
      ? { metadata: observedState.metadata }
      : {}),
  }
}

export function useTabManagerSnapshot(manager: TabManager): TabManagerSnapshot {
  return React.useSyncExternalStore(
    manager.subscribe.bind(manager),
    manager.getSnapshot,
    manager.getSnapshot,
  )
}

export function deriveBrowserState(
  snapshot: TabManagerSnapshot,
  activeTabId: number | null,
  fallback: Pick<BrowserState, 'currentUrl' | 'title'>,
): BrowserState {
  const tabs = snapshot.tabs.map((wc) =>
    tabFromWebContents(wc, activeTabId, snapshot.observedStates.get(wc)),
  )
  const activeTab = tabs.find((tab) => tab.active) ?? null

  return {
    ready: snapshot.tabs.length > 0,
    loading: Boolean(activeTab?.loading),
    loadProgress: activeTab?.loadProgress ?? 1,
    canGoBack: Boolean(activeTab?.canGoBack),
    canGoForward: Boolean(activeTab?.canGoForward),
    devToolsOpened: Boolean(activeTab?.devToolsOpened),
    currentUrl: activeTab?.url || fallback.currentUrl,
    title: activeTab?.title || fallback.title,
    tabs,
  }
}
