import {
  Menu,
  nativeImage,
  type BrowserWindow,
  type MenuItemConstructorOptions,
  type NativeImage,
} from 'electron'

import type {
  BookmarkFolderMenuItem,
  BookmarkFolderMenuShowRequest,
  BookmarkFolderMenuShowResponse,
} from '@shared/bookmarks/contracts'
import { t } from '@shared/i18n'

const MAX_FOLDER_MENU_DEPTH = 12
const MAX_FOLDER_MENU_ITEMS = 500
const MAX_FAVICON_DATA_URL_BYTES = 128 * 1024

type MenuBuildState = {
  remaining: number
  select: (id: string) => void
}

function safeFavicon(value: unknown): NativeImage | undefined {
  if (typeof value !== 'string') return undefined
  const dataUrl = value.trim()
  if (!dataUrl.toLowerCase().startsWith('data:image/')) return undefined
  if (Buffer.byteLength(dataUrl) > MAX_FAVICON_DATA_URL_BYTES) return undefined
  const image = nativeImage.createFromDataURL(dataUrl)
  if (image.isEmpty()) return undefined
  return image.resize({ width: 16, height: 16, quality: 'best' })
}

function finiteNumberOrZero(value: unknown): number {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

function buildFolderMenuItem(
  rawItem: unknown,
  depth: number,
  state: MenuBuildState,
): MenuItemConstructorOptions | null {
  if (!rawItem || typeof rawItem !== 'object' || state.remaining <= 0) return null
  const item = rawItem as Partial<BookmarkFolderMenuItem>
  const id = typeof item.id === 'string' ? item.id.trim() : ''
  const title = typeof item.title === 'string' ? item.title.trim() : ''
  if (!id) return null
  state.remaining -= 1

  const children = Array.isArray(item.children) && depth < MAX_FOLDER_MENU_DEPTH
    ? item.children
        .map((child) => buildFolderMenuItem(child, depth + 1, state))
        .filter((child): child is MenuItemConstructorOptions => child !== null)
    : []
  const url = typeof item.url === 'string' ? item.url.trim() : ''

  if (children.length > 0 || (!url && Array.isArray(item.children))) {
    return {
      label: title || t('contextMenu.bookmarkFolder.untitledFolder'),
      submenu: children.length > 0 ? children : [{ label: t('contextMenu.bookmarkFolder.empty'), enabled: false }],
    }
  }
  if (!url) return null
  return {
    label: title || url,
    icon: safeFavicon(item.faviconUrl),
    click: () => state.select(id),
  }
}

export function showBookmarkFolderMenu(
  sourceWindow: BrowserWindow,
  request: BookmarkFolderMenuShowRequest,
): Promise<BookmarkFolderMenuShowResponse> {
  return new Promise<BookmarkFolderMenuShowResponse>((resolve) => {
    let settled = false
    const settle = (
      action: BookmarkFolderMenuShowResponse['action'],
      id: string | null = null,
    ) => {
      if (settled) return
      settled = true
      resolve({ action, id })
    }
    const state: MenuBuildState = {
      remaining: MAX_FOLDER_MENU_ITEMS,
      select: (id) => settle('open', id),
    }
    const items = (Array.isArray(request?.items) ? request.items : [])
      .map((item) => buildFolderMenuItem(item, 0, state))
      .filter((item): item is MenuItemConstructorOptions => item !== null)
    if (items.length === 0) items.push({ label: t('contextMenu.bookmarkFolder.empty'), enabled: false })
    items.push(
      { type: 'separator' },
      {
        label: t('contextMenu.bookmarkFolder.manageBookmarks'),
        click: () => settle('manage-bookmarks'),
      },
    )

    const anchor = request?.anchorRect
    const menu = Menu.buildFromTemplate(items)
    menu.popup({
      window: sourceWindow,
      x: Math.round(finiteNumberOrZero(anchor?.x)),
      y: Math.round(finiteNumberOrZero(anchor?.y) + Math.max(0, finiteNumberOrZero(anchor?.height))),
      callback: () => settle(null),
    })
  })
}
