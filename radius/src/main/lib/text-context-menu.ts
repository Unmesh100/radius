import {
  BrowserWindow,
  Menu,
  app,
  shell,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron'

import { t } from '@shared/i18n'
import { OPEN_URL_IN_TAB_EVENT } from '@shared/tabs/open-url-in-tab'

import { electronClipboard } from './electron-clipboard.ts'

/**
 * Show a native text context menu (Cut/Copy/Paste/Select All, plus link and
 * spellcheck affordances) whenever the OS raises a `context-menu` event from
 * any WebContents in the app.
 *
 * Electron does NOT install a default text context menu — you have to do it
 * yourself. Without this handler, right-clicking selected text in any of our
 * renderer surfaces (the chat side panel, settings windows, etc.) is silently
 * a no-op for end users.
 *
 * The menu is built from `params.editFlags` so it tracks Chromium's view of
 * what the focused element supports — `Copy` only shows when there is a
 * selection, `Paste` only when an editable element is focused with clipboard
 * content available, etc.
 */
export function installTextContextMenu(): void {
  app.on('web-contents-created', (_event, wc) => {
    wc.on('context-menu', (_evt, params) => {
      const template = buildTextContextMenuTemplate(wc, params)
      if (template.length === 0) return
      const menu = Menu.buildFromTemplate(template)
      const ownerWindow = BrowserWindow.fromWebContents(wc)
      menu.popup({
        ...(ownerWindow ? { window: ownerWindow } : {}),
        frame: params.frame,
      })
    })
  })
}

export function buildTextContextMenuTemplate(
  wc: WebContents,
  params: ContextMenuParams,
): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = []

  appendLinkItems(items, wc, params)

  // Preserve app-wide editor and selected-text menus first. Fullscreen chat image
  // previews clear accidental selection before the context menu opens, so the
  // image fallback below still provides Copy Image without stealing Copy text.
  if (params.isEditable === true) {
    appendEditableItems(items, wc, params)
  } else if ((params.selectionText ?? '').length > 0) {
    appendSelectionItems(items, params)
  } else if (params.mediaType === 'image') {
    appendImageItems(items, wc, params)
  }

  return trimTrailingSeparators(items)
}

function ownerBrowserWindowForWebContents(wc: WebContents): BrowserWindow | null {
  const direct = BrowserWindow.fromWebContents(wc)
  if (direct && !direct.isDestroyed()) return direct
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue
    const tabs = (window as BrowserWindow & {
      getBrowserTabs?: () => Array<{ webContents?: WebContents | null }>
    }).getBrowserTabs?.() ?? []
    if (tabs.some((tab) => tab.webContents === wc)) return window
  }
  return null
}

function appendLinkItems(
  items: MenuItemConstructorOptions[],
  wc: WebContents,
  params: ContextMenuParams,
): void {
  const linkURL = params.linkURL ?? ''
  if (linkURL.length === 0) return

  items.push(
    {
      label: t('contextMenu.text.openLinkInNewTab'),
      click: () => {
        const ownerWindow = ownerBrowserWindowForWebContents(wc)
        if (ownerWindow && !ownerWindow.webContents.isDestroyed()) {
          ownerWindow.webContents.send(OPEN_URL_IN_TAB_EVENT, { url: linkURL, active: true })
          return
        }
        void shell.openExternal(linkURL)
      },
    },
    {
      label: t('contextMenu.text.copyLink'),
      click: () => {
        void electronClipboard.writeText(linkURL).catch(() => undefined)
      },
    },
    { type: 'separator' },
  )
}

function appendImageItems(
  items: MenuItemConstructorOptions[],
  wc: WebContents,
  params: ContextMenuParams,
): void {
  const copyImageAt = (
    wc as WebContents & { copyImageAt?: (x: number, y: number) => void }
  ).copyImageAt
  const srcURL = params.srcURL ?? ''
  const canCopyImage = typeof copyImageAt === 'function'

  items.push({
    label: t('contextMenu.text.copyImage'),
    enabled: canCopyImage,
    click: () => {
      if (!canCopyImage) return
      copyImageAt.call(wc, params.x, params.y)
    },
  })

  if (srcURL.length > 0 && !srcURL.toLowerCase().startsWith('data:')) {
    items.push({
      label: t('contextMenu.text.copyImageAddress'),
      click: () => {
        void electronClipboard.writeText(srcURL).catch(() => undefined)
      },
    })
  }

  items.push({ type: 'separator' })
}

function appendEditableItems(
  items: MenuItemConstructorOptions[],
  wc: WebContents,
  params: ContextMenuParams,
): void {
  const { editFlags } = params

  appendSpellingSuggestions(items, wc, params)

  items.push(
    { label: t('contextMenu.text.undo'), enabled: editFlags.canUndo, role: 'undo' },
    { label: t('contextMenu.text.redo'), enabled: editFlags.canRedo, role: 'redo' },
    { type: 'separator' },
    { label: t('contextMenu.text.cut'), enabled: editFlags.canCut, role: 'cut' },
    { label: t('contextMenu.text.copy'), enabled: editFlags.canCopy, role: 'copy' },
    { label: t('contextMenu.text.paste'), enabled: editFlags.canPaste, role: 'paste' },
    { label: t('contextMenu.text.selectAll'), enabled: editFlags.canSelectAll, role: 'selectAll' },
  )
}

function appendSpellingSuggestions(
  items: MenuItemConstructorOptions[],
  wc: WebContents,
  params: ContextMenuParams,
): void {
  if (!params.misspelledWord || !params.dictionarySuggestions?.length) return

  for (const suggestion of params.dictionarySuggestions.slice(0, MAX_SPELLING_SUGGESTIONS)) {
    items.push({
      label: suggestion,
      click: () => wc.replaceMisspelling(suggestion),
    })
  }
  items.push({ type: 'separator' })
}

function appendSelectionItems(
  items: MenuItemConstructorOptions[],
  params: ContextMenuParams,
): void {
  const { editFlags } = params
  items.push(
    { label: t('contextMenu.text.copy'), enabled: editFlags.canCopy, role: 'copy' },
    { label: t('contextMenu.text.selectAll'), enabled: editFlags.canSelectAll, role: 'selectAll' },
  )
}

function trimTrailingSeparators(
  items: MenuItemConstructorOptions[],
): MenuItemConstructorOptions[] {
  while (items.length > 0 && items[items.length - 1].type === 'separator') {
    items.pop()
  }
  return items
}

const MAX_SPELLING_SUGGESTIONS = 5
