import { showBrowserMessageBox } from '@main/features/dialogs/native-browser-dialog'
import { BrowserWindow, ipcMain, type WebContents } from 'electron'

import {
  DOWNLOADS_CANCEL_CHANNEL,
  DOWNLOADS_CLEAR_CHANNEL,
  DOWNLOADS_CLOSE_NATIVE_POPOVER_CHANNEL,
  DOWNLOADS_FILE_ICON_CHANNEL,
  DOWNLOADS_IS_NATIVE_AVAILABLE_CHANNEL,
  DOWNLOADS_LIST_CHANNEL,
  DOWNLOADS_OPEN_CHANNEL,
  DOWNLOADS_PAUSE_CHANNEL,
  DOWNLOADS_REMOVE_CHANNEL,
  DOWNLOADS_RESUME_CHANNEL,
  DOWNLOADS_SHOW_IN_FOLDER_CHANNEL,
  DOWNLOADS_SHOW_NATIVE_POPOVER_CHANNEL,
  DOWNLOADS_SHOW_WARNING_CHANNEL,
  DOWNLOADS_TEST_ACTION_LOG_CHANNEL,
  DOWNLOADS_TEST_CLEAR_ACTION_LOG_CHANNEL,
  type DownloadActionResponse,
  type DownloadIdRequest,
  type DownloadTestActionLogEntry,
  type DownloadsBrowserSurface,
  type DownloadsClearResponse,
  type DownloadsShowNativePopoverRequest,
  type DownloadsShowNativePopoverResponse,
  type DownloadsShowWarningRequest,
  type DownloadsShowWarningResponse,
} from '@shared/downloads/contracts'

import { downloadService } from './download-service'
import { nativeDownloadsPopoverRouter } from './native-downloads-popover-router'

type DownloadsHandlersOptions = {
  resolveScopeForWindow: (window: BrowserWindow | null) => string | null
}

function readDownloadId(request: DownloadIdRequest | string): string {
  if (typeof request === 'string') return request
  return String(request?.id ?? '')
}

function actionResponse(success: boolean): DownloadActionResponse {
  return { success }
}

const DEFAULT_DOWNLOADS_BROWSER_SURFACE = {
  type: 'downloads-popover',
  anchorHint: 'downloads-button',
  defaultWidth: 360,
  defaultHeight: 460,
  minWidth: 320,
  minHeight: 260,
  maxWidth: 520,
  maxHeight: 640,
  focusMode: 'popover',
  closeOnBlur: true,
  closeOnEscape: true,
} satisfies Omit<DownloadsBrowserSurface, 'ownerTabId' | 'ownerWindowId'>

function finiteNumberOrDefault(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function dimensionOrDefault(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const number = finiteNumberOrDefault(value, fallback)
  return Math.max(minimum, Math.min(maximum, Math.round(number)))
}

function integerFromUnknown(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.floor(value)
}

function displayDownloadName(request: DownloadsShowWarningRequest): string {
  const suggested = String(request?.suggestedFilename || '').trim()
  if (suggested) return suggested
  const savePath = String(request?.savePath || '').trim()
  if (savePath) return savePath.split(/[\\/]/).filter(Boolean).at(-1) ?? savePath
  try {
    return new URL(String(request?.url || '')).pathname.split('/').filter(Boolean).at(-1) ?? 'this file'
  } catch {
    return 'this file'
  }
}

function warningCopy(request: DownloadsShowWarningRequest): {
  detail: string
  message: string
  title: string
} {
  const name = displayDownloadName(request)
  const context = [
    request.initiatorOrigin ? `Started by: ${request.initiatorOrigin}` : undefined,
    request.mimeType ? `Type: ${request.mimeType}` : undefined,
    request.url ? `URL: ${request.url}` : undefined,
  ].filter(Boolean).join('\n')
  if (request.kind === 'mixed-content') {
    return {
      title: 'Download blocked',
      message: `${name} may be unsafe`,
      detail: [
        'This download was started from a secure page but uses an insecure connection.',
        context,
      ].filter(Boolean).join('\n\n'),
    }
  }
  if (request.kind === 'insecure') {
    return {
      title: 'Download blocked',
      message: `${name} may be unsafe`,
      detail: [
        'This download uses an insecure connection and could be modified before it reaches your computer.',
        context,
      ].filter(Boolean).join('\n\n'),
    }
  }
  const reason = request.dangerType
    ? `\nDanger type: ${request.dangerType}`
    : ''
  return {
    title: 'Keep dangerous download?',
    message: `${name} may be dangerous`,
    detail: [
      `Chromium flagged this download before completion.${reason}`,
      context,
    ].filter(Boolean).join('\n\n'),
  }
}

function normalizeDownloadsBrowserSurface(rawSurface: unknown): DownloadsBrowserSurface {
  const record = rawSurface && typeof rawSurface === 'object'
    ? rawSurface as Record<string, unknown>
    : {}
  const minWidth = dimensionOrDefault(
    record.minWidth,
    DEFAULT_DOWNLOADS_BROWSER_SURFACE.minWidth,
    DEFAULT_DOWNLOADS_BROWSER_SURFACE.minWidth,
    DEFAULT_DOWNLOADS_BROWSER_SURFACE.maxWidth,
  )
  const minHeight = dimensionOrDefault(
    record.minHeight,
    DEFAULT_DOWNLOADS_BROWSER_SURFACE.minHeight,
    DEFAULT_DOWNLOADS_BROWSER_SURFACE.minHeight,
    DEFAULT_DOWNLOADS_BROWSER_SURFACE.maxHeight,
  )
  const maxWidth = dimensionOrDefault(
    record.maxWidth,
    DEFAULT_DOWNLOADS_BROWSER_SURFACE.maxWidth,
    minWidth,
    DEFAULT_DOWNLOADS_BROWSER_SURFACE.maxWidth,
  )
  const maxHeight = dimensionOrDefault(
    record.maxHeight,
    DEFAULT_DOWNLOADS_BROWSER_SURFACE.maxHeight,
    minHeight,
    DEFAULT_DOWNLOADS_BROWSER_SURFACE.maxHeight,
  )
  const ownerTabId = integerFromUnknown(record.ownerTabId)
  const ownerWindowId = integerFromUnknown(record.ownerWindowId)

  return {
    type: 'downloads-popover',
    anchorHint: 'downloads-button',
    ...(ownerTabId !== undefined ? { ownerTabId } : {}),
    ...(ownerWindowId !== undefined ? { ownerWindowId } : {}),
    defaultWidth: dimensionOrDefault(
      record.defaultWidth,
      DEFAULT_DOWNLOADS_BROWSER_SURFACE.defaultWidth,
      minWidth,
      maxWidth,
    ),
    defaultHeight: dimensionOrDefault(
      record.defaultHeight,
      DEFAULT_DOWNLOADS_BROWSER_SURFACE.defaultHeight,
      minHeight,
      maxHeight,
    ),
    minWidth,
    minHeight,
    maxWidth,
    maxHeight,
    focusMode: 'popover',
    closeOnBlur: record.closeOnBlur !== false,
    closeOnEscape: record.closeOnEscape !== false,
  }
}

export async function presentDownloadWarning(
  sourceWindow: BrowserWindow | null,
  request: DownloadsShowWarningRequest,
  signal?: AbortSignal,
): Promise<DownloadsShowWarningResponse> {
  const copy = warningCopy(request)
  const options: Electron.MessageBoxOptions = {
    signal,
    type: 'warning',
    title: copy.title,
    message: copy.message,
    detail: copy.detail,
    buttons: ['Discard', 'Keep'],
    cancelId: 0,
    defaultId: 0,
    noLink: true,
  }
  const result = await showBrowserMessageBox(sourceWindow, options)
  const response: DownloadsShowWarningResponse = {
    action: result.response === 1 ? 'keep' : 'discard',
  }
  return response
}

async function showDownloadWarning(
  sourceWindow: BrowserWindow | null,
  request: DownloadsShowWarningRequest,
  scopeId: string | null,
): Promise<DownloadsShowWarningResponse> {
  const response = await presentDownloadWarning(sourceWindow, request)
  downloadService.markWarningDecision(request, response.action, scopeId)
  return response
}

export function registerDownloadsHandlers(options: DownloadsHandlersOptions): void {
  downloadService.setWindowScopeResolver((window) => options.resolveScopeForWindow(window))

  const scopeForSender = (sender: WebContents): string | null => {
    return options.resolveScopeForWindow(BrowserWindow.fromWebContents(sender))
  }

  ipcMain.handle(DOWNLOADS_LIST_CHANNEL, (event) => {
    return downloadService.list(scopeForSender(event.sender))
  })

  ipcMain.handle(DOWNLOADS_CANCEL_CHANNEL, (event, request: DownloadIdRequest | string) => {
    return actionResponse(downloadService.cancel(readDownloadId(request), scopeForSender(event.sender)))
  })

  ipcMain.handle(DOWNLOADS_PAUSE_CHANNEL, (event, request: DownloadIdRequest | string) => {
    return actionResponse(downloadService.pause(readDownloadId(request), scopeForSender(event.sender)))
  })

  ipcMain.handle(DOWNLOADS_RESUME_CHANNEL, (event, request: DownloadIdRequest | string) => {
    return actionResponse(downloadService.resume(readDownloadId(request), scopeForSender(event.sender)))
  })

  ipcMain.handle(DOWNLOADS_SHOW_IN_FOLDER_CHANNEL, (event, request: DownloadIdRequest | string) => {
    return actionResponse(downloadService.showInFolder(readDownloadId(request), scopeForSender(event.sender)))
  })

  ipcMain.handle(DOWNLOADS_OPEN_CHANNEL, (event, request: DownloadIdRequest | string) => {
    return actionResponse(downloadService.open(readDownloadId(request), scopeForSender(event.sender)))
  })

  ipcMain.handle(DOWNLOADS_REMOVE_CHANNEL, (event, request: DownloadIdRequest | string) => {
    return actionResponse(downloadService.remove(readDownloadId(request), scopeForSender(event.sender)))
  })

  ipcMain.handle(DOWNLOADS_CLEAR_CHANNEL, (event): DownloadsClearResponse => {
    return { count: downloadService.clear(scopeForSender(event.sender)) }
  })

  ipcMain.handle(DOWNLOADS_FILE_ICON_CHANNEL, (event, request: DownloadIdRequest | string) => {
    return downloadService.getFileIconDataUrl(readDownloadId(request), scopeForSender(event.sender))
  })

  ipcMain.handle(
    DOWNLOADS_SHOW_NATIVE_POPOVER_CHANNEL,
    (event, request: DownloadsShowNativePopoverRequest): Promise<DownloadsShowNativePopoverResponse> => {
      const anchorX = Number(request?.anchorX)
      const anchorY = Number(request?.anchorY)
      const browserSurface = normalizeDownloadsBrowserSurface(request?.browserSurface)
      if (!Number.isFinite(anchorX) || !Number.isFinite(anchorY)) {
        return Promise.resolve({ success: false, browserSurface })
      }
      return nativeDownloadsPopoverRouter.show(
        event.sender,
        anchorX,
        anchorY,
        scopeForSender(event.sender),
        browserSurface,
      )
    },
  )

  ipcMain.handle(DOWNLOADS_CLOSE_NATIVE_POPOVER_CHANNEL, (event) => {
    return nativeDownloadsPopoverRouter.close(event.sender)
  })

  ipcMain.handle(
    DOWNLOADS_SHOW_WARNING_CHANNEL,
    (event, request: DownloadsShowWarningRequest): Promise<DownloadsShowWarningResponse> => {
      return showDownloadWarning(
        BrowserWindow.fromWebContents(event.sender),
        request,
        scopeForSender(event.sender),
      )
    },
  )

  ipcMain.handle(DOWNLOADS_IS_NATIVE_AVAILABLE_CHANNEL, () => {
    return nativeDownloadsPopoverRouter.isAvailable()
  })

  ipcMain.handle(DOWNLOADS_TEST_ACTION_LOG_CHANNEL, (): DownloadTestActionLogEntry[] => {
    return process.env.BSHELL_TEST_BRIDGE === '1' ? downloadService.getTestActionLog() : []
  })

  ipcMain.handle(DOWNLOADS_TEST_CLEAR_ACTION_LOG_CHANNEL, () => {
    if (process.env.BSHELL_TEST_BRIDGE === '1') {
      downloadService.clearTestActionLog()
    }
  })
}
