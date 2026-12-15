import { BrowserWindow, ipcMain } from 'electron'
import { MAX_ACTION_CATALOG_SIZE } from '@shared/actions/contracts'
import { parseOmnibarSubactionRequest } from './omnibar-native-payload'
import { getNativeOmnibarOverlayBridge } from '@main/features/navigation/native-omnibar-overlay-bridge'
import { createOmnibarPresentationController } from '@main/features/navigation/omnibar-presentation-controller'
import { getNativeBrowserShellBridge } from '@main/features/native-shell/native-browser-shell-bridge'
import { getNativeBrowserShellIdForWebContents } from '@main/features/native-shell/native-browser-shell'
import {
  enterNativeBrowserSurface,
  leaveNativeBrowserSurface,
} from '@main/features/browser-surfaces/native-surface-coordinator'
import {
  getNativeAppearance,
  getNativeAppearanceForWindow,
  type NativeAppearance,
} from '@main/lib/native-appearance'
import {
  OMNIBAR_OVERLAY_AVAILABILITY_CHANNEL,
  OMNIBAR_OVERLAY_HIDE_CHANNEL,
  OMNIBAR_OVERLAY_INPUT_EVENT,
  OMNIBAR_OVERLAY_NATIVE_DIAGNOSTICS_FOR_TEST_CHANNEL,
  OMNIBAR_OVERLAY_NATIVE_REPLACE_TEXT_FOR_TEST_CHANNEL,
  OMNIBAR_OVERLAY_SHOW_CHANNEL,
  OMNIBAR_OVERLAY_UPDATE_CHANNEL,
  type OmnibarOverlayHideRequest,
  type OmnibarOverlayInputEvent,
  type NativeOmnibarDiagnostics,
  type OmnibarOverlayScope,
  type OmnibarOverlaySelection,
  type OmnibarOverlayUpdateRequest,
  type OmnibarOverlayShowRequest,
  type OmnibarOverlayShowResponse,
} from '@shared/omnibar-overlay/contracts'

const MAX_OMNIBAR_SUGGESTION_ROWS = 8

type ActiveOmnibarPresenter =
  | { kind: 'objective-c'; ownerId: number }
  | { kind: 'swift'; shellId: string; ownerId: number }

type WindowOmnibarPresenter = {
  show(window: BrowserWindow | null, request: OmnibarOverlayShowRequest, input: (event: OmnibarOverlayInputEvent) => void): Promise<OmnibarOverlayShowResponse>
  update(window: BrowserWindow | null, request: OmnibarOverlayUpdateRequest): Promise<boolean>
  hide(window: BrowserWindow | null, request: OmnibarOverlayHideRequest): boolean
}
let windowPresenter: WindowOmnibarPresenter | undefined

/** Main and IPC adapters share presentation; Chromium queries never need IPC. */
export function mainOmnibarPresenter(window: BrowserWindow) {
  const requirePresenter = () => {
    if (!windowPresenter) throw Error('Native omnibar presenter is not initialized')
    return windowPresenter
  }
  return {
    show: (request: OmnibarOverlayShowRequest, input: (event: OmnibarOverlayInputEvent) => void) =>
      requirePresenter().show(window, request, input),
    update: (request: OmnibarOverlayUpdateRequest) => requirePresenter().update(window, request),
    hide: (promptId: string) => { requirePresenter().hide(window, { promptId }) },
  }
}

function swiftOmnibarEnabled(): boolean {
  const value = process.env.RADIUS_SWIFT_OMNIBAR?.trim().toLowerCase()
  return value !== '0' && value !== 'false'
}

function sanitizeScope(rawScope: unknown): OmnibarOverlayScope | null {
  if (!rawScope || typeof rawScope !== 'object') return null
  const scope = rawScope as Partial<OmnibarOverlayScope>
  const keyword = typeof scope.keyword === 'string' ? scope.keyword.trim() : ''
  const label = typeof scope.label === 'string' ? scope.label.trim() : ''
  if (!keyword || !label) return null
  const placeholder =
    typeof scope.placeholder === 'string' && scope.placeholder.trim().length > 0
      ? scope.placeholder.trim()
      : undefined
  return {
    keyword,
    label,
    ...(placeholder ? { placeholder } : {}),
  }
}

function sanitizeSelection(rawSelection: unknown): OmnibarOverlaySelection | null {
  if (!rawSelection || typeof rawSelection !== 'object') return null
  const selection = rawSelection as Partial<OmnibarOverlaySelection>
  const rawLine = selection.line
  if (typeof rawLine !== 'number' || !Number.isInteger(rawLine) || rawLine < 0) {
    return null
  }
  const rawState = selection.state
  const state =
    rawState === 'keyword' || rawState === 'action'
      ? rawState
      : 'normal'
  const actionIndex =
    typeof selection.actionIndex === 'number' &&
    Number.isInteger(selection.actionIndex) &&
    selection.actionIndex >= 0
      ? selection.actionIndex
      : undefined
  const matchId =
    typeof selection.matchId === 'string' && selection.matchId.length > 0
      ? selection.matchId
      : undefined
  return {
    line: rawLine,
    state,
    ...(actionIndex !== undefined ? { actionIndex } : {}),
    ...(matchId ? { matchId } : {}),
  }
}

function sanitizeDefaultIndex(rawDefaultIndex: unknown): number | null {
  if (
    typeof rawDefaultIndex !== 'number' ||
    !Number.isInteger(rawDefaultIndex) ||
    rawDefaultIndex < 0
  ) {
    return null
  }
  return rawDefaultIndex
}

function hasUsableLegacyAnchorRect(request: OmnibarOverlayShowRequest): boolean {
  const anchor = request?.anchorRect
  return Boolean(
    anchor &&
    Number.isFinite(anchor.x) &&
    Number.isFinite(anchor.y) &&
    Number.isFinite(anchor.width) &&
    anchor.width > 0 &&
    Number.isFinite(anchor.height) &&
    anchor.height > 0
  )
}

function sanitizeRequest(
  request: OmnibarOverlayShowRequest,
  maxAnchorWidth = 4096,
  appearance: NativeAppearance = getNativeAppearance(),
): OmnibarOverlayShowRequest {
  const anchor = request?.anchorRect
  const targetTabId = Number(request?.targetTabId)
  const sourceNativeLayoutRevision = Number(request?.sourceNativeLayoutRevision)
  const targetCellId = request?.targetCellId === null
    ? null
    : typeof request?.targetCellId === 'string' && request.targetCellId.trim().length > 0
      ? request.targetCellId.slice(0, 256)
      : undefined
  const maxWidth = Number.isFinite(maxAnchorWidth)
    ? Math.max(320, Math.round(maxAnchorWidth))
    : 4096
  return {
    promptId: String(request?.promptId ?? ''),
    ...(Number.isInteger(targetTabId) && targetTabId > 0 ? { targetTabId } : {}),
    ...(targetCellId !== undefined ? { targetCellId } : {}),
    ...(Number.isInteger(sourceNativeLayoutRevision) && sourceNativeLayoutRevision >= 0
      ? { sourceNativeLayoutRevision }
      : {}),
    initialValue: String(request?.initialValue ?? ''),
    selectInitialText: request?.selectInitialText === false ? false : true,
    initialSelectionStart:
      typeof request?.initialSelectionStart === 'number' &&
      Number.isFinite(request.initialSelectionStart)
        ? Math.max(0, Math.round(request.initialSelectionStart))
        : undefined,
    placeholder:
      typeof request?.placeholder === 'string' && request.placeholder.length > 0
        ? request.placeholder
        : 'Search or enter URL',
    accentColor:
      typeof request?.accentColor === 'string' && request.accentColor.length > 0
        ? request.accentColor
        : undefined,
    appearance,
    scope: sanitizeScope(request?.scope),
    suggestions: Array.isArray(request?.suggestions)
      ? request.suggestions.slice(0, MAX_OMNIBAR_SUGGESTION_ROWS)
      : [],
    defaultActions: Array.isArray(request?.defaultActions)
      ? request.defaultActions.slice(0, MAX_OMNIBAR_SUGGESTION_ROWS)
      : undefined,
    actions: Array.isArray(request?.actions) ? request.actions.slice(0, MAX_ACTION_CATALOG_SIZE) : undefined,
    siteSearch: request?.siteSearch,
    actionsTabEnabled: request?.actionsTabEnabled === true,
    initialActionsMode: request?.initialActionsMode === true,
    initialSubaction: request?.initialSubaction && typeof request.initialSubaction.id === 'string'
      && typeof request.initialSubaction.label === 'string' ? {
        id: request.initialSubaction.id.slice(0, 256),
        label: request.initialSubaction.label.slice(0, 100),
        placeholder: typeof request.initialSubaction.placeholder === 'string'
          ? request.initialSubaction.placeholder.slice(0, 256) : undefined,
      } : undefined,
    anchorRect: {
      x: typeof anchor?.x === 'number' && Number.isFinite(anchor.x) ? anchor.x : 0,
      y: typeof anchor?.y === 'number' && Number.isFinite(anchor.y) ? anchor.y : 0,
      width:
        typeof anchor?.width === 'number' && Number.isFinite(anchor.width)
          ? Math.max(320, Math.min(maxWidth, Math.round(anchor.width)))
          : 720,
      height:
        typeof anchor?.height === 'number' && Number.isFinite(anchor.height)
          ? Math.max(96, Math.min(520, Math.round(anchor.height)))
          : 150,
    },
  }
}

export function registerOmnibarOverlayHandlers(): void {
  const bridge = getNativeOmnibarOverlayBridge()
  const nativeShellBridge = getNativeBrowserShellBridge()
  const activePresenters = new Map<string, ActiveOmnibarPresenter>()
  const pendingPrompts = new Set<string>()
  const presentationController = createOmnibarPresentationController((request) => {
    const presenter = activePresenters.get(request.promptId)
    if (presenter?.kind === 'swift') {
      return nativeShellBridge.updateOmnibox(presenter.shellId, request)
    }
    if (presenter?.kind !== 'objective-c') return false
    return bridge.updateOmnibarOverlay(request.promptId, {
      appearance: request.appearance,
      suggestions: request.suggestions,
      scope: request.scope,
      selection: request.selection,
      defaultIndex: request.defaultIndex,
      defaultMatchChanged: request.defaultMatchChanged,
      resultSeq: request.resultSeq,
      sessionId: request.sessionId,
      done: request.done,
    })
  })
  ipcMain.handle(OMNIBAR_OVERLAY_AVAILABILITY_CHANNEL, (event) => {
    const shellId = getNativeBrowserShellIdForWebContents(event.sender)
    return bridge.isAvailable() || Boolean(
      swiftOmnibarEnabled() && shellId && nativeShellBridge.isOmniboxAvailable()
    )
  })
  ipcMain.handle(
    OMNIBAR_OVERLAY_NATIVE_DIAGNOSTICS_FOR_TEST_CHANNEL,
    (event, rawPromptId: string): NativeOmnibarDiagnostics | null => {
      if (process.env.BSHELL_TEST_BRIDGE !== '1') return null
      const promptId = String(rawPromptId ?? '')
      const shellId = getNativeBrowserShellIdForWebContents(event.sender)
      if (!shellId) return null
      const presenter = promptId
        ? activePresenters.get(promptId)
        : [...activePresenters.values()].find(
            (candidate) => candidate.kind === 'swift' && candidate.shellId === shellId,
          )
      if (presenter?.kind !== 'swift' || presenter.shellId !== shellId) return null
      return nativeShellBridge.getOmniboxDiagnosticsForTest(shellId)
    },
  )
  ipcMain.handle(
    OMNIBAR_OVERLAY_NATIVE_REPLACE_TEXT_FOR_TEST_CHANNEL,
    (event, rawPromptId: string, rawValue: string): boolean => {
      if (process.env.BSHELL_TEST_BRIDGE !== '1') return false
      const promptId = String(rawPromptId ?? '')
      const presenter = activePresenters.get(promptId)
      const shellId = getNativeBrowserShellIdForWebContents(event.sender)
      if (presenter?.kind !== 'swift' || !shellId || presenter.shellId !== shellId) return false
      return nativeShellBridge.replaceOmniboxTextForTest(
        shellId,
        promptId,
        String(rawValue ?? ''),
      )
    },
  )
  const show: WindowOmnibarPresenter['show'] = async (sourceWindow, rawRequest, deliverInput) => {
      if (!sourceWindow || sourceWindow.isDestroyed()) {
        return { action: 'fallback', value: null }
      }
      const nativeShellId = swiftOmnibarEnabled()
        ? getNativeBrowserShellIdForWebContents(sourceWindow.webContents)
        : null
      const useSwiftPresenter = Boolean(
        nativeShellId && nativeShellBridge.isOmniboxAvailable()
      )
      const hasLegacyFallbackPresentation = hasUsableLegacyAnchorRect(rawRequest)
      if (
        !useSwiftPresenter &&
        (!bridge.isAvailable() || !hasLegacyFallbackPresentation)
      ) {
        return { action: 'fallback', value: null }
      }
      const request = sanitizeRequest(
        rawRequest,
        sourceWindow.getContentBounds().width,
        getNativeAppearanceForWindow(sourceWindow),
      )
      if (pendingPrompts.has(request.promptId)) return { action: 'fallback', value: null }
      const sourceWindowId = sourceWindow.id
      const surfaceToken = `omnibar:${request.promptId}`
      const inputHandler = (input: Parameters<Parameters<
        typeof nativeShellBridge.showOmnibox
      >[2]>[0]) => {
        if (!sourceWindow.isDestroyed()) {
          deliverInput(input)
        }
      }
      let restorePageFocus = true
      pendingPrompts.add(request.promptId)
      try {
      enterNativeBrowserSurface(sourceWindowId, {
        kind: 'omnibar',
        token: surfaceToken,
        close: () => {
          restorePageFocus = false
          const presenter = activePresenters.get(request.promptId)
          if (presenter?.kind === 'swift') {
            nativeShellBridge.hideOmnibox(presenter.shellId, request.promptId)
          } else {
            bridge.hideOmnibarOverlay(request.promptId)
          }
        },
      })
        activePresenters.set(
          request.promptId,
          useSwiftPresenter && nativeShellId
            ? { kind: 'swift', shellId: nativeShellId, ownerId: sourceWindowId }
            : { kind: 'objective-c', ownerId: sourceWindowId },
        )
        let response = useSwiftPresenter && nativeShellId
          ? await nativeShellBridge.showOmnibox(nativeShellId, request, inputHandler)
          : await bridge.showOmnibarOverlay(
              request.promptId,
              sourceWindow.getNativeWindowHandle(),
              request,
              inputHandler,
            )
        if (
          response.action === 'fallback' &&
          useSwiftPresenter &&
          bridge.isAvailable() &&
          hasLegacyFallbackPresentation
        ) {
          activePresenters.set(request.promptId, { kind: 'objective-c', ownerId: sourceWindowId })
          response = await bridge.showOmnibarOverlay(
            request.promptId,
            sourceWindow.getNativeWindowHandle(),
            request,
            inputHandler,
          )
        }
        return restorePageFocus ? response : { ...response, restorePageFocus: false }
      } finally {
        presentationController.cancel(request.promptId)
        const presenter = activePresenters.get(request.promptId)
        if (presenter?.kind === 'swift') {
          nativeShellBridge.hideOmnibox(presenter.shellId, request.promptId)
        }
        activePresenters.delete(request.promptId)
        pendingPrompts.delete(request.promptId)
        leaveNativeBrowserSurface(sourceWindowId, 'omnibar', surfaceToken, 'completed')
      }
    }

  const update: WindowOmnibarPresenter['update'] = async (sourceWindow, request) => {
    const promptId = String(request?.promptId ?? '')
    const presenter = activePresenters.get(promptId)
    if (!presenter || !sourceWindow || sourceWindow.isDestroyed() || presenter.ownerId !== sourceWindow.id) return false
    if (presenter.kind === 'swift' && getNativeBrowserShellIdForWebContents(sourceWindow.webContents) !== presenter.shellId) return false
    if (presenter.kind === 'swift' && !nativeShellBridge.isOmniboxAvailable()) return false
    if (request.subaction !== undefined) {
      const subaction = parseOmnibarSubactionRequest(request.subaction)
      if (!subaction || presenter.kind !== 'swift') return false
      return nativeShellBridge.updateOmnibox(presenter.shellId, {
        promptId, subaction, suggestions: Array.isArray(request.suggestions)
          ? request.suggestions.slice(0, MAX_ACTION_CATALOG_SIZE) : [],
      })
    }
    if (presenter.kind === 'swift' && Array.isArray(request.actions)) {
      return nativeShellBridge.updateOmnibox(presenter.shellId, { promptId, suggestions: [], actions: request.actions.slice(0, MAX_ACTION_CATALOG_SIZE) })
    }
    if (presenter.kind === 'objective-c' && !bridge.isAvailable()) return false
    const suggestions = Array.isArray(request?.suggestions)
      ? request.suggestions.slice(0, MAX_OMNIBAR_SUGGESTION_ROWS)
      : []
    const scope = sanitizeScope(request?.scope)
    const selection = sanitizeSelection(request?.selection)
    const defaultIndex = sanitizeDefaultIndex(request?.defaultIndex)
    const defaultMatchChanged = request?.defaultMatchChanged !== false
    const appearance = getNativeAppearanceForWindow(sourceWindow)
    return presentationController.submit({
      promptId,
      suggestions,
      scope,
      selection,
      defaultIndex,
      defaultMatchChanged,
      appearance,
      resultSeq:
        typeof request?.resultSeq === 'number' && Number.isInteger(request.resultSeq)
          ? request.resultSeq
          : undefined,
      sessionId:
        typeof request?.sessionId === 'string' && request.sessionId.length > 0
          ? request.sessionId
          : undefined,
      done: request?.done === true,
    })
  }

  const hide: WindowOmnibarPresenter['hide'] = (sourceWindow, request) => {
    const promptId = String(request?.promptId ?? '')
    const presenter = activePresenters.get(promptId)
    if (!presenter || !sourceWindow || presenter.ownerId !== sourceWindow.id) return false
    presentationController.cancel(promptId)
    const hidden = presenter?.kind === 'swift'
      ? nativeShellBridge.hideOmnibox(presenter.shellId, promptId)
      : bridge.hideOmnibarOverlay(promptId)
    activePresenters.delete(promptId)
    if (sourceWindow) {
      leaveNativeBrowserSurface(sourceWindow.id, 'omnibar', `omnibar:${promptId}`, 'explicit-hide')
    }
    return hidden
  }
  windowPresenter = { show, update, hide }
  ipcMain.handle(OMNIBAR_OVERLAY_SHOW_CHANNEL, (event, request: OmnibarOverlayShowRequest) =>
    show(BrowserWindow.fromWebContents(event.sender), request, input => {
      if (!event.sender.isDestroyed()) event.sender.send(OMNIBAR_OVERLAY_INPUT_EVENT, input)
    }))
  ipcMain.handle(OMNIBAR_OVERLAY_UPDATE_CHANNEL, (event, request: OmnibarOverlayUpdateRequest) =>
    update(BrowserWindow.fromWebContents(event.sender), request))
  ipcMain.handle(OMNIBAR_OVERLAY_HIDE_CHANNEL, (event, request: OmnibarOverlayHideRequest) =>
    hide(BrowserWindow.fromWebContents(event.sender), request))
}
