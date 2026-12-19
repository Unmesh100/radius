import {
  BrowserWindow,
  Menu,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from 'electron'

import {
  type BookmarkBarContextMenuShowResponse,
  type BookmarkContextMenuAction,
  type BookmarkContextMenuShowResponse,
  type BookmarkOverflowMenuItem,
  type BookmarkOverflowMenuShowRequest,
  type BookmarkOverflowMenuShowResponse,
} from '@shared/bookmarks/contracts'
import { t } from '@shared/i18n'
import type { BookmarkBarVisibilityPreference } from '@shared/settings/contracts'
import {
  BrowserSurfacePopupHost,
  type BrowserSurfacePopupCloseReasons,
} from '@main/features/browser-surfaces/browser-surface-popup'
import { getNativeBookmarkPopoverBridge } from '@main/features/bookmarks/native-bookmark-popover-bridge'
import { getNativeAppearanceForWindow } from '@main/lib/native-appearance'

const DISMISSED_OVERFLOW_RESPONSE: BookmarkOverflowMenuShowResponse = {
  action: null,
  id: null,
}

const BOOKMARK_OVERFLOW_MAX_ITEMS = 80
const BOOKMARK_OVERFLOW_DEFAULT_WIDTH = 260
const BOOKMARK_OVERFLOW_MIN_WIDTH = 220
const BOOKMARK_OVERFLOW_MAX_WIDTH = 320
const BOOKMARK_OVERFLOW_MIN_HEIGHT = 40
const BOOKMARK_OVERFLOW_MAX_HEIGHT = 360
const BOOKMARK_OVERFLOW_ROW_HEIGHT = 31
const BOOKMARK_OVERFLOW_VERTICAL_CHROME = 14
const BOOKMARK_OVERFLOW_ACTION_ORIGIN = 'https://radius-bookmark-overflow.invalid'
const BOOKMARK_OVERFLOW_MAX_FAVICON_DATA_URL_BYTES = 128 * 1024

type BookmarkOverflowCloseReason =
  | 'blur'
  | 'dismissed'
  | 'load-failed'
  | 'owner-window-closed'
  | 'replaced'

const BOOKMARK_OVERFLOW_CLOSE_REASONS: BrowserSurfacePopupCloseReasons<BookmarkOverflowCloseReason> = {
  blur: 'blur',
  dismissed: 'dismissed',
  loadFailed: 'load-failed',
  ownerWindowClosed: 'owner-window-closed',
  replaced: 'replaced',
}

type BookmarkOverflowPopupMetadata = {
  promptId: string
  settled: boolean
  response: BookmarkOverflowMenuShowResponse
  resolve: (response: BookmarkOverflowMenuShowResponse) => void
}

const bookmarkOverflowPopupHost = new BrowserSurfacePopupHost<
  BookmarkOverflowPopupMetadata,
  BookmarkOverflowCloseReason
>({
  onClosed: (entry) => {
    resolveBookmarkOverflowResponse(entry.metadata, entry.metadata.response)
  },
})
const nativeBookmarkOverflowPromptByWindowId = new Map<number, string>()

function resolveBookmarkOverflowResponse(
  metadata: BookmarkOverflowPopupMetadata,
  response: BookmarkOverflowMenuShowResponse,
): void {
  if (metadata.settled) return
  metadata.settled = true
  metadata.response = response
  metadata.resolve(response)
}

function finiteNumberOrDefault(value: unknown, fallback: number): number {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function dataImagePayloadByteLength(dataUrl: string): number | null {
  const commaIndex = dataUrl.indexOf(',')
  if (commaIndex < 0) return null

  const metadata = dataUrl.slice(0, commaIndex).toLowerCase()
  const payload = dataUrl.slice(commaIndex + 1)
  if (!metadata.startsWith('data:image/')) return null
  if (metadata.includes(';base64')) {
    const base64 = payload.replace(/\s/g, '')
    const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
    return Math.max(0, Math.floor((base64.length * 3) / 4) - padding)
  }
  return Buffer.byteLength(payload)
}

function safeBookmarkOverflowFaviconUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed.toLowerCase().startsWith('data:image/')) return null
  const byteLength = dataImagePayloadByteLength(trimmed)
  if (!byteLength || byteLength > BOOKMARK_OVERFLOW_MAX_FAVICON_DATA_URL_BYTES) {
    return null
  }
  return trimmed
}

export function popupMenuPositionFromScreen(
  window: BrowserWindow,
  screenX: unknown,
  screenY: unknown,
): { x: number; y: number } {
  const bounds = window.getBounds()
  return {
    x: Math.round(finiteNumberOrDefault(screenX, bounds.x) - bounds.x),
    y: Math.round(finiteNumberOrDefault(screenY, bounds.y) - bounds.y),
  }
}

export function showBookmarkContextMenuAt(
  sourceWindow: BrowserWindow,
  x: number,
  y: number,
  kind: 'bookmark' | 'folder' = 'bookmark',
): Promise<BookmarkContextMenuShowResponse> {
  return new Promise<BookmarkContextMenuShowResponse>((resolve) => {
    const resolveAction = (action: BookmarkContextMenuAction) => resolve({ action })
    const items: MenuItemConstructorOptions[] = [
      {
        label: t('contextMenu.bookmark.rename'),
        click: () => resolveAction('rename'),
      },
      ...(kind === 'bookmark' ? [{
        label: t('contextMenu.bookmark.editAddress'),
        click: () => resolveAction('edit-address'),
      } satisfies MenuItemConstructorOptions] : []),
      {
        label: t('contextMenu.bookmark.moveTo'),
        submenu: [
          {
            label: t('contextMenu.bookmark.otherBookmarks'),
            click: () => resolveAction('move-to-other-bookmarks'),
          },
          { type: 'separator' },
          {
            label: t('contextMenu.bookmark.newFolder'),
            click: () => resolveAction('new-folder'),
          },
        ],
      },
      { type: 'separator' },
      {
        label: t('contextMenu.bookmark.delete'),
        click: () => resolveAction('delete'),
      },
      { type: 'separator' },
      {
        label: t('contextMenu.bookmark.manageBookmarks'),
        click: () => resolveAction('manage-bookmarks'),
      },
    ]
    const menu = Menu.buildFromTemplate(items)

    menu.popup({
      window: sourceWindow,
      x,
      y,
      callback: () => resolve({ action: null }),
    })
  })
}

function normalizeBookmarkBarVisibility(value: unknown): BookmarkBarVisibilityPreference {
  if (value === 'always' || value === 'newtab' || value === 'never') return value
  return 'newtab'
}

export function showBookmarkBarContextMenuAt(
  sourceWindow: BrowserWindow,
  x: number,
  y: number,
  visibility: unknown,
): Promise<BookmarkBarContextMenuShowResponse> {
  return new Promise<BookmarkBarContextMenuShowResponse>((resolve) => {
    const currentVisibility = normalizeBookmarkBarVisibility(visibility)
    const options: Array<{ label: string; visibility: BookmarkBarVisibilityPreference }> = [
      { label: t('contextMenu.bookmark.always'), visibility: 'always' },
      { label: t('contextMenu.bookmark.onNewTabOnly'), visibility: 'newtab' },
      { label: t('contextMenu.bookmark.never'), visibility: 'never' },
    ]
    const menu = Menu.buildFromTemplate([
      {
        label: t('contextMenu.bookmark.newFolder'),
        click: () => resolve({ action: 'new-folder', visibility: null }),
      },
      {
        label: t('contextMenu.bookmark.manageBookmarks'),
        click: () => resolve({ action: 'manage-bookmarks', visibility: null }),
      },
      { type: 'separator' },
      {
        label: t('contextMenu.bookmark.showBookmarksBar'),
        submenu: options.map((option) => ({
          label: option.label,
          type: 'radio',
          checked: option.visibility === currentVisibility,
          click: () => resolve({ action: null, visibility: option.visibility }),
        })),
      },
    ])

    menu.popup({
      window: sourceWindow,
      x,
      y,
      callback: () => resolve({ action: null, visibility: null }),
    })
  })
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function sanitizeBookmarkOverflowItem(rawItem: unknown): BookmarkOverflowMenuItem | null {
  if (!rawItem || typeof rawItem !== 'object') return null
  const item = rawItem as Partial<BookmarkOverflowMenuItem>
  const id = typeof item.id === 'string' ? item.id.trim() : ''
  const rawTitle = typeof item.title === 'string' ? item.title.trim() : ''
  const url = typeof item.url === 'string' ? item.url.trim() : ''
  if (!id || !url) return null
  const faviconUrl = safeBookmarkOverflowFaviconUrl(item.faviconUrl)
  return {
    id,
    title: rawTitle || url,
    url,
    ...(faviconUrl ? { faviconUrl } : {}),
  }
}

function bookmarkOverflowActionUrl(action: 'open', id: string): string {
  const url = new URL(`/${action}`, BOOKMARK_OVERFLOW_ACTION_ORIGIN)
  url.searchParams.set('id', id)
  return url.toString()
}

function parseBookmarkOverflowActionUrl(rawUrl: string): { action: 'open'; id: string } | null {
  try {
    const url = new URL(rawUrl)
    if (url.origin !== BOOKMARK_OVERFLOW_ACTION_ORIGIN) return null
    const action = url.pathname.replace(/^\/+/u, '')
    const id = url.searchParams.get('id')?.trim() ?? ''
    if (action !== 'open' || !id) return null
    return { action, id }
  } catch {
    return null
  }
}

function bookmarkOverflowHeightForItemCount(itemCount: number): number {
  return Math.min(
    BOOKMARK_OVERFLOW_MAX_HEIGHT,
    Math.max(
      BOOKMARK_OVERFLOW_MIN_HEIGHT,
      BOOKMARK_OVERFLOW_VERTICAL_CHROME + (Math.max(1, itemCount) * BOOKMARK_OVERFLOW_ROW_HEIGHT),
    ),
  )
}

function renderBookmarkOverflowMenuHtml(
  items: readonly BookmarkOverflowMenuItem[],
  appearance: 'light' | 'dark',
): string {
  const dark = appearance === 'dark'
  const rows = items.map((item) => {
    const icon = item.faviconUrl
      ? `<img class="bookmark-icon" src="${escapeHtml(item.faviconUrl)}" alt="" aria-hidden="true" />`
      : '<span class="bookmark-icon bookmark-icon-fallback" aria-hidden="true"></span>'
    return `
      <a class="bookmark-row" role="menuitem" href="${escapeHtml(bookmarkOverflowActionUrl('open', item.id))}" title="${escapeHtml(item.url)}">
        ${icon}
        <span class="bookmark-label">${escapeHtml(item.title)}</span>
      </a>
    `
  }).join('')

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="color-scheme" content="${dark ? 'dark light' : 'light dark'}" />
  <style>
    :root {
      color-scheme: ${dark ? 'dark' : 'light'};
      --menu-bg: ${dark ? '#232326' : '#ffffff'};
      --menu-border: ${dark ? 'rgba(255,255,255,0.12)' : 'rgba(17,24,39,0.12)'};
      --menu-fg: ${dark ? '#f5f5f5' : '#111827'};
      --menu-muted: ${dark ? 'rgba(255,255,255,0.62)' : 'rgba(17,24,39,0.52)'};
      --menu-hover: ${dark ? 'rgba(255,255,255,0.09)' : 'rgba(17,24,39,0.06)'};
    }

    html,
    body {
      width: 100%;
      height: 100%;
      min-width: ${BOOKMARK_OVERFLOW_MIN_WIDTH}px;
      max-width: ${BOOKMARK_OVERFLOW_MAX_WIDTH}px;
      margin: 0;
      overflow: hidden;
      background: var(--menu-bg);
      color: var(--menu-fg);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 13px;
      line-height: 1.25;
    }

    body {
      box-sizing: border-box;
      width: 100vw;
      height: 100vh;
      padding: 6px;
      border: 1px solid var(--menu-border);
      border-radius: 8px;
    }

    .bookmark-menu {
      box-sizing: border-box;
      width: 100%;
      height: 100%;
      overflow-x: hidden;
      overflow-y: auto;
      scrollbar-width: thin;
    }

    .bookmark-menu::-webkit-scrollbar {
      width: 10px;
    }

    .bookmark-menu::-webkit-scrollbar-thumb {
      border: 3px solid transparent;
      border-radius: 999px;
      background: ${dark ? 'rgba(255,255,255,0.24)' : 'rgba(17,24,39,0.22)'};
      background-clip: content-box;
    }

    .bookmark-row {
      box-sizing: border-box;
      display: flex;
      width: 100%;
      min-width: 0;
      align-items: center;
      gap: 8px;
      padding: 7px 8px;
      border-radius: 6px;
      color: inherit;
      text-decoration: none;
      white-space: nowrap;
    }

    .bookmark-row:hover,
    .bookmark-row:focus {
      background: var(--menu-hover);
      outline: none;
    }

    .bookmark-icon {
      width: 16px;
      height: 16px;
      flex: 0 0 auto;
      object-fit: contain;
    }

    .bookmark-icon-fallback {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      box-sizing: border-box;
      border: 1.5px solid var(--menu-muted);
      border-radius: 999px;
    }

    .bookmark-label {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  </style>
</head>
<body>
  <div class="bookmark-menu" role="menu">
    ${rows}
  </div>
</body>
</html>`
}

function bookmarkOverflowDataUrl(items: readonly BookmarkOverflowMenuItem[], appearance: 'light' | 'dark'): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(renderBookmarkOverflowMenuHtml(items, appearance))}`
}

async function showNativeBookmarkOverflowMenu(
  sourceWindow: BrowserWindow,
  promptId: string,
  items: BookmarkOverflowMenuItem[],
  anchor: BookmarkOverflowMenuShowRequest['anchorRect'],
  appearance: 'light' | 'dark',
): Promise<BookmarkOverflowMenuShowResponse | 'show-failed'> {
  const bridge = getNativeBookmarkPopoverBridge()
  if (!bridge.isBookmarkOverflowAvailable()) return 'show-failed'

  nativeBookmarkOverflowPromptByWindowId.set(sourceWindow.id, promptId)
  let result: Awaited<ReturnType<typeof bridge.showBookmarkOverflowMenu>>
  try {
    result = await bridge.showBookmarkOverflowMenu(
      promptId,
      sourceWindow.getNativeWindowHandle(),
      {
        appearance,
        anchorRect: anchor,
        items,
      },
    )
  } catch (error) {
    console.error('[browser-shell] native bookmark overflow menu failed', error)
    result = { action: 'show-failed', id: null }
  } finally {
    if (nativeBookmarkOverflowPromptByWindowId.get(sourceWindow.id) === promptId) {
      nativeBookmarkOverflowPromptByWindowId.delete(sourceWindow.id)
    }
  }

  if (result.action === 'show-failed') return 'show-failed'
  if (result.action === 'dismiss') return DISMISSED_OVERFLOW_RESPONSE
  return {
    action: result.action,
    id: result.id,
  }
}

export async function showBookmarkOverflowMenu(
  event: IpcMainInvokeEvent,
  request: BookmarkOverflowMenuShowRequest,
): Promise<BookmarkOverflowMenuShowResponse> {
  const sourceWindow = BrowserWindow.fromWebContents(event.sender)
  if (!sourceWindow || sourceWindow.isDestroyed()) {
    return DISMISSED_OVERFLOW_RESPONSE
  }

  const items = (Array.isArray(request?.items) ? request.items : [])
    .map(sanitizeBookmarkOverflowItem)
    .filter((item): item is BookmarkOverflowMenuItem => item !== null)
    .slice(0, BOOKMARK_OVERFLOW_MAX_ITEMS)
  if (items.length === 0) return DISMISSED_OVERFLOW_RESPONSE

  const anchor = request?.anchorRect ?? { x: 0, y: 0, width: 0, height: 0 }
  const promptId = `bookmark-overflow:${Date.now()}:${Math.random().toString(36).slice(2)}`
  const appearance = getNativeAppearanceForWindow(sourceWindow) === 'dark' ? 'dark' : 'light'
  const normalizedAnchor = {
    x: finiteNumberOrDefault(anchor.x, 0),
    y: finiteNumberOrDefault(anchor.y, 0),
    width: finiteNumberOrDefault(anchor.width, 0),
    height: finiteNumberOrDefault(anchor.height, 0),
  }

  const nativeResult = await showNativeBookmarkOverflowMenu(
    sourceWindow,
    promptId,
    items,
    normalizedAnchor,
    appearance,
  )
  if (nativeResult !== 'show-failed') return nativeResult

  return new Promise<BookmarkOverflowMenuShowResponse>((resolve) => {
    const metadata: BookmarkOverflowPopupMetadata = {
      promptId,
      settled: false,
      response: DISMISSED_OVERFLOW_RESPONSE,
      resolve,
    }
    const closePopup = () => {
      bookmarkOverflowPopupHost.closeForOwner(
        sourceWindow,
        'dismissed',
        (entry) => entry.metadata.promptId === promptId,
      )
    }
    const settleWith = (response: BookmarkOverflowMenuShowResponse) => {
      resolveBookmarkOverflowResponse(metadata, response)
      closePopup()
    }
    const handleActionUrl = (rawUrl: string): boolean => {
      const action = parseBookmarkOverflowActionUrl(rawUrl)
      if (!action) return false
      settleWith({ action: action.action, id: action.id })
      return true
    }

    void bookmarkOverflowPopupHost.show({
      ownerWindow: sourceWindow,
      browserSession: event.sender.session,
      url: bookmarkOverflowDataUrl(items, appearance),
      title: t('contextMenu.bookmark.title'),
      anchorRect: normalizedAnchor,
      requestedWidth: BOOKMARK_OVERFLOW_DEFAULT_WIDTH,
      requestedHeight: bookmarkOverflowHeightForItemCount(items.length),
      autoSize: false,
      dimensions: {
        minWidth: BOOKMARK_OVERFLOW_MIN_WIDTH,
        minHeight: BOOKMARK_OVERFLOW_MIN_HEIGHT,
        maxWidth: BOOKMARK_OVERFLOW_MAX_WIDTH,
        maxHeight: BOOKMARK_OVERFLOW_MAX_HEIGHT,
      },
      placement: 'below',
      frame: false,
      backgroundColor: appearance === 'dark' ? '#232326' : '#ffffff',
      paintWhenInitiallyHidden: true,
      focusOnShow: false,
      closeOnBlur: false,
      lockTitle: true,
      metadata,
      closeReasons: BOOKMARK_OVERFLOW_CLOSE_REASONS,
      beforeLoad: (popupWindow) => {
        popupWindow.webContents.on('will-navigate', (navigationEvent, rawUrl) => {
          if (handleActionUrl(rawUrl)) {
            navigationEvent.preventDefault()
          }
        })
        popupWindow.webContents.setWindowOpenHandler(({ url }) => {
          if (handleActionUrl(url)) return { action: 'deny' }
          return { action: 'deny' }
        })
        popupWindow.webContents.on('context-menu', (contextEvent, params) => {
          const action = parseBookmarkOverflowActionUrl(params.linkURL || '')
          if (!action) return
          contextEvent.preventDefault()
          void showBookmarkContextMenuAt(
            popupWindow,
            Math.round(params.x),
            Math.round(params.y),
          ).then((result) => {
            if (!result.action) return
            settleWith({ action: result.action, id: action.id })
          })
        })
      },
    }).then((result) => {
      if (!result.success) {
        resolveBookmarkOverflowResponse(metadata, DISMISSED_OVERFLOW_RESPONSE)
      }
    })
  })
}

export function hideBookmarkOverflowMenu(event: IpcMainInvokeEvent): boolean {
  const sourceWindow = BrowserWindow.fromWebContents(event.sender)
  if (!sourceWindow || sourceWindow.isDestroyed()) return false

  const promptId = nativeBookmarkOverflowPromptByWindowId.get(sourceWindow.id)
  const bridge = getNativeBookmarkPopoverBridge()
  const hidNative = promptId
    ? bridge.hideBookmarkOverflowMenu(promptId)
    : false
  if (hidNative) {
    nativeBookmarkOverflowPromptByWindowId.delete(sourceWindow.id)
    return true
  }

  return bookmarkOverflowPopupHost.closeForOwner(sourceWindow, 'dismissed')
}
