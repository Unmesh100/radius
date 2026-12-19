import {
  BrowserWindow,
  Menu,
  ipcMain,
  type MenuItemConstructorOptions,
} from 'electron'

import { t } from '@shared/i18n'
import {
  NAVIGATION_HISTORY_MENU_SHOW_CHANNEL,
  type NavigationHistoryMenuEntry,
  type NavigationHistoryMenuShowRequest,
  type NavigationHistoryMenuShowResponse,
} from '@shared/navigation/contracts'

const MAX_MENU_LABEL_LENGTH = 90
const MAX_MENU_ENTRIES = 40

function finiteNumberOrDefault(value: unknown, fallback: number): number {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function popupMenuPosition(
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

function normalizeMenuEntry(entry: unknown): NavigationHistoryMenuEntry | null {
  if (!entry || typeof entry !== 'object') return null
  const record = entry as Record<string, unknown>
  const index = Number(record.index)
  if (!Number.isInteger(index) || index < 0) return null
  const rawTitle = String(record.title ?? '').trim()
  const rawUrl = String(record.url ?? '').trim()
  const title = rawTitle || rawUrl || t('contextMenu.navigationHistory.untitled')
  const faviconUrl =
    typeof record.faviconUrl === 'string' && record.faviconUrl.trim()
      ? record.faviconUrl.trim()
      : null
  return {
    index,
    title,
    url: rawUrl,
    ...(faviconUrl ? { faviconUrl } : {}),
  }
}

function menuLabelForEntry(entry: NavigationHistoryMenuEntry): string {
  const label = entry.title.trim() || entry.url.trim() || t('contextMenu.navigationHistory.untitled')
  return label.length > MAX_MENU_LABEL_LENGTH
    ? `${label.slice(0, MAX_MENU_LABEL_LENGTH - 3)}...`
    : label
}

export function buildNavigationHistoryMenuItems(
  request: NavigationHistoryMenuShowRequest,
  resolveResult: (result: NavigationHistoryMenuShowResponse) => void,
): MenuItemConstructorOptions[] {
  const entries = (Array.isArray(request?.entries) ? request.entries : [])
    .map(normalizeMenuEntry)
    .filter((entry): entry is NavigationHistoryMenuEntry => entry !== null)
    .slice(0, MAX_MENU_ENTRIES)

  if (entries.length === 0) {
    return []
  }

  const items: MenuItemConstructorOptions[] = entries.map((entry) => ({
    label: menuLabelForEntry(entry),
    click: () => resolveResult({ index: entry.index }),
  }))

  if (request?.direction === 'back') {
    items.push(
      { type: 'separator' },
      {
        label: t('contextMenu.navigationHistory.showFullHistory'),
        click: () => resolveResult({ index: null, action: 'show-full-history' }),
      },
    )
  }

  return items
}

export function registerNavigationHistoryMenuHandlers(): void {
  ipcMain.handle(
    NAVIGATION_HISTORY_MENU_SHOW_CHANNEL,
    async (
      event,
      request: NavigationHistoryMenuShowRequest,
    ): Promise<NavigationHistoryMenuShowResponse> => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      if (!sourceWindow || sourceWindow.isDestroyed()) {
        return { index: null }
      }

      let didResolve = false
      return new Promise<NavigationHistoryMenuShowResponse>((resolve) => {
        const resolveResult = (result: NavigationHistoryMenuShowResponse) => {
          if (didResolve) return
          didResolve = true
          resolve(result)
        }
        const items = buildNavigationHistoryMenuItems(request, resolveResult)
        if (items.length === 0) {
          resolveResult({ index: null })
          return
        }

        const menu = Menu.buildFromTemplate(items)
        menu.popup({
          window: sourceWindow,
          ...popupMenuPosition(sourceWindow, request?.screenX, request?.screenY),
          callback: () => resolveResult({ index: null }),
        })
      })
    },
  )
}
