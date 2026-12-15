import { readChatCreationSeed } from '@shared/chat/chat-creation-seed'
import { isChatPageUrl } from '@shared/chat/chat-url'
import type { BrowserShellBrowserSurface } from '../../../../shared/browser-surfaces/contracts.ts'
import { readHandleTabIdentity } from './tab-identity'
import { resolveNewChatLoadTarget } from './new-chat-load-target'
import type {
  BrowserShellFileDialogRequest,
  BrowserShellFileDialogResponse,
} from '../../../../shared/files/contracts.ts'
import type {
  DownloadsShowWarningRequest,
  DownloadsWarningKind,
} from '../../../../shared/downloads/contracts.ts'
import {
  NEWTAB_URL,
  parseFileViewerPageUrl,
  resolveInternalPageAlias,
  resolveNewtabLoadTarget,
  toUserFacingInternalPageUrl,
} from '../../../../shared/internal-pages/urls.ts'
import { isNewtabCommandNavigationUrl } from '../../../../shared/internal-pages/newtab-commands.ts'
import type { BrowserShellPagePopupWindowFeatures } from '../../../../shared/tabs/page-popup.ts'
import {
  resolveRadiusWebUiBranding,
  type RadiusWebUiBrandingOptions,
} from '../../../shared/browser-branding.ts'
import { respondToBrowserSurfacePrompt } from '../../browser-surfaces/browser-surface-prompt-router'
import { forgetSelectionTranslation, showSelectionTranslationResult } from '../../translation/selection-translation'
import { requestContentViewHtmlFullscreenSync } from '../../contentview/lib/html-fullscreen-events'
import { installRadiusCoreSurfaceHostApiBridge } from '../../radius-core-surfaces/host-api-bridge'
import { metadataWithRadiusCoreSurfaceInstance } from '../../../../shared/radius-core-surfaces/surface-metadata.ts'
import { mayHaveUrlScheme } from '../../../../shared/radius-core-surfaces/urls.ts'
import { refreshFaviconDataUri } from '@renderer/shared/lib/favicon-cache'
import {
  benchmarkTime,
  recordBenchmarkDuration,
  recordBenchmarkEvent,
} from '../lib/benchmark-diagnostics.ts'
import {
  BROWSER_PASSWORD_SAVE_REQUEST_EVENT,
  type BrowserPasswordSavePromptRequest,
  type PasswordSaveDecision,
} from '../../passwords/password-save-prompt-request'
import { radiusContentWebPreferences } from './content-web-preferences'
import { deriveTerminalTabDisplayMetadata } from '../lib/terminal-tab-display-title'
import { legacyJavaScriptDialogContext } from './legacy-javascript-dialog-viewport'

export {
  RADIUS_CONTENT_PANE_BACKGROUND_DARK,
  RADIUS_CONTENT_PANE_BACKGROUND_LIGHT,
  RADIUS_CONTENT_WEB_PREFERENCES,
  radiusContentPaneBackgroundColor,
  radiusContentWebPreferences,
} from './content-web-preferences'

export {
  BROWSER_PASSWORD_SAVE_REQUEST_EVENT,
  type BrowserPasswordSavePromptRequest,
  type PasswordSaveDecision,
} from '../../passwords/password-save-prompt-request'

export type WebContentsHandle = ElectronWebContents


export function shouldBypassBeforeUnloadForRadiusOwnedTabClose(wc: WebContentsHandle): boolean {
  const url = toUserFacingInternalPageUrl(wc.url).trim()
  if (parseFileViewerPageUrl(url) || isChatPageUrl(url)) return false
  return (
    url === '' ||
    url === 'about:blank' ||
    url === 'about:srcdoc' ||
    url.startsWith('radius://')
  )
}

export interface WebContentsObservedState extends ElectronWebContentsObservedState {
  readonly url?: string
  readonly title?: string
  readonly loading?: boolean
  readonly loadProgress?: number
  readonly canGoBack?: boolean
  readonly canGoForward?: boolean
  readonly devToolsOpened?: boolean
  readonly ready?: boolean
  readonly favicons?: readonly unknown[]
  readonly favicon?: unknown
  readonly browserTabId?: number
  readonly openerTabId?: number
  readonly browserWindowId?: number
  readonly pinned?: boolean
  readonly highlighted?: boolean
  readonly groupId?: number
  readonly frozen?: boolean
  readonly discarded?: boolean
  readonly needsAttention?: boolean
  readonly autoDiscardable?: boolean
  readonly audible?: boolean
  readonly muted?: boolean
  readonly mediaCapture?: unknown
  readonly topEdgeColor?: string | null
}

export interface TabManagerSnapshot {
  readonly tabs: readonly WebContentsHandle[]
  readonly observedStates: ReadonlyMap<WebContentsHandle, WebContentsObservedState>
}

export interface TabManagerCloseActiveTabResult {
  readonly activeWebContents: WebContentsHandle | null
  readonly closeResult: BrowserShellElectronWebContentsCloseTabsResult
}

export interface TabManagerCreateActiveTabResult {
  readonly tab: WebContentsHandle
  readonly groupId?: number
  readonly activeTabId?: number | null
  readonly acceptedRevision: number
  readonly acceptedLayoutRevision: number
  readonly snapshot?: BrowserShellElectronWebContentsCurrentWindowSnapshot
  readonly snapshotDeferred?: boolean
  readonly ids?: readonly number[]
  readonly index?: number
  readonly timing?: BrowserShellElectronWebContentsCreateActiveTabResult['timing']
}

export interface TabManagerCloseActiveTabOptions
  extends Pick<
    BrowserShellElectronWebContentsCloseActiveTabOptions,
    'cause' | 'expectedLayoutRevision' | 'expectedRevision'
  > {
  readonly activeTabId?: number | null
  /** Tab to highlight after the close; committed natively with the close. */
  readonly nextActiveTabId?: number | null
  readonly beforeClose?: (
    activeWebContents: WebContentsHandle,
    context: {
      readonly orderedTabIds: readonly number[]
      readonly tabIndex: number
      readonly phase: 'initial' | 'beforeunload-retry'
    },
  ) => { readonly restoreToken?: string } | void
}

type PasswordPromptCapableWebContents = WebContentsHandle & {
  passwords?: {
    setSavePromptEnabled?: (enabled: boolean) => Promise<void>
    onSaveRequest?: (handler: (event: PasswordSaveRequestEvent) => void) => () => void
  }
}

export interface PasswordSaveRequestEvent {
  origin: string
  username: string
  isUpdate: boolean
  existingId?: string
  preventDefault?: () => void
  resolve?: (decision: boolean | PasswordSaveDecision) => void
}

type InstalledWebAppRecord = {
  appId: string
  backgroundColor?: string
  manifestId?: string
  name?: string
  scope?: string
  startUrl?: string
  themeColor?: string
}

type PwaCapableWebContents = WebContentsHandle & {
  pwa?: {
    findLaunchTarget?: (url: string) => Promise<InstalledWebAppRecord | null>
    getInstalled?: () => Promise<InstalledWebAppRecord[]>
  }
  pwaFindLaunchTarget?: (url: string) => Promise<InstalledWebAppRecord | null>
}

type ScriptCapableWebContents = WebContentsHandle & {
  executeJavaScript?: (code: string, expectedDocumentId?: string, options?: { userGesture?: boolean }) => Promise<unknown>
}

let browserDisplayNamePromise: Promise<string> | null = null
const extensionPageFaviconCache = new Map<string, string | null>()

function getWebContentsNamespace(): ElectronWebContentsNamespace {
  if (
    typeof window === 'undefined' ||
    !window.webContents ||
    typeof window.webContents.applyTabTransaction !== 'function' ||
    typeof window.webContents.closeTabs !== 'function' ||
    typeof window.webContents.createActiveTab !== 'function' ||
    typeof window.webContents.prewarmBlankTabs !== 'function' ||
    typeof window.webContents.getCurrentWindowSnapshot !== 'function' ||
    typeof window.webContents.getAll !== 'function' ||
    typeof window.webContents.fromId !== 'function' ||
    typeof window.webContents.fromIds !== 'function'
  ) {
    throw new Error(
      '[tab-manager] required fork tab APIs are not available; Electron renderer init must run first.',
    )
  }
  return window.webContents
}

function instrumentationNowMs(): number {
  return typeof window !== 'undefined' && window.performance
    ? window.performance.now()
    : 0
}

export interface TabManagerOptions {
  partition?: string
  defaultUrl?: string
  allowChromeHistory?: boolean
  allowChromeSettings?: boolean
  allowChromeWebUI?: boolean
  onChange?: (tabs: readonly WebContentsHandle[]) => void
  /**
   * Fired with every accepted native transaction reply issued through this
   * manager. The workspace model folds these commits: manager-internal
   * transactions (reorder, move, block reorder, open, duplicate…) otherwise
   * bypass the runtime's snapshot acceptance points entirely.
   */
  onNativeTransactionAccepted?: (
    result: BrowserShellElectronWebContentsTabTransactionResult,
  ) => void
  browserName?: string
  browserLogo?: string
}

type Listener = () => void
type TabListener = (tab: WebContentsHandle) => void
type PopupOpenHandler = (event: {
  source: WebContentsHandle
  webContents: WebContentsHandle
  url: string
  disposition: string
}) => void

type PromptRequestEvent = Event & {
  id?: string
  kind?: string
  origin?: string
  defaultAction?: string
  timeoutMs?: number
  payload?: unknown
  respond?: (response: unknown) => Promise<void> | void
}

interface PerTabSubscription {
  cleanups: Array<() => void>
}

function randomRequestId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}:${crypto.randomUUID()}`
  }
  return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2)}`
}

function operationIdFromCause(
  cause: BrowserShellElectronWebContentsCurrentWindowOperationCauseInput,
): string | undefined {
  return cause && typeof cause === 'object' && typeof cause.operationId === 'string'
    ? cause.operationId
    : undefined
}

function scheduleManagerSnapshotEmit(callback: () => void): void {
  setTimeout(callback, 0)
}

type TabAttachOptions = {
  initialObservedState?: Partial<WebContentsObservedState>
  seedFromNative?: boolean
  /**
   * Skip the external-store notification when the caller already owns the
   * React projection for this native mutation. The manager snapshot is still
   * refreshed synchronously, so the caller's render observes the new handles
   * without forcing a second SyncLane render from useSyncExternalStore.
   */
  notifySnapshot?: boolean
  index?: number
  active?: boolean
  opener?: BrowserShellElectronWebContentsRef | null
  placement?: BrowserShellElectronWebContentsPlacement
  group?: BrowserShellElectronWebContentsCreateTabGroup
  pinned?: boolean
  muted?: boolean
  metadata?: unknown
  deferredLoadUrl?: string
  deferredLoadDelayMs?: number
  deferredLoadOnlyIfHighlighted?: boolean
  expectedRevision?: number
  cause?: BrowserShellElectronWebContentsCurrentWindowOperationCauseInput
}

type ContiguousTabBlockMove = {
  direction: 'left' | 'right'
  handles: readonly WebContentsHandle[]
  targetIndex: number
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length &&
      left.every((item, index) => valuesEqual(item, right[index]))
  }
  if (
    left &&
    right &&
    typeof left === 'object' &&
    typeof right === 'object' &&
    Object.getPrototypeOf(left) === Object.prototype &&
    Object.getPrototypeOf(right) === Object.prototype
  ) {
    const leftRecord = left as Record<string, unknown>
    const rightRecord = right as Record<string, unknown>
    const keys = new Set([...Object.keys(leftRecord), ...Object.keys(rightRecord)])
    for (const key of keys) {
      if (!valuesEqual(leftRecord[key], rightRecord[key])) return false
    }
    return true
  }
  return false
}

function webContentsRefId(ref: BrowserShellElectronWebContentsRef): number {
  return typeof ref === 'number' ? ref : ref.id
}

function localPlacementIndex(
  placement: BrowserShellElectronWebContentsPlacement | undefined,
  handles: readonly WebContentsHandle[],
  fallback: number,
): number {
  if (placement === undefined || placement === 'end') return fallback
  if (placement === 'start') return 0
  if (typeof placement === 'number') {
    return Math.max(0, Math.min(handles.length, Math.floor(placement)))
  }
  if ('index' in placement) {
    return Math.max(0, Math.min(handles.length, Math.floor(placement.index)))
  }
  if ('group' in placement) {
    // JOIN placements resolve natively (group-relative clamped index);
    // there is no meaningful local strip index to predict here.
    return fallback
  }

  const refId = webContentsRefId('before' in placement ? placement.before : placement.after)
  const refIndex = handles.findIndex((handle) => handle.id === refId)
  if (refIndex < 0) return fallback
  return 'before' in placement ? refIndex : refIndex + 1
}

type Mutable<T> = {
  -readonly [Key in keyof T]: T[Key]
}

function readInitialObservedState(wc: WebContentsHandle): WebContentsObservedState {
  const typed = wc as WebContentsHandle & {
    readonly loadProgress?: number
    readonly devToolsOpened?: boolean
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
    readonly mediaCapture?: unknown
    readonly topEdgeColor?: string | null
    readonly metadata?: unknown
    getBrowserIdentity?: () => { browserTabId?: number; browserWindowId?: number }
  }
  const state: Mutable<Partial<WebContentsObservedState>> = {}
  try {
    if (typeof wc.url === 'string') state.url = toUserFacingInternalPageUrl(wc.url)
  } catch {
    // Some bridged getters may synchronously cross process boundaries.
  }
  try {
    if (typeof wc.title === 'string') state.title = wc.title
  } catch {
    // Best-effort cache seed.
  }
  try {
    if (typeof wc.loading === 'boolean') state.loading = wc.loading
  } catch {
    // Best-effort cache seed.
  }
  try {
    if (typeof typed.loadProgress === 'number') state.loadProgress = typed.loadProgress
  } catch {
    // Best-effort cache seed.
  }
  try {
    if (typeof wc.canGoBack === 'boolean') state.canGoBack = wc.canGoBack
  } catch {
    // Best-effort cache seed.
  }
  try {
    if (typeof wc.canGoForward === 'boolean') state.canGoForward = wc.canGoForward
  } catch {
    // Best-effort cache seed.
  }
  try {
    if (typeof typed.devToolsOpened === 'boolean') state.devToolsOpened = typed.devToolsOpened
  } catch {
    // Best-effort cache seed.
  }
  {
    // The fork seeds a handle's browserTabId with its own id at construction;
    // there is no placeholder to filter. A missing or different id is a
    // contract violation that readHandleTabIdentity records rather than hides.
    const identity = readHandleTabIdentity(typed)
    state.browserTabId = identity.browserTabId
    if (identity.browserWindowId !== null) state.browserWindowId = identity.browserWindowId
  }
  try {
    if (typeof typed.openerTabId === 'number') state.openerTabId = typed.openerTabId
  } catch {
    // Best-effort cache seed.
  }
  try {
    if (typeof typed.pinned === 'boolean') state.pinned = typed.pinned
  } catch {
    // Best-effort cache seed.
  }
  try {
    if (typeof typed.highlighted === 'boolean') state.highlighted = typed.highlighted
  } catch {
    // Best-effort cache seed.
  }
  try {
    if (typeof typed.groupId === 'number') state.groupId = typed.groupId
  } catch {
    // Best-effort cache seed.
  }
  try {
    if (typeof typed.frozen === 'boolean') state.frozen = typed.frozen
  } catch {
    // Best-effort cache seed.
  }
  try {
    if (typeof typed.discarded === 'boolean') state.discarded = typed.discarded
  } catch {
    // Best-effort cache seed.
  }
  try {
    if (typeof typed.needsAttention === 'boolean') state.needsAttention = typed.needsAttention
  } catch {
    // Best-effort cache seed.
  }
  try {
    if (typeof typed.autoDiscardable === 'boolean') state.autoDiscardable = typed.autoDiscardable
  } catch {
    // Best-effort cache seed.
  }
  try {
    if (typeof typed.audible === 'boolean') state.audible = typed.audible
  } catch {
    // Best-effort cache seed.
  }
  try {
    if (typeof typed.muted === 'boolean') state.muted = typed.muted
  } catch {
    // Best-effort cache seed.
  }
  try {
    if (typed.mediaCapture !== undefined) state.mediaCapture = typed.mediaCapture
  } catch {
    // Best-effort cache seed.
  }
  try {
    if (typed.metadata !== undefined) state.metadata = typed.metadata
  } catch {
    // Best-effort cache seed.
  }
  try {
    if (typeof typed.topEdgeColor === 'string') {
      state.topEdgeColor = typed.topEdgeColor
    } else if (typed.topEdgeColor === null) {
      state.topEdgeColor = null
    }
  } catch {
    // Best-effort cache seed.
  }
  return state
}

function rangesMatch(
  left: readonly WebContentsHandle[],
  leftStart: number,
  right: readonly WebContentsHandle[],
  rightStart: number,
  length: number,
): boolean {
  for (let offset = 0; offset < length; offset += 1) {
    if (left[leftStart + offset] !== right[rightStart + offset]) {
      return false
    }
  }
  return true
}

function findContiguousTabBlockMove(
  current: readonly WebContentsHandle[],
  next: readonly WebContentsHandle[],
): ContiguousTabBlockMove | null {
  if (current.length !== next.length) return null

  let start = 0
  while (start < current.length && current[start] === next[start]) {
    start += 1
  }
  if (start === current.length) return null

  let end = current.length - 1
  while (end > start && current[end] === next[end]) {
    end -= 1
  }

  const segmentLength = end - start + 1
  for (let blockLength = 1; blockLength < segmentLength; blockLength += 1) {
    const movedRight =
      rangesMatch(current, start + blockLength, next, start, segmentLength - blockLength) &&
      rangesMatch(current, start, next, start + segmentLength - blockLength, blockLength)
    if (movedRight) {
      return {
        direction: 'right',
        handles: current.slice(start, start + blockLength),
        targetIndex: end,
      }
    }

    const movedLeft =
      rangesMatch(current, start + segmentLength - blockLength, next, start, blockLength) &&
      rangesMatch(current, start, next, start + blockLength, segmentLength - blockLength)
    if (movedLeft) {
      return {
        direction: 'left',
        handles: current.slice(start + segmentLength - blockLength, start + segmentLength),
        targetIndex: start,
      }
    }
  }

  return null
}

function observedStatesEqual(
  left: WebContentsObservedState | undefined,
  right: WebContentsObservedState | undefined,
): boolean {
  if (left === right) return true
  const leftState = left ?? {}
  const rightState = right ?? {}
  const keys = new Set([...Object.keys(leftState), ...Object.keys(rightState)])
  for (const key of keys) {
    const typedKey = key as keyof WebContentsObservedState
    if (!valuesEqual(leftState[typedKey], rightState[typedKey])) return false
  }
  return true
}

function getEventFavicons(event: Event): readonly string[] | undefined {
  const directFavicons = (event as Event & { favicons?: unknown }).favicons
  const detailFavicons = (event as CustomEvent<{ favicons?: unknown }>).detail?.favicons
  const favicons = directFavicons ?? detailFavicons
  if (!Array.isArray(favicons)) return undefined
  const normalized = favicons.filter(
    (favicon): favicon is string => typeof favicon === 'string' && favicon.length > 0,
  )
  return normalized.length > 0 ? normalized : undefined
}

function popupWindowFeaturesFromEvent(
  value: unknown,
): BrowserShellPagePopupWindowFeatures | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const features: BrowserShellPagePopupWindowFeatures = {}
  if (typeof record.isPopup === 'boolean') features.isPopup = record.isPopup
  for (const key of ['width', 'height', 'x', 'y'] as const) {
    const numberValue = record[key]
    if (typeof numberValue === 'number' && Number.isFinite(numberValue)) {
      features[key] = Math.round(numberValue)
    }
  }
  return Object.keys(features).length > 0 ? features : undefined
}

function stringFromPayload(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key]
  return typeof value === 'string' && value ? value : undefined
}

function stringArrayFromPayload(
  payload: Record<string, unknown>,
  key: string,
): string[] | undefined {
  const value = payload[key]
  if (!Array.isArray(value)) return undefined
  const strings = value
    .map((item) => typeof item === 'string' ? item : '')
    .filter(Boolean)
  return strings.length > 0 ? strings : undefined
}

function browserSurfaceFromPayload(
  payload: Record<string, unknown>,
): BrowserShellBrowserSurface | undefined {
  const value = payload.browserSurface
  return value && typeof value === 'object'
    ? value as BrowserShellBrowserSurface
    : undefined
}

function downloadWarningKindFromPromptKind(kind: string | undefined): DownloadsWarningKind | null {
  if (kind === 'download-dangerous') return 'dangerous'
  if (kind === 'download-insecure') return 'insecure'
  if (kind === 'download-mixed-content') return 'mixed-content'
  return null
}

function promptOrigin(prompt: PromptRequestEvent): string {
  return typeof prompt.origin === 'string' && prompt.origin ? prompt.origin : ''
}

function respondToDownloadWarningPrompt(
  prompt: PromptRequestEvent,
  payload: Record<string, unknown>,
): boolean {
  const kind = downloadWarningKindFromPromptKind(prompt.kind)
  if (!kind) return false

  const showWarning = window.browserShell?.downloads?.showWarning
  if (typeof showWarning !== 'function') {
    void prompt.respond?.({ keep: false })
    return true
  }

  const status = payload.status === 'warn' || payload.status === 'block'
    ? payload.status
    : undefined
  const request: DownloadsShowWarningRequest = {
    downloadId: stringFromPayload(payload, 'downloadId'),
    downloadGuid: stringFromPayload(payload, 'downloadGuid'),
    kind,
    origin: promptOrigin(prompt),
    browserSurface: browserSurfaceFromPayload(payload) as DownloadsShowWarningRequest['browserSurface'],
    url: stringFromPayload(payload, 'url') || '',
    savePath: stringFromPayload(payload, 'savePath') || '',
    suggestedFilename: stringFromPayload(payload, 'suggestedFilename'),
    mimeType: stringFromPayload(payload, 'mimeType'),
    dangerType: stringFromPayload(payload, 'dangerType'),
    status,
    initiatorOrigin: stringFromPayload(payload, 'initiatorOrigin'),
  }
  void showWarning(request)
    .then((response) => {
      return prompt.respond?.({ keep: response?.action === 'keep' })
    })
    .catch((error) => {
      console.warn('[tab-manager] failed to handle download warning prompt', error)
      void prompt.respond?.({ keep: false })
    })
  return true
}

function respondToFileDialogPrompt(
  prompt: PromptRequestEvent,
  payload: Record<string, unknown>,
): boolean {
  if (
    prompt.kind !== 'files-open' &&
    prompt.kind !== 'files-directory' &&
    prompt.kind !== 'files-save' &&
    prompt.kind !== 'files-fsa-write-permission'
  ) {
    return false
  }

  const showFileDialog = window.browserShell?.showFileDialog
  if (typeof showFileDialog !== 'function') {
    if (prompt.kind === 'files-fsa-write-permission') {
      void prompt.respond?.({ decision: 'deny' })
    } else if (prompt.kind === 'files-open') {
      void prompt.respond?.({ cancelled: true })
    } else {
      void prompt.respond?.({ path: null })
    }
    return true
  }

  const browserSurface = browserSurfaceFromPayload(payload)
  let request: BrowserShellFileDialogRequest
  if (prompt.kind === 'files-directory') {
    request = {
      kind: 'directory',
      origin: promptOrigin(prompt),
      browserSurface,
      mode: stringFromPayload(payload, 'mode'),
      startIn: stringFromPayload(payload, 'startIn'),
      title: stringFromPayload(payload, 'title'),
    }
  } else if (prompt.kind === 'files-save') {
    request = {
      kind: 'save',
      origin: promptOrigin(prompt),
      browserSurface,
      suggestedName: stringFromPayload(payload, 'suggestedName'),
      defaultFileName: stringFromPayload(payload, 'defaultFileName'),
      title: stringFromPayload(payload, 'title'),
      types: Array.isArray(payload.types) ? payload.types : undefined,
    }
  } else if (prompt.kind === 'files-fsa-write-permission') {
    request = {
      kind: 'fsa-write-permission',
      origin: promptOrigin(prompt),
      browserSurface,
      handlePath: stringFromPayload(payload, 'handlePath'),
      mode: stringFromPayload(payload, 'mode'),
    }
  } else {
    request = {
      kind: 'open',
      origin: promptOrigin(prompt),
      browserSurface,
      accept: stringArrayFromPayload(payload, 'accept'),
      defaultFileName: stringFromPayload(payload, 'defaultFileName'),
      mode: stringFromPayload(payload, 'mode'),
      multiple: Boolean(payload.multiple),
      title: stringFromPayload(payload, 'title'),
    }
  }

  const respond = (response: BrowserShellFileDialogResponse) => {
    if (prompt.kind === 'files-open') {
      if (response.action === 'select-paths') {
        return prompt.respond?.({ paths: response.paths })
      }
      if (response.action === 'select-path') {
        return prompt.respond?.({ paths: [response.path] })
      }
      return prompt.respond?.({ cancelled: true })
    }

    if (prompt.kind === 'files-fsa-write-permission') {
      return prompt.respond?.({
        decision: response.action === 'decision' ? response.decision : 'deny',
      })
    }

    return prompt.respond?.({
      path: response.action === 'select-path' ? response.path : null,
    })
  }
  void showFileDialog(request)
    .then((response) => respond(response))
    .catch((error) => {
      console.warn('[tab-manager] failed to handle file dialog prompt', error)
      if (prompt.kind === 'files-fsa-write-permission') {
        void prompt.respond?.({ decision: 'deny' })
      } else if (prompt.kind === 'files-open') {
        void prompt.respond?.({ cancelled: true })
      } else {
        void prompt.respond?.({ path: null })
      }
    })
  return true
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

function isChromeWebStoreUrl(url: string | undefined): boolean {
  if (!url) return false
  try {
    const parsed = new URL(url)
    return parsed.hostname === 'chromewebstore.google.com'
  } catch {
    return false
  }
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

async function resolveExtensionPageFavicon(extensionId: string): Promise<string | undefined> {
  const cached = extensionPageFaviconCache.get(extensionId)
  if (cached !== undefined) return cached || undefined

  try {
    const response = await window.browserShell.extensionActions.list({})
    const action = response?.actions?.find((candidate) =>
      candidate.extensionId === extensionId &&
      typeof candidate.iconUrl === 'string' &&
      candidate.iconUrl.length > 0
    )
    const iconUrl = action?.iconUrl || null
    extensionPageFaviconCache.set(extensionId, iconUrl)
    if (iconUrl) {
      const iconUrls = window.__browserShellExtensionActionIconUrls ?? new Map<string, string>()
      iconUrls.set(extensionId, iconUrl)
      window.__browserShellExtensionActionIconUrls = iconUrls
    }
    return iconUrl || undefined
  } catch {
    extensionPageFaviconCache.set(extensionId, null)
    return undefined
  }
}

function getBrowserDisplayName(): Promise<string> {
  if (!browserDisplayNamePromise) {
    browserDisplayNamePromise = window.browserShell
      .getExtensionBrowserDisplayName()
      .then((response) => {
        const browserName = String(response?.browserName || '').trim()
        return browserName || 'Radius'
      })
      .catch(() => 'Radius')
  }
  return browserDisplayNamePromise
}

function buildChromeWebStoreBrandingScript(browserName: string): string {
  const encodedBrowserName = JSON.stringify(browserName)
  return `(() => {
    const browserName = ${encodedBrowserName};
    const addLabel = 'Add to ' + browserName;
    const removeLabel = 'Remove from ' + browserName;
    const switchNotice = 'Switch to Chrome to install extensions and themes';
    const replacementPairs = [
      [/\\bAdd to Chrome\\b/g, addLabel],
      [/\\bRemove from Chrome\\b/g, removeLabel],
      [/\\bInstall Chrome\\b/g, ''],
    ];

    function replaceChromeText(value) {
      if (typeof value !== 'string' || value.indexOf('Chrome') === -1) {
        return value;
      }
      return replacementPairs.reduce(
        (next, pair) => next.replace(pair[0], pair[1]),
        value,
      );
    }

    function hideSwitchNotice(root) {
      const elements = root.querySelectorAll ? root.querySelectorAll('*') : [];
      for (const element of elements) {
        const text = (element.textContent || '').replace(/\\s+/g, ' ').trim();
        if (!text.includes(switchNotice)) continue;

        let target = element;
        let parent = element.parentElement;
        while (parent) {
          const parentText = (parent.textContent || '').replace(/\\s+/g, ' ').trim();
          if (!parentText.includes(switchNotice) || parentText.length > 240) break;
          target = parent;
          parent = parent.parentElement;
        }
        target.style.display = 'none';
        target.setAttribute('aria-hidden', 'true');
      }
    }

    function rewriteNode(root) {
      hideSwitchNotice(root);
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const textNodes = [];
      while (walker.nextNode()) textNodes.push(walker.currentNode);
      for (const node of textNodes) {
        const next = replaceChromeText(node.nodeValue);
        if (next !== node.nodeValue) node.nodeValue = next;
      }
      const elements = root.querySelectorAll ? root.querySelectorAll('[aria-label], [title]') : [];
      for (const element of elements) {
        for (const attribute of ['aria-label', 'title']) {
          const value = element.getAttribute(attribute);
          const next = replaceChromeText(value);
          if (next !== value) element.setAttribute(attribute, next);
        }
      }
    }

    const state = window.__browserShellChromeWebStoreBranding || {};
    state.browserName = browserName;
    if (!state.observer) {
      let queued = false;
      state.schedule = () => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => {
          queued = false;
          rewriteNode(document.body || document.documentElement);
        });
      };
      state.observer = new MutationObserver(state.schedule);
      state.observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        characterData: true,
      });
      window.__browserShellChromeWebStoreBranding = state;
    }
    rewriteNode(document.body || document.documentElement);
  })();`
}

async function applyChromeWebStoreBranding(wc: WebContentsHandle): Promise<void> {
  const scriptCapable = wc as ScriptCapableWebContents
  if (typeof scriptCapable.executeJavaScript !== 'function') return
  if (!isChromeWebStoreUrl(wc.url)) return

  const browserName = await getBrowserDisplayName()
  // Restyling the page is not user input; do not hand it user activation.
  await scriptCapable.executeJavaScript(buildChromeWebStoreBrandingScript(browserName), '', { userGesture: false })
}

function appWindowRequest(app: InstalledWebAppRecord, fallbackUrl: string) {
  return {
    appId: app.appId,
    backgroundColor: app.backgroundColor,
    manifestId: app.manifestId,
    name: app.name,
    scope: app.scope,
    themeColor: app.themeColor,
    url: app.startUrl || fallbackUrl,
  }
}

async function findPwaLaunchTarget(
  wc: WebContentsHandle,
  url: string,
): Promise<InstalledWebAppRecord | null> {
  const pwa = wc as PwaCapableWebContents
  if (pwa.pwaFindLaunchTarget) {
    return await pwa.pwaFindLaunchTarget(url)
  }
  if (pwa.pwa?.findLaunchTarget) {
    return await pwa.pwa.findLaunchTarget(url)
  }
  return null
}

export class TabManager {
  readonly partition?: string
  readonly allowChromeHistory: boolean
  readonly allowChromeSettings: boolean
  readonly allowChromeWebUI: boolean
  readonly browserName: string
  readonly browserLogo: string
  private defaultUrl: string
  private connected = true
  private tabs: WebContentsHandle[] = []
  private subs = new Map<WebContentsHandle, PerTabSubscription>()
  private observedStates = new Map<WebContentsHandle, WebContentsObservedState>()
  private detachedWarmObservedStates = new WeakMap<WebContentsHandle, WebContentsObservedState>()
  // Native state folds repeat a tab's URL far more often than it changes, and
  // toUserFacingInternalPageUrl is pure, so keep the last raw -> user-facing pair.
  private lastObservedUrls = new WeakMap<WebContentsHandle, { raw: string; userFacing: string }>()
  private listeners = new Set<Listener>()
  private tabAddedListeners = new Set<TabListener>()
  private tabRemovedListeners = new Set<TabListener>()
  private popupOpenHandler: PopupOpenHandler | null = null
  private onChangeOpt?: (tabs: readonly WebContentsHandle[]) => void
  private onNativeTransactionAccepted?: (
    result: BrowserShellElectronWebContentsTabTransactionResult,
  ) => void
  private emitScheduled = false
  private batchDepth = 0
  private batchNeedsEmit = false
  private compactNativeCloseTabIds = new Set<number>()
  private pendingDestroyedSnapshotTimers = new Map<number, ReturnType<typeof setTimeout>>()
  private tabCommandQueue: Promise<void> = Promise.resolve()
  private snapshot: TabManagerSnapshot = {
    tabs: [],
    observedStates: new Map(),
  }

  constructor(options: TabManagerOptions = {}) {
    this.partition = options.partition
    this.allowChromeHistory = options.allowChromeHistory !== false
    this.allowChromeSettings = options.allowChromeSettings !== false
    this.allowChromeWebUI = options.allowChromeWebUI !== false
    const branding: Required<RadiusWebUiBrandingOptions> = resolveRadiusWebUiBranding(options)
    this.browserName = branding.browserName
    this.browserLogo = branding.browserLogo
    this.defaultUrl = resolveInternalPageAlias(options.defaultUrl ?? 'about:blank')
    this.onChangeOpt = options.onChange
    this.onNativeTransactionAccepted = options.onNativeTransactionAccepted
  }

  setDefaultUrl(defaultUrl: string): void {
    this.defaultUrl = resolveInternalPageAlias(defaultUrl)
  }

  setNativeTransactionAcceptedHandler(
    handler: TabManagerOptions['onNativeTransactionAccepted'],
  ): void {
    this.onNativeTransactionAccepted = handler
  }

  setChangeHandler(handler: TabManagerOptions['onChange']): void {
    this.onChangeOpt = handler
  }

  /** Reconnect after effect replay without recreating or reordering native tabs. */
  connect(): void {
    if (this.connected) return
    this.connected = true
    this.tabs = this.tabs.filter((wc) => {
      if (!wc.isDestroyed) return true
      this.observedStates.delete(wc)
      return false
    })
    for (const wc of this.tabs) {
      this.attach(wc, { notifySnapshot: false })
    }
    this.emit()
  }

  /** Release only this manager's bindings; native tabs and their projection survive. */
  disconnect(): void {
    if (!this.connected) return
    this.connected = false
    this.emitScheduled = false
    this.batchNeedsEmit = false
    for (const timer of this.pendingDestroyedSnapshotTimers.values()) {
      clearTimeout(timer)
    }
    this.pendingDestroyedSnapshotTimers.clear()
    const subscriptions = [...this.subs.values()]
    this.subs.clear()
    for (const { cleanups } of subscriptions) {
      for (const cleanup of cleanups) {
        try {
          cleanup()
        } catch {
          // Continue releasing the remaining bindings if a guest was destroyed.
        }
      }
    }
  }

  /**
   * The load target for a tab that is being created with its own metadata.
   * A new chat born in a project boots on that project's remembered pick.
   */
  private resolveNewTabLoadTarget(url: string, metadata: unknown): string {
    return resolveNewChatLoadTarget(this.resolveLoadTarget(url), metadata)
  }

  private resolveLoadTarget(url: string): string {
    if (isNewtabCommandNavigationUrl(url)) return NEWTAB_URL
    const targetUrl = resolveNewtabLoadTarget(url, this.defaultUrl)
    return isNewtabCommandNavigationUrl(targetUrl) ? NEWTAB_URL : targetUrl
  }

  private applyNativeTabTransaction(
    transaction: BrowserShellElectronWebContentsTabTransaction,
  ): BrowserShellElectronWebContentsTabTransactionResult {
    const result = getWebContentsNamespace().applyTabTransaction({
      source: 'radius',
      ...transaction,
    })
    this.onNativeTransactionAccepted?.(result)
    return result
  }

  private enqueueTabCommand<T>(
    label: string,
    operation: () => Promise<T>,
    detail: BrowserShellBenchmarkDiagnosticDetail = {},
  ): Promise<T> {
    const requestedAtMs = instrumentationNowMs()
    recordBenchmarkEvent(`tabManager.${label}.queued`, detail)
    const run = async () => {
      recordBenchmarkDuration(`tabManager.${label}.queueWait`, requestedAtMs, detail)
      const startedAtMs = instrumentationNowMs()
      try {
        return await operation()
      } finally {
        recordBenchmarkDuration(`tabManager.${label}.total`, startedAtMs, detail)
      }
    }
    const queued = this.tabCommandQueue.then(run, run)
    this.tabCommandQueue = queued.then(
      () => undefined,
      () => undefined,
    )
    return queued
  }

  open(url?: string, options: TabAttachOptions = {}): WebContentsHandle {
    const targetUrl = this.resolveNewTabLoadTarget(
      url ?? this.defaultUrl,
      options.metadata ?? options.initialObservedState?.metadata,
    )
    // Deferred-load newtab creates may begin at about:blank with the real
    // destination in deferredLoadUrl. The explicit singleton warm-surface
    // keeper is the only routine prewarm source; cold creates still need the
    // destination stamp rather than the placeholder URL.
    const surfaceInstanceUrl = options.deferredLoadUrl?.trim() || targetUrl
    const nativeMetadata = metadataWithRadiusCoreSurfaceInstance(
      options.metadata ?? options.initialObservedState?.metadata,
      surfaceInstanceUrl,
    )
    const initialObservedState: WebContentsObservedState = {
      url: options.initialObservedState?.url ?? targetUrl,
      title: options.initialObservedState?.title ?? '',
      loading: options.initialObservedState?.loading ?? false,
      canGoBack: options.initialObservedState?.canGoBack ?? false,
      canGoForward: options.initialObservedState?.canGoForward ?? false,
      ...options.initialObservedState,
      ...(nativeMetadata !== undefined ? { metadata: nativeMetadata } : {}),
    }
    const placement = options.placement ??
      (typeof options.index === 'number' ? { index: options.index } : undefined)
    const createOptions: BrowserShellElectronWebContentsCreateTabOptions = {
      url: targetUrl,
      partition: this.partition,
      allowPopups: true,
      allowChromeHistory: this.allowChromeHistory,
      allowChromeSettings: this.allowChromeSettings,
      allowChromeWebUI: this.allowChromeWebUI,
      browserName: this.browserName,
      browserLogo: this.browserLogo,
      webPreferences: radiusContentWebPreferences(),
      preloadPath: window.browserShell.getContentViewKeybindingsPreloadPath?.(),
      initialObservedState,
      ...(nativeMetadata !== undefined ? { metadata: nativeMetadata } : {}),
    }
    if (options.active !== undefined) createOptions.active = options.active
    if (options.opener !== undefined) createOptions.opener = options.opener
    if (placement !== undefined) createOptions.placement = placement
    if (options.group !== undefined) createOptions.group = options.group
    if (options.pinned !== undefined) createOptions.pinned = options.pinned
    if (options.muted !== undefined) createOptions.muted = options.muted
    if (options.deferredLoadUrl !== undefined) createOptions.deferredLoadUrl = options.deferredLoadUrl
    if (options.deferredLoadDelayMs !== undefined) createOptions.deferredLoadDelayMs = options.deferredLoadDelayMs
    if (options.deferredLoadOnlyIfHighlighted !== undefined) {
      createOptions.deferredLoadOnlyIfHighlighted = options.deferredLoadOnlyIfHighlighted
    }
    const result = this.applyNativeTabTransaction({
      ...(options.expectedRevision !== undefined ? { expectedRevision: options.expectedRevision } : {}),
      ...(options.cause ? { cause: options.cause } : {}),
      label: 'tab-manager.open',
      operations: [{ type: 'createTab', options: createOptions, ref: 'tab' }],
    })
    const handle = result.createdTabs.tab
    if (!handle) {
      throw new Error('[tab-manager] native create transaction did not return a tab handle')
    }
    this.attach(handle, {
      ...options,
      initialObservedState,
      ...(nativeMetadata !== undefined ? { metadata: nativeMetadata } : {}),
    })
    this.foldNativeSnapshotOrder(result.snapshot.ids, [handle])
    return handle
  }

  /**
   * Create the hidden, detached, already-navigated warm newtab surface for
   * this window (the Cmd+T primary path's adoption source — see
   * @shared/tabs/warm-newtab-surface). Mirrors a real newtab tab's create
   * options exactly — partition, keybindings preload, webPreferences (incl.
   * pre-paint background), branding, radius-core surface stamp — so the adopted
   * tab is indistinguishable from a cold-created one. The fork loads the URL
   * at create and warms the hidden compositor surface
   * (WarmHiddenPreviewSurfaceForNavigation), so the page boots AND paints
   * while hidden. Not a shell tab: detached surfaces are invisible to window
   * accounting and write no history (chrome-extension URLs are not
   * recordable either way).
   */
  createDetachedWarmNewtabSurface(url = this.defaultUrl): WebContentsHandle {
    const targetUrl = this.resolveLoadTarget(url)
    const nativeMetadata = metadataWithRadiusCoreSurfaceInstance(undefined, targetUrl)
    const handle = getWebContentsNamespace().create({
      url: targetUrl,
      detached: true,
      initiallyHidden: true,
      // Internal fork-side audio suppression, NOT the user-facing muted tab
      // state: the hidden boot renders no audio, nothing is serialized into
      // window-event tab states, and the native promote clears it atomically
      // at presentation — so there is nothing to revert and nothing to race.
      audioSuppressedUntilPresented: true,
      partition: this.partition,
      allowPopups: true,
      allowChromeHistory: this.allowChromeHistory,
      allowChromeSettings: this.allowChromeSettings,
      allowChromeWebUI: this.allowChromeWebUI,
      browserName: this.browserName,
      browserLogo: this.browserLogo,
      webPreferences: radiusContentWebPreferences(),
      preloadPath: window.browserShell.getContentViewKeybindingsPreloadPath?.(),
      ...(nativeMetadata !== undefined ? { metadata: nativeMetadata } : {}),
    })
    this.detachedWarmObservedStates.set(handle, {
      url: targetUrl,
      title: 'New Chat',
      materialized: true,
      loading: false,
      loadProgress: 1,
      canGoBack: false,
      canGoForward: false,
      highlighted: false,
      pinned: false,
      groupId: -1,
      ...(nativeMetadata !== undefined ? { metadata: nativeMetadata } : {}),
    })
    return handle
  }

  /**
   * Adopt the warm newtab surface as this window's new ACTIVE tab. The
   * surface was created by createDetachedWarmNewtabSurface and completed its
   * reset handshake; the native promote keeps its committed document, warmed
   * compositor surface and event-client pipe, so the REAL first frame (no
   * boot shell) is presentable immediately. Throws when the fork API is
   * missing or the promote fails — callers own the cold-path fallback.
   */
  adoptWarmNewtabSurface(
    handle: WebContentsHandle,
    options: {
      cause?: BrowserShellElectronWebContentsCurrentWindowOperationCause
      placement?: BrowserShellElectronWebContentsPlacement
    } = {},
  ): { acceptedRevision: number; acceptedLayoutRevision: number; ids?: readonly number[]; index: number } {
    const promoteDetachedTab = getWebContentsNamespace().promoteDetachedTab
    if (typeof promoteDetachedTab !== 'function') {
      throw new Error('[tab-manager] promoteDetachedTab fork API is not available')
    }
    // No adopt-time metadata write: the radius-core surface instance was stamped
    // at create (createDetachedWarmNewtabSurface), so the promote stays ONE
    // native operation emitting ONE current-window event with final state.
    const targetIndex = localPlacementIndex(options.placement, this.tabs, this.tabs.length)
    const nativePromoteStartedAtMs = window.performance.now()
    const { state } = promoteDetachedTab(handle, {
      active: true,
      index: targetIndex,
      cause: options.cause ?? { source: 'radius', label: 'tab-manager.adopt-warm-newtab' },
    })
    recordBenchmarkDuration('tabManager.adoptWarmNewtabSurface.nativePromote', nativePromoteStartedAtMs, {
      tabCountBefore: this.tabs.length,
      tabId: handle.id,
      targetIndex,
    })
    // No warm-create option needs reverting here: the surface's silence is
    // the fork-internal audioSuppressedUntilPresented flag (cleared inside
    // the native promote, atomically, before the single window event's state
    // capture — the user-facing muted state was never touched), `detached`
    // is cleared by the promote itself, and `initiallyHidden` is how every
    // holder tab is born (visibility comes from the viewport bind).
    //
    // The native promote already un-highlighted the previous active tab in
    // the browser process; only the local observed flags need reconciling
    // (mirrors requestCreateActiveTabNow).
    for (const previousActiveHandle of this.tabs) {
      if (previousActiveHandle.id === handle.id || previousActiveHandle.highlighted !== true) continue
      this.updateObservedStateInternal(previousActiveHandle, { highlighted: false })
    }
    const nativeIndex = Array.isArray(state.ids) ? state.ids.indexOf(handle.id) : -1
    const index = nativeIndex >= 0 ? nativeIndex : this.tabs.length
    const attachStartedAtMs = window.performance.now()
    const warmObservedState = this.detachedWarmObservedStates.get(handle)
    this.detachedWarmObservedStates.delete(handle)
    this.attach(handle, {
      active: true,
      index,
      notifySnapshot: false,
      seedFromNative: false,
      initialObservedState: {
        ...warmObservedState,
        highlighted: true,
        materialized: true,
      },
    })
    recordBenchmarkDuration('tabManager.adoptWarmNewtabSurface.attach', attachStartedAtMs, {
      index,
      tabId: handle.id,
    })
    // Local mirror seed only — native highlight was already committed inside
    // the promote; this guards attach reading a not-yet-hydrated handle.
    this.updateObservedStateInternal(handle, { highlighted: true })
    return {
      acceptedRevision: Number(state.revision ?? 0) || 0,
      acceptedLayoutRevision: Number(state.layoutRevision ?? 0) || 0,
      ids: Array.isArray(state.ids) ? state.ids : undefined,
      index,
    }
  }

  splitWithNewTab(
    anchor: WebContentsHandle,
    url?: string,
    options: {
      direction?: BrowserShellElectronWebContentsTabSplitDirection
      active?: boolean
      activeTab?: 'anchor' | 'created'
      expectedRevision?: number
      metadata?: unknown
      size?: number
    } = {},
  ): BrowserShellElectronWebContentsSplitTabWithNewTabResult {
    const targetUrl = this.resolveNewTabLoadTarget(url ?? this.defaultUrl, options.metadata)
    const nativeMetadata = metadataWithRadiusCoreSurfaceInstance(options.metadata, targetUrl)
    // The transaction publishes before navigation's first observed-state event.
    // Seed the actual destination, so a terminal is never published as New Tab.
    const terminal = deriveTerminalTabDisplayMetadata(targetUrl)
    const initialObservedState = {
      ...(readChatCreationSeed(targetUrl) ? { title: 'New Chat' } : {}),
      url: targetUrl,
      ...(terminal
        ? {
            title: terminal.displayTitle ?? 'Terminal',
            favicon: terminal.faviconOverride,
            favicons: terminal.faviconOverride ? [terminal.faviconOverride] : [],
          }
        : {}),
      ...(nativeMetadata !== undefined ? { metadata: nativeMetadata } : {}),
    } satisfies Partial<ElectronWebContentsObservedState>
    const activeTab = options.activeTab ?? (options.active === false ? 'anchor' : 'created')
    const result = this.applyNativeTabTransaction({
      label: 'tab-manager.split-with-new-tab',
      ...(options.expectedRevision !== undefined
        ? { expectedRevision: options.expectedRevision }
        : {}),
      operations: [
        {
          type: 'createTab',
          ref: 'tab',
          options: {
            url: targetUrl,
            partition: this.partition,
            allowPopups: true,
            allowChromeHistory: this.allowChromeHistory,
            allowChromeSettings: this.allowChromeSettings,
            allowChromeWebUI: this.allowChromeWebUI,
            browserName: this.browserName,
            browserLogo: this.browserLogo,
            webPreferences: radiusContentWebPreferences(),
            preloadPath: window.browserShell.getContentViewKeybindingsPreloadPath?.(),
            active: activeTab === 'created',
            placement: { after: anchor },
            initialObservedState,
            ...(nativeMetadata !== undefined ? { metadata: nativeMetadata } : {}),
          },
        },
        {
          type: 'splitTabs',
          anchorTab: anchor,
          targetTab: { ref: 'tab' },
          options: {
            direction: options.direction,
            ...(options.size !== undefined ? { size: options.size } : {}),
          },
        },
      ],
    })
    const tab = result.createdTabs.tab
    if (!tab) {
      throw new Error('[tab-manager] native split transaction did not return a tab handle')
    }
    this.attach(tab, {
      active: activeTab === 'created',
      placement: { after: anchor },
      initialObservedState,
      ...(nativeMetadata !== undefined ? { metadata: nativeMetadata } : {}),
    })
    this.foldNativeSnapshotOrder(result.snapshot.ids, [tab])
    return {
      tab,
      layout: result.snapshot.layout,
      snapshot: result.snapshot,
    }
  }

  moveSplitTab(
    tab: WebContentsHandle,
    options: { direction?: BrowserShellElectronWebContentsSplitTabMoveDirection } = {},
  ): BrowserShellElectronWebContentsMoveSplitTabResult {
    const before = getWebContentsNamespace().getCurrentWindowSnapshot(tab)
    const result = this.applyNativeTabTransaction({
      label: 'tab-manager.move-split-tab',
      operations: [{
        type: 'moveSplitTab',
        tab,
        options,
      }],
    })
    this.foldNativeSnapshotOrder(result.snapshot.ids, [tab])
    return {
      layout: result.snapshot.layout,
      snapshot: result.snapshot,
      moved: result.snapshot.layoutRevision !== before.layoutRevision,
    }
  }

  duplicate(
    source: WebContentsHandle,
    options: BrowserShellElectronWebContentsDuplicateTabOptions = {},
  ): WebContentsHandle {
    const result = this.applyNativeTabTransaction({
      label: 'tab-manager.duplicate',
      operations: [{ type: 'duplicateTab', source, options, ref: 'tab' }],
    })
    const handle = result.createdTabs.tab
    if (!handle) {
      throw new Error('[tab-manager] native duplicate transaction did not return a tab handle')
    }
    this.attach(handle, {
      active: options.active,
      placement: options.placement === 'after-source' ? { after: source } : options.placement,
      group: options.group === 'same'
        ? ((source as WebContentsHandle & { groupId?: number }).groupId ?? -1) > 0
          ? { groupId: (source as WebContentsHandle & { groupId: number }).groupId }
          : null
        : options.group,
      pinned: options.pinned === 'same'
        ? (source as WebContentsHandle & { pinned?: boolean }).pinned
        : options.pinned,
      muted: options.muted === 'same'
        ? (source as WebContentsHandle & { muted?: boolean }).muted
        : options.muted,
    })
    this.foldNativeSnapshotOrder(result.snapshot.ids, [handle])
    return handle
  }

  deleteTabGroup(nativeGroupId: number): boolean {
    try {
      return getWebContentsNamespace().deleteTabGroup(nativeGroupId)
    } catch (error) {
      console.warn('[browser-shell] failed to delete native tab group', error)
      return false
    }
  }

  close(wc: WebContentsHandle): void {
    if (!this.detach(wc)) return
    if (!wc.isDestroyed) {
      wc.destroy()
    }
  }

  async requestClose(wc: WebContentsHandle): Promise<boolean> {
    if (wc.isDestroyed) {
      this.detach(wc)
      return true
    }

    const result = await this.requestCloseTabs([wc], {
      cause: { source: 'radius', label: 'tab-manager.request-close' },
    })
    return result.closedTabIds.includes(wc.id)
  }

  async requestCloseActiveTab(
    options: TabManagerCloseActiveTabOptions = {},
  ): Promise<TabManagerCloseActiveTabResult> {
    const traceId = operationIdFromCause(options.cause)
    return this.enqueueTabCommand(
      'closeActiveTab',
      () => this.requestCloseNativeActiveTabNow(options),
      {
        tabCount: this.tabs.length,
        ...(traceId ? { traceId } : {}),
      },
    )
  }

  async requestCreateActiveTab(
    url?: string,
    options: Omit<TabAttachOptions, 'active'> &
      Pick<BrowserShellElectronWebContentsCreateActiveTabOptions, 'cause' | 'expectedRevision'> = {},
  ): Promise<TabManagerCreateActiveTabResult> {
    const traceId = operationIdFromCause(options.cause)
    return this.enqueueTabCommand(
      'createActiveTab',
      () => this.requestCreateActiveTabNow(url, options),
      {
        tabCount: this.tabs.length,
        ...(traceId ? { traceId } : {}),
      },
    )
  }

  async requestCloseTabs(
    tabs: readonly WebContentsHandle[],
    options: Pick<
      BrowserShellElectronWebContentsCloseTabsOptions,
      'cause' | 'expectedLayoutRevision' | 'expectedRevision' | 'waitForBeforeUnload' | 'chromePhase' | 'snapshotMode' | 'deferredSnapshotDelayMs' | 'nextActiveTab'
    > = {},
  ): Promise<BrowserShellElectronWebContentsCloseTabsResult> {
    const liveTabs: WebContentsHandle[] = []
    const alreadyClosedIds: number[] = []
    for (const wc of tabs) {
      if (wc.isDestroyed) {
        this.detach(wc)
        alreadyClosedIds.push(wc.id)
      } else {
        liveTabs.push(wc)
      }
    }

    if (liveTabs.length === 0) {
      const snapshot = getWebContentsNamespace().getCurrentWindowSnapshot()
      return {
        acceptedRevision: snapshot.revision,
        acceptedLayoutRevision: snapshot.layoutRevision,
        snapshot,
        closedTabIds: alreadyClosedIds,
        blockedTabIds: [],
        results: Object.fromEntries(
          alreadyClosedIds.map((id) => [id, { closed: true, reason: 'already-destroyed' }]),
        ),
      }
    }

    const waitForBeforeUnload =
      options.waitForBeforeUnload ?? !liveTabs.every(shouldBypassBeforeUnloadForRadiusOwnedTabClose)
    let result: BrowserShellElectronWebContentsCloseTabsResult
    // Persistence retirement belongs to the accepted native close. A renderer
    // metadata write here advances the model revision before its close fence
    // is checked and can resurrect a cancelled tab with stale metadata.
    const nativeResult = await getWebContentsNamespace().closeTabs(liveTabs, {
      waitForBeforeUnload,
      chromePhase: options.chromePhase ?? (
        waitForBeforeUnload ? undefined : 'fast-if-no-beforeunload'
      ),
      snapshotMode: options.snapshotMode,
      deferredSnapshotDelayMs: options.deferredSnapshotDelayMs,
      nextActiveTab: options.nextActiveTab,
      expectedLayoutRevision: options.expectedLayoutRevision,
      expectedRevision: options.expectedRevision,
      cause: options.cause ?? { source: 'radius', label: 'tab-manager.request-close-tabs' },
    })
    if (
      nativeResult.closedTabIds.length > 0 &&
      !nativeResult.ids &&
      !nativeResult.snapshot
    ) {
      const closedTabIds = new Set(nativeResult.closedTabIds)
      result = {
        ...nativeResult,
        // Loaded handles are only a subset of the native strip after restore.
        // Fold the accepted close delta into its cached native membership;
        // do not materialize lazy tabs or serialize a full window on close.
        ids: getWebContentsNamespace().tabStripStore.getSnapshot().ids
          .filter((tabId) => !closedTabIds.has(tabId)),
      }
    } else {
      result = nativeResult
    }
    if (
      result.closedTabIds.length > 0 &&
      !result.ids &&
      !result.snapshot
    ) {
      throw new Error('[tab-manager] native close succeeded without authoritative tab order')
    }
    for (const id of result.closedTabIds) {
      const handle = tabs.find((candidate) => candidate.id === id)
      if (handle) this.detach(handle)
    }
    if (result.ids && result.ids.length > 0) {
      this.foldNativeSnapshotOrder(result.ids)
    } else if (result.snapshot) {
      this.foldNativeSnapshotOrder(result.snapshot.ids)
    }
    return alreadyClosedIds.length === 0
      ? result
      : {
          ...result,
          closedTabIds: [...alreadyClosedIds, ...result.closedTabIds],
          results: {
            ...Object.fromEntries(
              alreadyClosedIds.map((id) => [id, { closed: true, reason: 'already-destroyed' }]),
            ),
            ...result.results,
          },
        }
  }

  private async requestCloseNativeActiveTabNow(
    options: TabManagerCloseActiveTabOptions = {},
  ): Promise<TabManagerCloseActiveTabResult> {
    const namespace = getWebContentsNamespace()
    const traceId = operationIdFromCause(options.cause)
    const localHandlesStartedAtMs = instrumentationNowMs()
    const orderedHandles = this.tabs.filter((handle) => !handle.isDestroyed)
    const requestedActiveTabId = typeof options.activeTabId === 'number' ? options.activeTabId : null
    // Preserve an explicit command target across the queue. If it disappeared,
    // do not turn the same keypress into a close of a highlighted neighbor.
    // Calls without a target resolve only the singular native active identity.
    const targetTabId = requestedActiveTabId
      ?? namespace.getCurrentWindowSnapshot().activeTabId
      ?? null
    const activeWebContents = targetTabId === null
      ? null
      : orderedHandles.find((handle) => handle.id === targetTabId) ?? null
    recordBenchmarkDuration('tabManager.closeActiveTab.localHandles', localHandlesStartedAtMs, {
      idsCount: orderedHandles.length,
      requestedActiveTabId,
      targetTabId,
      ...(traceId ? { traceId } : {}),
    })

    if (!activeWebContents || activeWebContents.isDestroyed) {
      const snapshot = namespace.getCurrentWindowSnapshot()
      return {
        activeWebContents: null,
        closeResult: {
          acceptedRevision: snapshot.revision,
          acceptedLayoutRevision: snapshot.layoutRevision,
          snapshot,
          closedTabIds: [],
          blockedTabIds: [],
          results: {},
        },
      }
    }

    const nativeOrderedTabIds = namespace.tabStripStore.getSnapshot().ids
    const closePreparation = options.beforeClose?.(activeWebContents, {
      orderedTabIds: nativeOrderedTabIds,
      tabIndex: nativeOrderedTabIds.indexOf(activeWebContents.id),
      phase: 'initial',
    })

    const cause = options.cause ?? { source: 'radius', label: 'tab-manager.request-close-active-tab' }
    const fastCloseStartedAtMs = instrumentationNowMs()
    this.compactNativeCloseTabIds.add(activeWebContents.id)
    const closeThroughBrowserWindow = window.browserShell.closeNativeActiveTabFast
    const useBrowserWindowClose = typeof closeThroughBrowserWindow === 'function' && options.expectedRevision === undefined
    let closeResult: BrowserShellElectronWebContentsCloseTabsResult
    try {
      if (useBrowserWindowClose) {
        const nativeRequestStartedAtMs = instrumentationNowMs()
        const nativeResult = await closeThroughBrowserWindow({
          tabId: activeWebContents.id,
          ...(typeof options.nextActiveTabId === 'number'
            ? { activateTabId: options.nextActiveTabId }
            : {}),
          causeJson: JSON.stringify(cause),
          ...(closePreparation?.restoreToken
            ? { restoreToken: closePreparation.restoreToken }
            : {}),
        })
        const nativeRequestMs = instrumentationNowMs() - nativeRequestStartedAtMs
        const closed = nativeResult.closed === true
        const reason = typeof nativeResult.reason === 'string'
          ? nativeResult.reason
          : undefined
        const activeTabId = Number.isInteger(nativeResult.activeTabId) && nativeResult.activeTabId > 0
          ? nativeResult.activeTabId
          : null
        // The compact reply confirms a deletion, not a list of loaded tabs.
        // The native store retains restored/lazy members even before its
        // deferred snapshot arrives. Removing the acknowledged ID is also
        // safe when the native close echo reached the store before this reply.
        const acknowledgedIds = namespace.tabStripStore.getSnapshot().ids
          .filter((id) => !closed || id !== activeWebContents.id)
        closeResult = {
          acceptedRevision: Number(nativeResult.revision) || 0,
          acceptedLayoutRevision: Number(nativeResult.layoutRevision) || 0,
          snapshotDeferred: closed,
          activeTabId,
          ...(closed ? { ids: acknowledgedIds } : {}),
          closedTabIds: closed ? [activeWebContents.id] : [],
          blockedTabIds: closed ? [] : [activeWebContents.id],
          results: {
            [activeWebContents.id]: {
              closed,
              ...(reason ? { reason } : {}),
            },
          },
          timing: {
            nativeCloseMs: nativeRequestMs,
            serviceTotalMs: nativeResult.serviceTotalMs,
            restoreRegistrationMs: nativeResult.restoreRegistrationMs,
            nativeMutationMs: nativeResult.nativeMutationMs,
            ackStateMs: nativeResult.ackStateMs,
            totalMs: nativeRequestMs,
          },
        }
      } else {
        closeResult = await namespace.closeActiveTab({
          activeTab: activeWebContents,
          nextActiveTab: options.nextActiveTabId ?? undefined,
          chromePhase: 'fast-if-no-beforeunload',
          snapshotMode: 'deferred',
          deferredSnapshotDelayMs: 80,
          restoreToken: closePreparation?.restoreToken,
          cause,
          ...(options.expectedLayoutRevision !== undefined
            ? { expectedLayoutRevision: options.expectedLayoutRevision }
            : {}),
          ...(options.expectedRevision !== undefined
            ? { expectedRevision: options.expectedRevision }
            : {}),
        })
      }
    } finally {
      this.compactNativeCloseTabIds.delete(activeWebContents.id)
    }
    recordBenchmarkDuration('tabManager.closeActiveTab.nativeFastRequest', fastCloseStartedAtMs, {
      blockedTabIds: closeResult.blockedTabIds,
      closedTabIds: closeResult.closedTabIds,
      forkTiming: closeResult.timing,
      reason: closeResult.blockedTabIds
        .map((id) => closeResult.results[id]?.reason)
        .find((reason): reason is string => typeof reason === 'string') ?? null,
      snapshotDeferred: closeResult.snapshotDeferred === true,
      snapshotIdsCount: closeResult.ids?.length ?? closeResult.snapshot?.ids.length ?? null,
      restoreTokenRequested: Boolean(closePreparation?.restoreToken),
      transport: useBrowserWindowClose
        ? 'browser-window-ipc'
        : 'renderer-mojo',
      traceId: operationIdFromCause(cause),
    })
    if (
      closeResult.closedTabIds.length > 0 &&
      !closeResult.ids &&
      !closeResult.snapshot
    ) {
      // A deferred close reply can omit the order, including when the last
      // tab closes. Read the committed native state before publishing the
      // close so a subsequent New Tab cannot target the destroyed guest.
      closeResult = { ...closeResult, snapshot: namespace.getCurrentWindowSnapshot() }
    }
    const localCommitStartedAtMs = instrumentationNowMs()
    let detachedCount = 0
    this.batch(() => {
      const detachStartedAtMs = instrumentationNowMs()
      for (const id of closeResult.closedTabIds) {
        const handle = this.tabs.find((candidate) => candidate.id === id)
        // The compact ACK is projected by the runtime immediately after this
        // method returns. Keep the manager's cache authoritative without
        // emitting a second manager-wide snapshot that would trigger a full
        // syncTabs/React reconciliation before the canonical observer echo.
        if (handle && this.detach(handle, { notifySnapshot: false })) detachedCount += 1
      }
      recordBenchmarkDuration('tabManager.closeActiveTab.detachClosed', detachStartedAtMs, {
        closedTabIds: closeResult.closedTabIds,
        detachedCount,
        traceId: operationIdFromCause(cause),
      })
      if (closeResult.closedTabIds.length > 0) {
        const syncStartedAtMs = instrumentationNowMs()
        if (closeResult.ids && closeResult.ids.length > 0) {
          this.foldNativeSnapshotOrder(closeResult.ids)
        } else if (closeResult.snapshot) {
          this.foldNativeSnapshotOrder(closeResult.snapshot.ids)
        }
        recordBenchmarkDuration('tabManager.closeActiveTab.localOrderSync', syncStartedAtMs, {
          idsCount: closeResult.ids?.length ?? closeResult.snapshot?.ids.length ?? null,
          usedIdDelta: !closeResult.snapshot && !closeResult.ids,
          traceId: operationIdFromCause(cause),
        })
      }
    })
    recordBenchmarkDuration('tabManager.closeActiveTab.localCommit', localCommitStartedAtMs, {
      closedTabIds: closeResult.closedTabIds,
      detachedCount,
      traceId: operationIdFromCause(cause),
    })

    const blockedReason = closeResult.blockedTabIds
      .map((id) => closeResult.results[id]?.reason)
      .find((reason): reason is string => typeof reason === 'string')
    if (
      closeResult.closedTabIds.length === 0 &&
      closeResult.blockedTabIds.includes(activeWebContents.id) &&
      blockedReason === 'beforeunload-required'
    ) {
      const fallbackStartedAtMs = instrumentationNowMs()
      // The fast precheck disarms the pending live-restore token when it
      // detects beforeunload. Re-run the preparation immediately before the
      // dialog-bearing close so a confirmed close remains restorable while a
      // cancelled close still clears the token in the holder.
      const retryOrderedTabIds = namespace.tabStripStore.getSnapshot().ids
      options.beforeClose?.(activeWebContents, {
        orderedTabIds: retryOrderedTabIds,
        tabIndex: retryOrderedTabIds.indexOf(activeWebContents.id),
        phase: 'beforeunload-retry',
      })
      closeResult = await this.requestCloseTabs([activeWebContents], {
        waitForBeforeUnload: true,
        chromePhase: 'wait-for-close',
        nextActiveTab: options.nextActiveTabId ?? undefined,
        cause,
      })
      recordBenchmarkDuration('tabManager.closeActiveTab.beforeUnloadFallback', fallbackStartedAtMs, {
        blockedTabIds: closeResult.blockedTabIds,
        closedTabIds: closeResult.closedTabIds,
        snapshotIdsCount: closeResult.ids?.length ?? closeResult.snapshot?.ids.length ?? null,
        traceId: operationIdFromCause(cause),
      })
    }
    return { activeWebContents, closeResult }
  }

  private async requestCreateActiveTabNow(
    url?: string,
    options: Omit<TabAttachOptions, 'active'> &
      Pick<BrowserShellElectronWebContentsCreateActiveTabOptions, 'cause' | 'expectedRevision'> = {},
  ): Promise<TabManagerCreateActiveTabResult> {
    const startedAtMs = instrumentationNowMs()
    const { cause, expectedRevision, ...attachOptions } = options
    const traceId = operationIdFromCause(cause)
    // Same as open(): a chat created active in a project group knows its
    // project at birth and must boot on that project's runtime.
    const targetUrl = this.resolveNewTabLoadTarget(
      url ?? this.defaultUrl,
      attachOptions.metadata ?? attachOptions.initialObservedState?.metadata,
    )
    // Deferred-load newtab creates may begin at about:blank with the real
    // destination in deferredLoadUrl. The explicit singleton warm-surface
    // keeper is the only routine prewarm source; cold creates still need the
    // destination stamp rather than the placeholder URL.
    const surfaceInstanceUrl = attachOptions.deferredLoadUrl?.trim() || targetUrl
    const nativeMetadata = metadataWithRadiusCoreSurfaceInstance(
      attachOptions.metadata ?? attachOptions.initialObservedState?.metadata,
      surfaceInstanceUrl,
    )
    const initialObservedState = nativeMetadata === attachOptions.initialObservedState?.metadata
      ? attachOptions.initialObservedState
      : {
          ...attachOptions.initialObservedState,
          ...(nativeMetadata !== undefined ? { metadata: nativeMetadata } : {}),
        }
    const useFastInitialHydration =
      attachOptions.group === undefined &&
      attachOptions.pinned !== true
    const activeInitialObservedState = useFastInitialHydration
      ? {
          ...initialObservedState,
          url: initialObservedState?.url ?? targetUrl,
          loading: initialObservedState?.loading ?? true,
          highlighted: true,
          pinned: false,
          groupId: -1,
          ...(nativeMetadata !== undefined ? { metadata: nativeMetadata } : {}),
        }
      : initialObservedState
    const placement = attachOptions.placement ??
      (typeof attachOptions.index === 'number' ? { index: attachOptions.index } : undefined)
    const createOptions: BrowserShellElectronWebContentsCreateActiveTabOptions = {
      url: targetUrl,
      partition: this.partition,
      allowPopups: true,
      allowChromeHistory: this.allowChromeHistory,
      allowChromeSettings: this.allowChromeSettings,
      allowChromeWebUI: this.allowChromeWebUI,
      browserName: this.browserName,
      browserLogo: this.browserLogo,
      webPreferences: radiusContentWebPreferences(),
      preloadPath: window.browserShell.getContentViewKeybindingsPreloadPath?.(),
      initialObservedState: activeInitialObservedState,
      ...(useFastInitialHydration ? { initialHydration: 'identity' as const } : {}),
      ...(nativeMetadata !== undefined ? { metadata: nativeMetadata } : {}),
      cause: cause ?? { source: 'radius', label: 'tab-manager.request-create-active-tab' },
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      snapshotMode: 'deferred',
      deferredSnapshotDelayMs: 80,
    }
    if (attachOptions.opener !== undefined) createOptions.opener = attachOptions.opener
    if (placement !== undefined) createOptions.placement = placement
    if (attachOptions.group !== undefined) createOptions.group = attachOptions.group
    if (attachOptions.pinned !== undefined) createOptions.pinned = attachOptions.pinned
    if (attachOptions.muted !== undefined) createOptions.muted = attachOptions.muted
    if (attachOptions.deferredLoadUrl !== undefined) createOptions.deferredLoadUrl = attachOptions.deferredLoadUrl
    if (attachOptions.deferredLoadDelayMs !== undefined) createOptions.deferredLoadDelayMs = attachOptions.deferredLoadDelayMs
    if (attachOptions.deferredLoadOnlyIfHighlighted !== undefined) {
      createOptions.deferredLoadOnlyIfHighlighted = attachOptions.deferredLoadOnlyIfHighlighted
    }

    recordBenchmarkEvent('tabManager.createActiveTab.nativeRequest.start', {
      snapshotMode: createOptions.snapshotMode,
      tabCountBefore: this.tabs.length,
      targetUrl,
      ...(traceId ? { traceId } : {}),
    })
    const nativeStartedAtMs = instrumentationNowMs()
    const result = await getWebContentsNamespace().createActiveTab(createOptions)
    recordBenchmarkDuration('tabManager.createActiveTab.nativeRequest', nativeStartedAtMs, {
      forkTiming: result.timing,
      idsCount: result.ids?.length ?? result.snapshot?.ids.length ?? null,
      snapshotDeferred: result.snapshotDeferred === true,
      tabId: result.tab.id,
      ...(traceId ? { traceId } : {}),
    })
    const previousActiveHandles = this.tabs.filter(
      (handle) => handle.id !== result.tab.id && handle.highlighted === true,
    )
    if (previousActiveHandles.length > 0) {
      const clearStartedAtMs = instrumentationNowMs()
      const clearedTabIds: number[] = []
      for (const previousActiveHandle of previousActiveHandles) {
        // The native active create already committed the selection. Mirror
        // that accepted state locally; issuing another native highlight write
        // here creates an avoidable observer echo on the mutation hot path.
        this.updateObservedStateInternal(previousActiveHandle, { highlighted: false })
        clearedTabIds.push(previousActiveHandle.id)
      }
      recordBenchmarkDuration('tabManager.createActiveTab.clearPreviousActive', clearStartedAtMs, {
        clearedTabIds,
        previousTabIds: previousActiveHandles.map((handle) => handle.id),
        tabId: result.tab.id,
        ...(traceId ? { traceId } : {}),
      })
    }
    benchmarkTime('tabManager.createActiveTab.attach', () => {
      this.attach(result.tab, {
        ...attachOptions,
        active: true,
        index: typeof result.index === 'number' && result.index >= 0
          ? result.index
          : attachOptions.index,
        placement,
        initialObservedState: activeInitialObservedState,
        ...(nativeMetadata !== undefined ? { metadata: nativeMetadata } : {}),
      })
    }, {
      tabId: result.tab.id,
      ...(traceId ? { traceId } : {}),
    })
    const syncStartedAtMs = instrumentationNowMs()
    // `attach` inserted at the compact native acknowledgement's index. The
    // complete observer snapshot remains the later convergence boundary.
    recordBenchmarkDuration('tabManager.createActiveTab.localOrderSync', syncStartedAtMs, {
      idsCount: result.ids?.length ?? null,
      usedIdDelta: true,
      ...(traceId ? { traceId } : {}),
    })
    recordBenchmarkDuration('tabManager.createActiveTab.dispatcherTotal', startedAtMs, {
      snapshotDeferred: result.snapshotDeferred === true,
      tabCountAfter: this.tabs.length,
      tabId: result.tab.id,
      ...(traceId ? { traceId } : {}),
    })
    return {
      tab: result.tab,
      groupId: result.groupId,
      activeTabId: result.activeTabId,
      acceptedRevision: result.acceptedRevision,
      acceptedLayoutRevision: result.acceptedLayoutRevision,
      snapshot: result.snapshot,
      snapshotDeferred: result.snapshotDeferred,
      ids: result.ids,
      index: result.index,
      timing: result.timing,
    }
  }

  removeWithoutDestroy(wc: WebContentsHandle): WebContentsHandle | null {
    if (!this.detach(wc)) return null
    return wc
  }

  adopt(wc: WebContentsHandle, options: TabAttachOptions = {}): void {
    if (this.subs.has(wc)) return
    this.attach(wc, options)
  }

  batch<T>(operation: () => T): T {
    this.batchDepth += 1
    try {
      return operation()
    } finally {
      this.batchDepth -= 1
      if (this.batchDepth === 0 && this.batchNeedsEmit) {
        this.batchNeedsEmit = false
        this.emit()
      }
    }
  }

  move(wc: WebContentsHandle, to: number): void {
    const from = this.tabs.indexOf(wc)
    if (from < 0) return
    const target = Math.max(0, Math.min(this.tabs.length - 1, Math.floor(to)))
    if (target === from) return
    const result = this.applyNativeTabTransaction({
      label: 'tab-manager.move',
      operations: [{ type: 'moveTabs', tabs: [wc], placement: target }],
    })
    this.foldNativeSnapshotOrder(result.snapshot.ids, [wc])
  }

  reorder(orderedHandles: readonly WebContentsHandle[]): void {
    const orderedSet = new Set(orderedHandles)
    const next = [
      ...orderedHandles.filter((handle) => this.subs.has(handle)),
      ...this.tabs.filter((handle) => !orderedSet.has(handle)),
    ]
    if (
      next.length === this.tabs.length &&
      next.every((handle, index) => handle === this.tabs[index])
    ) {
      return
    }

    if (this.applyContiguousBlockReorder(next)) {
      return
    }

    const current = [...this.tabs]
    const operations: BrowserShellElectronWebContentsTabTransactionOperation[] = []
    for (let targetIndex = 0; targetIndex < next.length; targetIndex += 1) {
      const targetHandle = next[targetIndex]
      if (current[targetIndex] === targetHandle) continue
      const sourceIndex = current.indexOf(targetHandle, targetIndex + 1)
      if (sourceIndex < 0) continue
      operations.push({ type: 'moveTabs', tabs: [targetHandle], placement: targetIndex })
      current.splice(sourceIndex, 1)
      current.splice(targetIndex, 0, targetHandle)
    }
    if (operations.length > 0) {
      const result = this.applyNativeTabTransaction({
        label: 'tab-manager.reorder',
        operations,
      })
      this.foldNativeSnapshotOrder(result.snapshot.ids, next)
      return
    }

    throw new Error('[tab-manager] failed to express requested reorder as native operations')
  }

  private applyContiguousBlockReorder(next: readonly WebContentsHandle[]): boolean {
    const move = findContiguousTabBlockMove(this.tabs, next)
    if (!move) return false

    const targetIndex = next.indexOf(move.handles[0])
    const result = this.applyNativeTabTransaction({
      label: 'tab-manager.reorder-block',
      operations: [{ type: 'moveTabs', tabs: move.handles, placement: targetIndex }],
    })
    this.foldNativeSnapshotOrder(result.snapshot.ids, move.handles)
    return true
  }

  /**
   * Fold one complete authoritative native snapshot without retaining
   * local-only entries. Handle adoption is deliberately outside this method:
   * mutation replies may reorder known handles, but they may not perform a
   * native reread to repair an incomplete local projection.
   */
  foldNativeSnapshotOrder(
    ids: readonly number[],
    knownHandles: readonly WebContentsHandle[] = [],
  ): boolean {
    const nativeIdSet = new Set<number>()
    const duplicateIds = new Set<number>()
    ids.forEach(id => {
      // indexOf previously rejected even the first NaN. Keep that validation
      // while detecting repeated authoritative IDs in one pass.
      if (Number.isNaN(id) || nativeIdSet.has(id)) duplicateIds.add(id)
      nativeIdSet.add(id)
    })
    if (duplicateIds.size > 0) {
      console.error(
        '[tab-manager] rejected authoritative snapshot with duplicate tab ids',
        { duplicateIds: [...duplicateIds] },
      )
      return false
    }

    const handleById = new Map<number, WebContentsHandle>()
    for (const handle of this.tabs) {
      handleById.set(handle.id, handle)
    }
    for (const handle of knownHandles) {
      handleById.set(handle.id, handle)
    }

    const orderedHandles: WebContentsHandle[] = []
    for (const id of ids) {
      const handle = handleById.get(id)
      if (handle) orderedHandles.push(handle)
    }

    this.batch(() => {
      for (const [tabId, timer] of this.pendingDestroyedSnapshotTimers) {
        if (nativeIdSet.has(tabId)) continue
        clearTimeout(timer)
        this.pendingDestroyedSnapshotTimers.delete(tabId)
      }
      for (const handle of [...this.tabs]) {
        if (!nativeIdSet.has(handle.id)) {
          this.detach(handle)
        }
      }
      const next = [...orderedHandles]
      if (
        next.length === this.tabs.length &&
        next.every((handle, index) => handle === this.tabs[index])
      ) {
        return
      }
      this.tabs = next
      this.emit()
    })
    return true
  }

  list(): readonly WebContentsHandle[] {
    return this.tabs
  }

  size(): number {
    return this.tabs.length
  }

  has(wc: WebContentsHandle): boolean {
    return this.subs.has(wc)
  }

  indexOf(wc: WebContentsHandle): number {
    return this.tabs.indexOf(wc)
  }

  observedState(wc: WebContentsHandle): WebContentsObservedState | undefined {
    return this.observedStates.get(wc)
  }

  getSnapshot = (): TabManagerSnapshot => {
    return this.snapshot
  }

  updateObservedState(wc: WebContentsHandle, state: WebContentsObservedState): void {
    if (!this.subs.has(wc)) return
    if (this.updateObservedStateInternal(wc, state)) {
      this.emit()
    }
  }

  /** Fold browser-authoritative snapshot fields into the manager cache. */
  foldNativeSnapshotStates(
    states: readonly (WebContentsObservedState & { id: number })[],
  ): boolean {
    const handlesById = new Map(this.tabs.map((handle) => [handle.id, handle]))
    let changed = false
    for (const state of states) {
      const handle = handlesById.get(state.id)
      if (!handle || !this.subs.has(handle)) continue
      changed = this.updateObservedStateInternal(handle, state) || changed
    }
    if (!changed) return false
    this.emit()
    return true
  }

  private userFacingObservedUrl(wc: WebContentsHandle, rawUrl: string): string {
    const last = this.lastObservedUrls.get(wc)
    if (last?.raw === rawUrl) return last.userFacing
    const userFacing = toUserFacingInternalPageUrl(rawUrl)
    this.lastObservedUrls.set(wc, { raw: rawUrl, userFacing })
    return userFacing
  }

  private updateObservedStateInternal(wc: WebContentsHandle, state: WebContentsObservedState): boolean {
    const current = this.observedStates.get(wc)
    const next = { ...current }
    if (state.url !== undefined) next.url = this.userFacingObservedUrl(wc, state.url)
    if (state.title !== undefined) next.title = state.title
    if (state.materialized !== undefined) next.materialized = state.materialized
    if (state.loading !== undefined) next.loading = state.loading
    if (state.loadProgress !== undefined) next.loadProgress = state.loadProgress
    if (state.canGoBack !== undefined) next.canGoBack = state.canGoBack
    if (state.canGoForward !== undefined) next.canGoForward = state.canGoForward
    if (state.devToolsOpened !== undefined) next.devToolsOpened = state.devToolsOpened
    if (state.ready !== undefined) next.ready = state.ready
    if (state.favicons !== undefined) next.favicons = state.favicons
    if (state.favicon !== undefined) next.favicon = state.favicon
    if (state.browserTabId !== undefined) next.browserTabId = state.browserTabId
    if (state.openerTabId !== undefined) next.openerTabId = state.openerTabId
    if (state.browserWindowId !== undefined) next.browserWindowId = state.browserWindowId
    if (state.pinned !== undefined) next.pinned = state.pinned
    if (state.highlighted !== undefined) next.highlighted = state.highlighted
    if (state.groupId !== undefined) next.groupId = state.groupId
    if (state.frozen !== undefined) next.frozen = state.frozen
    if (state.discarded !== undefined) next.discarded = state.discarded
    if (state.needsAttention !== undefined) next.needsAttention = state.needsAttention
    if (state.autoDiscardable !== undefined) next.autoDiscardable = state.autoDiscardable
    if (state.audible !== undefined) next.audible = state.audible
    if (state.muted !== undefined) next.muted = state.muted
    if (state.mediaCapture !== undefined) next.mediaCapture = state.mediaCapture
    if (Object.prototype.hasOwnProperty.call(state, 'metadata')) {
      if (state.metadata !== undefined) {
        next.metadata = state.metadata
      } else {
        delete next.metadata
      }
    }
    if (state.topEdgeColor !== undefined) {
      next.topEdgeColor = typeof state.topEdgeColor === 'string' ? state.topEdgeColor : null
    }
    if (observedStatesEqual(current, next)) return false
    this.observedStates.set(wc, next)
    return true
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  onTabAdded(listener: TabListener): () => void {
    this.tabAddedListeners.add(listener)
    return () => {
      this.tabAddedListeners.delete(listener)
    }
  }

  onTabRemoved(listener: TabListener): () => void {
    this.tabRemovedListeners.add(listener)
    return () => {
      this.tabRemovedListeners.delete(listener)
    }
  }

  setPopupOpenHandler(handler: PopupOpenHandler | null): void {
    this.popupOpenHandler = handler
  }

  private async refreshExtensionPageFavicon(wc: WebContentsHandle): Promise<void> {
    if (!this.subs.has(wc)) return
    const extensionId = extensionIdFromChromeExtensionUrl(wc.url)
    if (!extensionId) return

    const typed = wc as WebContentsHandle & {
      readonly favicons?: readonly unknown[]
      readonly favicon?: unknown
    }
    const currentFavicons = normalizeFavicons(
      this.observedStates.get(wc)?.favicons ?? typed.favicons,
      this.observedStates.get(wc)?.favicon ?? typed.favicon,
    )
    if (currentFavicons.length > 0) return

    const iconUrl = await resolveExtensionPageFavicon(extensionId)
    if (!iconUrl || !this.subs.has(wc)) return
    if (extensionIdFromChromeExtensionUrl(wc.url) !== extensionId) return

    const latestFavicons = normalizeFavicons(
      this.observedStates.get(wc)?.favicons ?? typed.favicons,
      this.observedStates.get(wc)?.favicon ?? typed.favicon,
    )
    if (latestFavicons.length > 0) return

    if (!this.updateObservedStateInternal(wc, {
      favicons: [iconUrl],
      favicon: iconUrl,
    })) {
      return
    }
    this.emit()
  }

  private attach(wc: WebContentsHandle, options: TabAttachOptions = {}): void {
    if (!this.connected || this.subs.has(wc)) return
    const attachStartedAtMs = instrumentationNowMs()
    const alreadyTracked = this.tabs.includes(wc)
    const indexedInsert = typeof options.index === 'number' && Number.isFinite(options.index)
      ? Math.max(0, Math.min(this.tabs.length, Math.floor(options.index)))
      : this.tabs.length
    const insertIndex = localPlacementIndex(options.placement, this.tabs, indexedInsert)
    if (!alreadyTracked) this.tabs.splice(insertIndex, 0, wc)
    const shouldReadInitialObservedState = options.initialObservedState === undefined &&
      options.seedFromNative !== false
    const initialObservedStateStartedAtMs = instrumentationNowMs()
    const initialObservedState = options.initialObservedState ??
      (shouldReadInitialObservedState ? readInitialObservedState(wc) : undefined)
    if (shouldReadInitialObservedState) {
      recordBenchmarkDuration('tabManager.attach.readInitialObservedState', initialObservedStateStartedAtMs, {
        tabCount: this.tabs.length,
        webContentsId: wc.id,
      })
    }
    if (initialObservedState) {
      this.updateObservedStateInternal(wc, initialObservedState)
    }

    const cleanups: Array<() => void> = []
    const passwordCapable = wc as PasswordPromptCapableWebContents
    const passwordSetupStartedAtMs = instrumentationNowMs()
    void passwordCapable.passwords?.setSavePromptEnabled?.(false).catch((error) => {
      console.warn('[tab-manager] failed to disable built-in password save prompt', error)
    })
    const unsubscribePasswordSaveRequest = passwordCapable.passwords?.onSaveRequest?.((event) => {
      event.preventDefault?.()
      window.dispatchEvent(new CustomEvent<BrowserPasswordSavePromptRequest>(
        BROWSER_PASSWORD_SAVE_REQUEST_EVENT,
        {
          detail: {
            id: randomRequestId(`password-save:${wc.id}`),
            webContents: wc,
            origin: event.origin,
            username: event.username,
            isUpdate: event.isUpdate,
            existingId: event.existingId,
            resolve: (decision) => {
              event.resolve?.(decision)
            },
          },
        },
      ))
    })
    if (unsubscribePasswordSaveRequest) cleanups.push(unsubscribePasswordSaveRequest)
    recordBenchmarkDuration('tabManager.attach.passwordSetup', passwordSetupStartedAtMs, {
      hasPasswordApi: Boolean(passwordCapable.passwords),
      tabCount: this.tabs.length,
      webContentsId: wc.id,
    })
    const radiusCoreBridgeStartedAtMs = instrumentationNowMs()
    cleanups.push(installRadiusCoreSurfaceHostApiBridge(
      wc as Parameters<typeof installRadiusCoreSurfaceHostApiBridge>[0],
    ))
    recordBenchmarkDuration('tabManager.attach.radiusCoreBridge', radiusCoreBridgeStartedAtMs, {
      tabCount: this.tabs.length,
      webContentsId: wc.id,
    })

    const recordWebContentsLifecycleEvent = (name: string, event?: Event): void => {
      const typedEvent = event as (Event & {
        url?: string
        errorCode?: number
        errorDescription?: string
        validatedURL?: string
        detail?: {
          url?: string
          errorCode?: number
          errorDescription?: string
          validatedURL?: string
        }
      }) | undefined
      const observed = wc as WebContentsObservedState
      recordBenchmarkEvent(`tabManager.webContents.lifecycle.${name}`, {
        canGoBack: Boolean(observed.canGoBack),
        canGoForward: Boolean(observed.canGoForward),
        errorCode: typedEvent?.errorCode ?? typedEvent?.detail?.errorCode ?? null,
        eventType: event?.type ?? name,
        isDestroyed: wc.isDestroyed,
        loading: Boolean(observed.loading),
        loadProgress: typeof observed.loadProgress === 'number' ? observed.loadProgress : null,
        tabCount: this.tabs.length,
        titleLength: observed.title?.length ?? 0,
        url: typedEvent?.url ?? typedEvent?.detail?.url ?? observed.url ?? wc.url ?? '',
        validatedURL: typedEvent?.validatedURL ?? typedEvent?.detail?.validatedURL ?? null,
        webContentsId: wc.id,
      })
    }
    const emit = (event?: Event) => {
      recordWebContentsLifecycleEvent(event?.type ?? 'emit', event)
      this.emitSoon()
    }
    const refreshChromeWebStoreBranding = () => {
      void applyChromeWebStoreBranding(wc).catch((error) => {
        console.warn('[tab-manager] failed to apply Chrome Web Store branding', error)
      })
    }
    const refreshExtensionPageFavicon = () => {
      void this.refreshExtensionPageFavicon(wc).catch((error) => {
        console.warn('[tab-manager] failed to resolve extension page favicon', error)
      })
    }
    const onFaviconUpdated = (event: Event) => {
      recordWebContentsLifecycleEvent('page-favicon-updated', event)
      const favicons = getEventFavicons(event)
      let changed = false
      if (favicons) {
        for (const favicon of favicons) {
          void refreshFaviconDataUri(favicon, wc)
        }
        changed = this.updateObservedStateInternal(wc, {
          favicons,
          favicon: favicons[0],
        })
      }
      if (changed) this.emitSoon()
      if (!favicons) refreshExtensionPageFavicon()
    }
    const requestContentViewHtmlFullscreen = (fullscreen: boolean) => {
      const reportFailure = (error: unknown) => {
        console.warn('[tab-manager] failed to sync contentview HTML fullscreen', error)
      }
      try {
        void requestContentViewHtmlFullscreenSync({
          webContentsId: wc.id,
          fullscreen,
          source: 'webcontents-event',
        }).catch(reportFailure)
      } catch (error) {
        reportFailure(error)
      }
    }
    const onDestroyed = () => {
      recordBenchmarkEvent('closeActiveTab.webContentsDestroyed', {
        compactClosePending: this.compactNativeCloseTabIds.has(wc.id),
        managerTabIds: this.tabs.map((handle) => handle.id),
        webContentsId: wc.id,
      })
      const currentIndex = this.tabs.indexOf(wc)
      const previousObservedState = this.observedStates.get(wc)
      if (currentIndex >= 0) {
        try {
          const replacement = getWebContentsNamespace().fromIds([wc.id], {
            adopt: true,
            assumeInCurrentWindow: true,
            hydrate: false,
            rebindEventClient: true,
            initialHydration: 'none',
            ...(previousObservedState
              ? { initialObservedStates: new Map([[wc.id, previousObservedState]]) }
              : {}),
          })[0] as WebContentsHandle | undefined
          if (replacement && replacement !== wc && !replacement.isDestroyed) {
            // Electron's renderer wrapper is non-owning. Its `destroyed`
            // event can mean that only the wrapper was retired while the
            // Chromium TabModel/WebContents remains live. Replace the handle
            // atomically so React never observes a live native tab without a
            // handle and therefore never unmounts its reusable contentview.
            this.detach(wc, { notifySnapshot: false })
            this.attach(replacement, {
              index: currentIndex,
              initialObservedState: previousObservedState,
              seedFromNative: false,
              notifySnapshot: false,
            })
            // The visible tab/contentview already points at this native id.
            // Publishing wrapper identity alone would rerender the whole tab
            // projection roughly 50 ms after every close. Keep the refreshed
            // manager snapshot silent; the next meaningful observed-state or
            // native projection change will publish it normally.
            recordBenchmarkEvent('closeActiveTab.webContentsWrapperReplaced', {
              tabCount: this.tabs.length,
              webContentsId: wc.id,
            })
            return
          }
        } catch (error) {
          console.warn('[tab-manager] failed to replace destroyed non-owning WebContents wrapper', error)
        }
      }
      requestContentViewHtmlFullscreen(false)
      const compactClosePending = this.compactNativeCloseTabIds.has(wc.id)
      const detached = this.detach(wc, { notifySnapshot: false })
      if (!detached || compactClosePending) return

      // Main-process Cmd+W mutates Chromium before its compact committed
      // event reaches the renderer. Publishing destruction immediately gives
      // React one frame where the old active leaf has no handle, which
      // unmounts the reusable contentview. Give the compact delta one task to
      // cancel this fallback; truly uncoordinated destruction still emits.
      const existingTimer = this.pendingDestroyedSnapshotTimers.get(wc.id)
      if (existingTimer !== undefined) clearTimeout(existingTimer)
      const timer = setTimeout(() => {
        this.pendingDestroyedSnapshotTimers.delete(wc.id)
        this.emit()
      }, 32)
      this.pendingDestroyedSnapshotTimers.set(wc.id, timer)
    }
    const onEnterHtmlFullScreen = () => {
      requestContentViewHtmlFullscreen(true)
    }
    const onLeaveHtmlFullScreen = () => {
      requestContentViewHtmlFullscreen(false)
    }
    const onWillNavigate = (event: Event) => {
      recordWebContentsLifecycleEvent('will-navigate', event)
      const typedEvent = event as Event & {
        url?: string
        detail?: { url?: string }
        preventDefault?: () => void
      }
      const rawUrl = typedEvent.url ?? typedEvent.detail?.url ?? ''
      if (!rawUrl) return
      const targetUrl = this.resolveLoadTarget(rawUrl)
      if (targetUrl === rawUrl) return
      typedEvent.preventDefault?.()
      wc.loadURL(targetUrl)
    }
    const onNewWindow = (event: Event) => {
      const popupEvent = event as Event & {
        url?: unknown
        disposition?: unknown
        targetWebContentsId?: unknown
        windowFeatures?: unknown
      }
      const url = typeof popupEvent.url === 'string' ? popupEvent.url : ''
      const targetUrl = url ? this.resolveLoadTarget(url) : ''
      const disposition = typeof popupEvent.disposition === 'string'
        ? popupEvent.disposition
        : 'other'
      const targetWebContentsId = Number(popupEvent.targetWebContentsId)
      const windowFeatures = popupWindowFeaturesFromEvent(popupEvent.windowFeatures)
      // Chromium already resolved window features and user modifiers. A login
      // URL alone must never turn a foreground/background tab into a popup.
      const shouldOpenAsPagePopup = disposition === 'popup'
      const shouldOpenInNewWindow = disposition === 'new-window'
      if (
        (shouldOpenAsPagePopup || shouldOpenInNewWindow) &&
        Number.isInteger(targetWebContentsId) &&
        targetWebContentsId > 0
      ) {
        const presentation = shouldOpenAsPagePopup ? 'page-popup' : 'browser-window'
        void window.browserShell.openPagePopupWindow({
          presentation,
          webContentsId: targetWebContentsId,
          sourceTabId: wc.id,
          url: targetUrl || url,
          windowFeatures,
        }).catch((error) => {
          console.warn('[browser-shell] failed to open standalone window', error)
        })
        return
      }
      const namespace = getWebContentsNamespace()
      const opened = Number.isInteger(targetWebContentsId) && targetWebContentsId > 0
        ? namespace.fromId(targetWebContentsId, {
          adopt: true,
        })
        : null
      if (opened && targetUrl && targetUrl !== url) {
        opened.loadURL?.(targetUrl)
      }
      if (!opened) {
        console.error('[tab-manager] native new-window target could not be adopted', {
          disposition,
          sourceWebContentsId: wc.id,
          targetWebContentsId,
          url: targetUrl || url,
        })
        return
      }
      // The fork has already committed placement and membership. In particular,
      // an omnibox new-tab search appends without inheriting the source group,
      // whereas a page-created child may belong directly after its opener.
      // Publish that authoritative order before the popup handler lays out tabs.
      const nativeSnapshot = namespace.getCurrentWindowSnapshot(opened)
      const nativeIndex = nativeSnapshot.ids.indexOf(opened.id)
      if (nativeIndex < 0) {
        console.error('[tab-manager] native new-window target left its window before adoption', {
          sourceWebContentsId: wc.id,
          targetWebContentsId: opened.id,
        })
        return
      }
      this.batch(() => {
        this.adopt(opened, { index: nativeIndex })
        this.foldNativeSnapshotOrder(nativeSnapshot.ids, [opened])
      })
      this.popupOpenHandler?.({
        source: wc,
        webContents: opened,
        url: targetUrl || url,
        disposition,
      })
    }
    const onPromptRequest = (event: Event) => {
      const prompt = event as PromptRequestEvent
      const payload = (prompt.payload && typeof prompt.payload === 'object')
        ? prompt.payload as Record<string, unknown>
        : {}
      if (respondToFileDialogPrompt(prompt, payload)) {
        return
      }
      if (respondToDownloadWarningPrompt(prompt, payload)) {
        return
      }
      if (prompt.kind === 'pwa-install') {
        const manifest = (payload.manifest && typeof payload.manifest === 'object')
          ? payload.manifest as Record<string, unknown>
          : {}
        const startUrl = stringFromPayload(manifest, 'startUrl') || wc.url || ''
        const browserSurface = browserSurfaceFromPayload(payload)
        void window.browserShell
          .confirmInstallPwa({
            browserSurface,
            manifestId: stringFromPayload(manifest, 'manifestId'),
            name: stringFromPayload(manifest, 'name'),
            scope: stringFromPayload(manifest, 'scope'),
            startUrl,
            url: startUrl,
          })
          .then(async (decision) => {
            if (!decision?.install) {
              await prompt.respond?.({ install: false })
              return
            }
            await prompt.respond?.({ install: true })
            if (!decision.openAfterInstall || !startUrl) return
            const installed = await findPwaLaunchTarget(wc, startUrl)
            if (installed) {
              await window.browserShell.openPwaAppWindow(
                appWindowRequest(installed, startUrl),
              )
            }
          })
          .catch((error) => {
            console.warn('[tab-manager] failed to handle PWA install prompt', error)
            void prompt.respond?.({ install: false })
          })
        return
      }
      if (prompt.kind === 'extension-install') {
        void window.browserShell
          .confirmInstallExtension({
            browserSurface: browserSurfaceFromPayload(payload),
            extensionId: stringFromPayload(payload, 'extensionId') || '',
            iconUrl: stringFromPayload(payload, 'iconUrl'),
            name: stringFromPayload(payload, 'name'),
            sourceOrigin: stringFromPayload(payload, 'sourceOrigin'),
            warnings: stringArrayFromPayload(payload, 'warnings'),
          })
          .then((decision) => {
            return prompt.respond?.({ install: decision?.install === true })
          })
          .catch((error) => {
            console.warn('[tab-manager] failed to handle extension install prompt', error)
            void prompt.respond?.({ install: false })
          })
        return
      }
      if (respondToBrowserSurfacePrompt(prompt, {
        ownerTabId: wc.id,
        ...legacyJavaScriptDialogContext(wc.id),
      })) {
        return
      }
      if (prompt.kind !== 'nav-pwa-launch') return
      const url = typeof payload.url === 'string' ? payload.url : ''
      if (!url) {
        void prompt.respond?.({ openIn: 'tab' })
        return
      }
      const request = {
        appId: typeof payload.appId === 'string' ? payload.appId : '',
        backgroundColor: typeof payload.backgroundColor === 'string' ? payload.backgroundColor : undefined,
        manifestId: typeof payload.manifestId === 'string' ? payload.manifestId : undefined,
        name: typeof payload.name === 'string' ? payload.name : undefined,
        scope: typeof payload.scope === 'string' ? payload.scope : undefined,
        themeColor: typeof payload.themeColor === 'string' ? payload.themeColor : undefined,
        url,
      }
      const confirmRequest = {
        ...request,
        browserSurface: browserSurfaceFromPayload(payload),
      }
      void window.browserShell
        .confirmOpenPwaAppWindow(confirmRequest)
        .then((decision) => {
          if (decision?.openIn !== 'pwa') {
            return { opened: false }
          }
          return window.browserShell.openPwaAppWindow(request)
        })
        .then((result) => {
          return prompt.respond?.({ openIn: result?.opened ? 'pwa' : 'tab' })
        })
        .catch((error) => {
          console.warn('[tab-manager] failed to open PWA app window', error)
          void prompt.respond?.({ openIn: 'tab' })
        })
    }

    const listenerSetupStartedAtMs = instrumentationNowMs()
    const onSelectionTranslated = (event: Event) => showSelectionTranslationResult(event, wc.id)
    const clearSelectionTranslation = () => forgetSelectionTranslation(wc.id)
    wc.addEventListener('will-navigate', clearSelectionTranslation)
    wc.addEventListener('destroyed', clearSelectionTranslation)
    wc.addEventListener('page-title-updated', emit)
    wc.addEventListener('page-title-updated', refreshExtensionPageFavicon)
    wc.addEventListener('page-favicon-updated', onFaviconUpdated)
    wc.addEventListener('will-navigate', onWillNavigate)
    wc.addEventListener('did-navigate', emit)
    wc.addEventListener('did-navigate', refreshChromeWebStoreBranding)
    wc.addEventListener('did-navigate', refreshExtensionPageFavicon)
    wc.addEventListener('did-navigate-in-page', emit)
    wc.addEventListener('did-navigate-in-page', refreshChromeWebStoreBranding)
    wc.addEventListener('did-fail-load', emit)
    wc.addEventListener('loading-state-changed', emit)
    wc.addEventListener('loading-state-changed', refreshChromeWebStoreBranding)
    wc.addEventListener('loading-state-changed', refreshExtensionPageFavicon)
    wc.addEventListener('new-window', onNewWindow)
    wc.addEventListener('prompt-request', onPromptRequest)
    wc.addEventListener('selection-translated', onSelectionTranslated)
    wc.addEventListener('enter-html-full-screen', onEnterHtmlFullScreen)
    wc.addEventListener('leave-html-full-screen', onLeaveHtmlFullScreen)
    wc.addEventListener('destroyed', onDestroyed)
    refreshChromeWebStoreBranding()
    refreshExtensionPageFavicon()
    cleanups.push(
      clearSelectionTranslation,
      () => wc.removeEventListener('will-navigate', clearSelectionTranslation),
      () => wc.removeEventListener('destroyed', clearSelectionTranslation),
      () => wc.removeEventListener('page-title-updated', emit),
      () => wc.removeEventListener('page-title-updated', refreshExtensionPageFavicon),
      () => wc.removeEventListener('page-favicon-updated', onFaviconUpdated),
      () => wc.removeEventListener('will-navigate', onWillNavigate),
      () => wc.removeEventListener('did-navigate', emit),
      () => wc.removeEventListener('did-navigate', refreshChromeWebStoreBranding),
      () => wc.removeEventListener('did-navigate', refreshExtensionPageFavicon),
      () => wc.removeEventListener('did-navigate-in-page', emit),
      () => wc.removeEventListener('did-navigate-in-page', refreshChromeWebStoreBranding),
      () => wc.removeEventListener('did-fail-load', emit),
      () => wc.removeEventListener('loading-state-changed', emit),
      () => wc.removeEventListener('loading-state-changed', refreshChromeWebStoreBranding),
      () => wc.removeEventListener('loading-state-changed', refreshExtensionPageFavicon),
      () => wc.removeEventListener('new-window', onNewWindow),
      () => wc.removeEventListener('prompt-request', onPromptRequest),
      () => wc.removeEventListener('selection-translated', onSelectionTranslated),
      () => wc.removeEventListener('enter-html-full-screen', onEnterHtmlFullScreen),
      () => wc.removeEventListener('leave-html-full-screen', onLeaveHtmlFullScreen),
      () => wc.removeEventListener('destroyed', onDestroyed),
    )
    recordBenchmarkDuration('tabManager.attach.eventListeners', listenerSetupStartedAtMs, {
      cleanupCount: cleanups.length,
      tabCount: this.tabs.length,
      webContentsId: wc.id,
    })

    const observeStateStartedAtMs = instrumentationNowMs()
    cleanups.push(
      wc.observeState((state) => {
        if (!this.updateObservedStateInternal(wc, state)) return
        emit()
      }),
    )
    recordBenchmarkDuration('tabManager.attach.observeState', observeStateStartedAtMs, {
      cleanupCount: cleanups.length,
      tabCount: this.tabs.length,
      webContentsId: wc.id,
    })

    this.subs.set(wc, { cleanups })
    for (const listener of alreadyTracked ? [] : this.tabAddedListeners) {
      try {
        listener(wc)
      } catch (error) {
        console.error('[tab-manager] tabAdded listener threw', error)
      }
    }
    if (options.notifySnapshot === false) {
      this.snapshot = {
        tabs: [...this.tabs],
        observedStates: new Map(this.observedStates),
      }
    } else {
      this.emitSoon()
    }
    recordBenchmarkDuration('tabManager.attach.total', attachStartedAtMs, {
      cleanupCount: cleanups.length,
      initialObservedState: Boolean(initialObservedState),
      seedFromNative: options.seedFromNative !== false,
      tabCount: this.tabs.length,
      webContentsId: wc.id,
    })
  }

  private detach(
    wc: WebContentsHandle,
    options: { notifySnapshot?: boolean } = {},
  ): boolean {
    const detachStartedAtMs = instrumentationNowMs()
    const sub = this.subs.get(wc)
    if (!sub) return false

    const cleanupStartedAtMs = instrumentationNowMs()
    for (const cleanup of sub.cleanups) {
      try {
        cleanup()
      } catch {
        // Best-effort cleanup.
      }
    }
    recordBenchmarkDuration('tabManager.detach.cleanups', cleanupStartedAtMs, {
      cleanupCount: sub.cleanups.length,
      tabCount: this.tabs.length,
      webContentsId: wc.id,
    })
    this.subs.delete(wc)
    this.observedStates.delete(wc)

    const removeStartedAtMs = instrumentationNowMs()
    const index = this.tabs.indexOf(wc)
    if (index >= 0) this.tabs.splice(index, 1)
    recordBenchmarkDuration('tabManager.detach.localRemove', removeStartedAtMs, {
      index,
      tabCount: this.tabs.length,
      webContentsId: wc.id,
    })

    const listenersStartedAtMs = instrumentationNowMs()
    for (const listener of this.tabRemovedListeners) {
      try {
        listener(wc)
      } catch (error) {
        console.error('[tab-manager] tabRemoved listener threw', error)
      }
    }
    recordBenchmarkDuration('tabManager.detach.tabRemovedListeners', listenersStartedAtMs, {
      listenerCount: this.tabRemovedListeners.size,
      tabCount: this.tabs.length,
      webContentsId: wc.id,
    })
    if (options.notifySnapshot === false) {
      this.snapshot = {
        tabs: [...this.tabs],
        observedStates: new Map(this.observedStates),
      }
    } else {
      this.emitSoon()
    }
    recordBenchmarkDuration('tabManager.detach.total', detachStartedAtMs, {
      cleanupCount: sub.cleanups.length,
      tabCount: this.tabs.length,
      webContentsId: wc.id,
    })
    return true
  }

  private emit(): void {
    if (!this.connected) return
    if (this.batchDepth > 0) {
      this.batchNeedsEmit = true
      return
    }
    this.emitScheduled = false
    this.snapshot = {
      tabs: [...this.tabs],
      observedStates: new Map(this.observedStates),
    }
    for (const listener of this.listeners) {
      try {
        listener()
      } catch (error) {
        // Electron's console-message transport stringifies Error objects and
        // otherwise drops the frames needed to diagnose subscriber recursion.
        console.error('[tab-manager] subscribe listener threw', error instanceof Error ? error.stack ?? error.message : String(error))
      }
    }
    if (this.onChangeOpt) {
      try {
        this.onChangeOpt(this.tabs)
      } catch (error) {
        console.error('[tab-manager] onChange threw', error instanceof Error ? error.stack ?? error.message : String(error))
      }
    }
  }

  private emitSoon(): void {
    if (!this.connected || this.emitScheduled) return
    this.emitScheduled = true
    scheduleManagerSnapshotEmit(() => {
      if (!this.emitScheduled) return
      this.emit()
    })
  }
}

type RendererTabManagerRecord = {
  allowChromeHistory: boolean
  allowChromeSettings: boolean
  allowChromeWebUI: boolean
  browserLogo?: string
  browserName?: string
  manager: TabManager
  partition?: string
}

let rendererTabManagerRecord: RendererTabManagerRecord | null = null

/**
 * One manager for this renderer window and profile partition. Configuration
 * changes intentionally replace the manager, matching the previous hook-local
 * behavior; ordinary React remounts retain the browser service identity.
 */
export function getRendererTabManager(options: TabManagerOptions = {}): TabManager {
  const config = {
    allowChromeHistory: options.allowChromeHistory !== false,
    allowChromeSettings: options.allowChromeSettings !== false,
    allowChromeWebUI: options.allowChromeWebUI !== false,
    browserLogo: options.browserLogo,
    browserName: options.browserName,
    partition: options.partition,
  }
  const current = rendererTabManagerRecord
  if (
    !current ||
    current.partition !== config.partition ||
    current.allowChromeHistory !== config.allowChromeHistory ||
    current.allowChromeSettings !== config.allowChromeSettings ||
    current.allowChromeWebUI !== config.allowChromeWebUI ||
    current.browserLogo !== config.browserLogo ||
    current.browserName !== config.browserName
  ) {
    const manager = new TabManager(options)
    rendererTabManagerRecord = { ...config, manager }
    return manager
  }

  if (options.defaultUrl !== undefined) current.manager.setDefaultUrl(options.defaultUrl)
  current.manager.setChangeHandler(options.onChange)
  current.manager.setNativeTransactionAcceptedHandler(options.onNativeTransactionAccepted)
  return current.manager
}
