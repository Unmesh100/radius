import * as React from 'react'
import { ChevronDown, ChevronsRight, Folder, Globe2 } from 'lucide-react'
import type {
  BookmarkContextMenuAction,
  BookmarkFolderMenuItem,
  BookmarkOverflowMenuItem,
} from '@shared/bookmarks/contracts'
import type { BookmarkBarVisibilityPreference } from '@shared/settings/contracts'
import type {
  BookmarkBarBookmark,
  BookmarkBarFolder,
  BookmarkBarItem,
} from '@renderer/features/bookmarks/lib/bookmark-tree'
import {
  ROOT_BOOKMARKS_BAR_ID,
  ROOT_OTHER_BOOKMARKS_ID,
} from '@renderer/features/bookmarks/lib/bookmark-tree'
import {
  ensureFaviconDataUri,
  ensureSavedPageFaviconDataUri,
  getRenderableFaviconSrc,
  type FaviconWebContentsSource,
} from '@renderer/shared/lib/favicon-cache'

export type { BookmarkBarItem } from '@renderer/features/bookmarks/lib/bookmark-tree'

interface BookmarksBarProps {
  items: readonly BookmarkBarItem[]
  onOpenUrl: (url: string) => void
  host?: unknown
  faviconSource?: FaviconWebContentsSource | null
  visibility: BookmarkBarVisibilityPreference
}

const BOOKMARK_OVERFLOW_BUTTON_WIDTH = 34

type BookmarkNode = {
  id: string
  parentId?: string
  url?: string
  title: string
  children?: BookmarkNode[]
}

type BookmarksNamespaceLike = {
  create: (details: { parentId?: string; title: string; url?: string }) => Promise<BookmarkNode>
  update: (id: string, changes: { title?: string; url?: string }) => Promise<BookmarkNode>
  move: (
    id: string,
    destinationOrParentId: { parentId: string; index?: number } | string,
    index?: number,
  ) => Promise<BookmarkNode>
  remove: (id: string) => Promise<void>
}

type BookmarkEditState = {
  item: BookmarkBarItem
  value: string
}

function getBookmarksNamespace(host: unknown): BookmarksNamespaceLike | null {
  if (!host || typeof host !== 'object') return null
  const bookmarks = (host as { bookmarks?: unknown }).bookmarks
  if (!bookmarks || typeof bookmarks !== 'object') return null
  const namespace = bookmarks as Partial<BookmarksNamespaceLike>
  if (
    typeof namespace.update !== 'function' ||
    typeof namespace.create !== 'function' ||
    typeof namespace.move !== 'function' ||
    typeof namespace.remove !== 'function'
  ) {
    return null
  }
  return namespace as BookmarksNamespaceLike
}

function moveBookmark(
  namespace: BookmarksNamespaceLike,
  id: string,
  parentId: string,
): Promise<BookmarkNode> {
  if (namespace.move.length >= 3) return namespace.move(id, parentId)
  return namespace.move(id, { parentId })
}

function bookmarkTitle(bookmark: BookmarkBarBookmark): string {
  return bookmark.title.trim() || bookmark.url
}

function itemTitle(item: BookmarkBarItem): string {
  return item.type === 'bookmark'
    ? bookmarkTitle(item)
    : item.title.trim() || 'Untitled folder'
}

function itemTooltip(item: BookmarkBarItem): string {
  return item.type === 'bookmark' ? item.url : itemTitle(item)
}

function readBookmarkFaviconSrc(bookmark: BookmarkBarBookmark): string | undefined {
  return (
    getRenderableFaviconSrc(bookmark.faviconUrl) ??
    getRenderableFaviconSrc(bookmark.url)
  )
}

function canUseNativeOverflowMenu(): boolean {
  if (typeof window === 'undefined') return false
  return (
    typeof window.browserShell?.showBookmarkOverflowMenu === 'function' &&
    typeof window.browserShell?.hideBookmarkOverflowMenu === 'function'
  )
}

function buildOverflowMenuItems(items: readonly BookmarkBarBookmark[]): BookmarkOverflowMenuItem[] {
  return items.map((bookmark) => {
    return {
      id: bookmark.id,
      title: bookmarkTitle(bookmark),
      url: bookmark.url,
      faviconUrl: readBookmarkFaviconSrc(bookmark) ?? null,
    }
  })
}

async function buildFolderMenuItems(
  items: readonly BookmarkBarItem[],
  faviconSource: FaviconWebContentsSource | null | undefined,
): Promise<BookmarkFolderMenuItem[]> {
  return Promise.all(items.map(async (item): Promise<BookmarkFolderMenuItem> => {
    if (item.type === 'folder') {
      return {
        id: item.id,
        title: itemTitle(item),
        children: await buildFolderMenuItems(item.children, faviconSource),
      }
    }

    const faviconUrl =
      await ensureSavedPageFaviconDataUri(
        item.url,
        faviconSource,
        16,
        [item.faviconUrl],
      ) ??
      await ensureFaviconDataUri(item.faviconUrl) ??
      readBookmarkFaviconSrc(item) ??
      null
    return {
      id: item.id,
      title: bookmarkTitle(item),
      url: item.url,
      faviconUrl,
    }
  }))
}

function findBookmark(items: readonly BookmarkBarItem[], id: string): BookmarkBarBookmark | null {
  for (const item of items) {
    if (item.type === 'bookmark' && item.id === id) return item
    if (item.type === 'folder') {
      const match = findBookmark(item.children, id)
      if (match) return match
    }
  }
  return null
}

function useBookmarkFaviconSrc(
  bookmark: BookmarkBarBookmark,
  faviconSource: FaviconWebContentsSource | null | undefined,
): {
  faviconSrc: string | undefined
  handleFaviconError: () => void
} {
  const pageUrl = bookmark.url
  const rawFavicon = bookmark.faviconUrl
  const faviconStateKey = `${pageUrl}\u0000${rawFavicon ?? ''}\u0000${faviconSource?.id ?? ''}`
  const [state, setState] = React.useState(() => ({
    key: faviconStateKey,
    resolvedSrc: readBookmarkFaviconSrc(bookmark),
    failedSrc: null as string | null,
  }))
  const effectiveState = state.key === faviconStateKey
    ? state
    : {
        key: faviconStateKey,
        resolvedSrc: readBookmarkFaviconSrc(bookmark),
        failedSrc: null,
      }

  if (state.key !== faviconStateKey) {
    setState(effectiveState)
  }

  const faviconSrc = effectiveState.resolvedSrc && effectiveState.failedSrc !== effectiveState.resolvedSrc
    ? effectiveState.resolvedSrc
    : undefined

  React.useEffect(() => {
    let cancelled = false

    const faviconTasks: Array<Promise<string | null>> = []
    if (faviconSource) {
      faviconTasks.push(ensureSavedPageFaviconDataUri(pageUrl, faviconSource))
    }
    if (rawFavicon) {
      faviconTasks.push(ensureFaviconDataUri(rawFavicon))
    }

    if (faviconTasks.length > 0) {
      void Promise.all(faviconTasks).then((results) => {
        if (cancelled) return
        const resolved = readBookmarkFaviconSrc(bookmark)
        const resolvedSrc =
          resolved ??
          results.find((result): result is string => Boolean(result?.startsWith('data:')))
        setState((current) => (
          current.key === faviconStateKey
            ? { ...current, resolvedSrc }
            : current
        ))
      })
    }

    return () => {
      cancelled = true
    }
  }, [bookmark, faviconSource, faviconStateKey, pageUrl, rawFavicon])

  const handleFaviconError = React.useCallback(() => {
    setState((current) => (
      current.resolvedSrc
        ? { ...current, failedSrc: current.resolvedSrc }
        : current
    ))
  }, [])

  return { faviconSrc, handleFaviconError }
}

function BookmarkIcon({
  bookmark,
  faviconSource,
}: {
  bookmark: BookmarkBarBookmark
  faviconSource?: FaviconWebContentsSource | null
}) {
  const { faviconSrc, handleFaviconError } = useBookmarkFaviconSrc(bookmark, faviconSource)

  if (faviconSrc) {
    return (
      <img
        className="browser-bookmarks-bar__icon"
        src={faviconSrc}
        alt=""
        aria-hidden="true"
        decoding="async"
        draggable={false}
        onError={handleFaviconError}
      />
    )
  }

  return (
    <Globe2
      className="browser-bookmarks-bar__icon"
      aria-hidden="true"
    />
  )
}

function BookmarkButton({
  item,
  onOpenUrl,
  onOpenFolder,
  onShowContextMenu,
  editing,
  editValue,
  onEditValueChange,
  onCommitEdit,
  onCancelEdit,
  measureRef,
  faviconSource,
}: {
  item: BookmarkBarItem
  onOpenUrl: (url: string) => void
  onOpenFolder?: (folder: BookmarkBarFolder, element: HTMLElement) => void
  onShowContextMenu?: (event: React.MouseEvent<HTMLElement>, item: BookmarkBarItem) => void
  editing?: boolean
  editValue?: string
  onEditValueChange?: (value: string) => void
  onCommitEdit?: () => void
  onCancelEdit?: () => void
  measureRef?: (element: HTMLElement | null) => void
  faviconSource?: FaviconWebContentsSource | null
}) {
  const title = itemTitle(item)
  const inputRef = React.useRef<HTMLInputElement | null>(null)

  React.useEffect(() => {
    if (!editing) return
    const input = inputRef.current
    input?.focus()
    input?.select()
  }, [editing])

  if (editing) {
    return (
      <div
        ref={measureRef}
        className="browser-bookmarks-bar__item browser-bookmarks-bar__item--editing"
        title={itemTooltip(item)}
        onContextMenu={(event) => onShowContextMenu?.(event, item)}
      >
        {item.type === 'bookmark' ? (
          <BookmarkIcon bookmark={item} faviconSource={faviconSource} />
        ) : (
          <Folder className="browser-bookmarks-bar__icon" aria-hidden="true" />
        )}
        <input
          ref={inputRef}
          className="browser-bookmarks-bar__rename-input"
          aria-label="Bookmark name"
          value={editValue ?? title}
          onChange={(event) => onEditValueChange?.(event.target.value)}
          onBlur={onCommitEdit}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Enter') {
              event.preventDefault()
              onCommitEdit?.()
            } else if (event.key === 'Escape') {
              event.preventDefault()
              onCancelEdit?.()
            }
          }}
          spellCheck={false}
          style={{
            width: `${Math.min(160, Math.max(54, (editValue ?? title).length * 7 + 22))}px`,
          }}
        />
      </div>
    )
  }

  return (
    <button
      ref={measureRef}
      type="button"
      className="browser-bookmarks-bar__item"
      title={itemTooltip(item)}
      aria-haspopup={item.type === 'folder' ? 'menu' : undefined}
      onClick={(event) => {
        if (item.type === 'bookmark') {
          onOpenUrl(item.url)
        } else {
          onOpenFolder?.(item, event.currentTarget)
        }
      }}
      onContextMenu={(event) => onShowContextMenu?.(event, item)}
    >
      {item.type === 'bookmark' ? (
        <BookmarkIcon bookmark={item} faviconSource={faviconSource} />
      ) : (
        <Folder className="browser-bookmarks-bar__icon" aria-hidden="true" />
      )}
      <span className="browser-bookmarks-bar__label">
        {title}
      </span>
      {item.type === 'folder' ? (
        <ChevronDown className="browser-bookmarks-bar__folder-chevron" aria-hidden="true" />
      ) : null}
    </button>
  )
}

function OverflowRenameItem({
  bookmark,
  value,
  onShowContextMenu,
  onValueChange,
  onCommit,
  onCancel,
  faviconSource,
}: {
  bookmark: BookmarkBarBookmark
  value: string
  onShowContextMenu: (event: React.MouseEvent<HTMLElement>, bookmark: BookmarkBarBookmark) => void
  onValueChange: (value: string) => void
  onCommit: () => void
  onCancel: () => void
  faviconSource?: FaviconWebContentsSource | null
}) {
  const inputRef = React.useRef<HTMLInputElement | null>(null)

  React.useEffect(() => {
    const input = inputRef.current
    input?.focus()
    input?.select()
  }, [])

  return (
    <div
      className="browser-bookmarks-bar__overflow-item browser-bookmarks-bar__overflow-item--editing"
      role="none"
      title={itemTooltip(bookmark)}
      onContextMenu={(event) => onShowContextMenu(event, bookmark)}
    >
      <BookmarkIcon bookmark={bookmark} faviconSource={faviconSource} />
      <input
        ref={inputRef}
        className="browser-bookmarks-bar__overflow-rename-input"
        aria-label="Bookmark name"
        value={value}
        onClick={(event) => event.stopPropagation()}
        onChange={(event) => onValueChange(event.target.value)}
        onBlur={onCommit}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter') {
            event.preventDefault()
            onCommit()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            onCancel()
          }
        }}
        spellCheck={false}
      />
    </div>
  )
}

function useVisibleBookmarkCount(items: readonly BookmarkBarItem[]) {
  const containerRef = React.useRef<HTMLDivElement | null>(null)
  const measureRefs = React.useRef<Array<HTMLElement | null>>([])
  const [visibleCount, setVisibleCount] = React.useState(items.length)

  const measure = React.useCallback(() => {
    const container = containerRef.current
    if (!container) return

    const widths = items.map((_, index) => measureRefs.current[index]?.offsetWidth ?? 0)
    let used = 0
    let nextVisibleCount = items.length
    for (let index = 0; index < widths.length; index += 1) {
      const remainingAfterItem = items.length - index - 1
      const reserveOverflow = remainingAfterItem > 0 ? BOOKMARK_OVERFLOW_BUTTON_WIDTH : 0
      if (used + widths[index] + reserveOverflow > container.clientWidth) {
        nextVisibleCount = index
        break
      }
      used += widths[index]
    }

    setVisibleCount(nextVisibleCount)
  }, [items])

  React.useLayoutEffect(() => {
    measureRefs.current = measureRefs.current.slice(0, items.length)
    const frame = window.requestAnimationFrame(measure)
    return () => window.cancelAnimationFrame(frame)
  }, [items, measure])

  React.useEffect(() => {
    const container = containerRef.current
    if (!container || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      window.requestAnimationFrame(measure)
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [measure])

  return { containerRef, measureRefs, visibleCount }
}

export default function BookmarksBar({
  items,
  onOpenUrl,
  host = null,
  faviconSource = null,
  visibility,
}: BookmarksBarProps) {
  const { containerRef, measureRefs, visibleCount } = useVisibleBookmarkCount(items)
  const overflowButtonRef = React.useRef<HTMLButtonElement | null>(null)
  const overflowMenuRef = React.useRef<HTMLDivElement | null>(null)
  const nativeOverflowRequestRef = React.useRef(0)
  const [overflowOpen, setOverflowOpen] = React.useState(false)
  const [renaming, setRenaming] = React.useState<BookmarkEditState | null>(null)
  const visibleItems = items.slice(0, visibleCount)
  const overflowItems = items.slice(visibleCount)
  const effectiveOverflowOpen = overflowOpen && overflowItems.length > 0
  const overflowContainsFolders = overflowItems.some((item) => item.type === 'folder')
  const treeOverflowMenu = overflowContainsFolders &&
    typeof window.browserShell?.showBookmarkFolderMenu === 'function'
  const nativeOverflowMenu = !treeOverflowMenu && canUseNativeOverflowMenu()
  const inlineOverflowOpen = effectiveOverflowOpen && !nativeOverflowMenu && !treeOverflowMenu
  const bookmarksNamespace = getBookmarksNamespace(host)

  React.useEffect(() => {
    if (!effectiveOverflowOpen) return

    const dismissOverflowMenu = () => {
      setOverflowOpen(false)
      if (!nativeOverflowMenu) return
      nativeOverflowRequestRef.current += 1
      void window.browserShell.hideBookmarkOverflowMenu().catch((error) => {
        console.error('[browser-shell] bookmark overflow menu hide failed', error)
      })
    }

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (overflowButtonRef.current?.contains(target)) return
      if (!nativeOverflowMenu && overflowMenuRef.current?.contains(target)) return
      dismissOverflowMenu()
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return
      if (event.key === 'Escape') dismissOverflowMenu()
    }

    window.addEventListener('pointerdown', handlePointerDown, true)
    window.addEventListener('keydown', handleKeyDown, true)

    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true)
      window.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [effectiveOverflowOpen, nativeOverflowMenu])

  const handleOpenOverflowBookmark = React.useCallback((url: string) => {
    setOverflowOpen(false)
    onOpenUrl(url)
  }, [onOpenUrl])

  const handleRenameValueChange = React.useCallback((value: string) => {
    setRenaming((current) => current ? { ...current, value } : current)
  }, [])

  const handleCancelRename = React.useCallback(() => {
    setRenaming(null)
  }, [])

  const handleCommitRename = React.useCallback(() => {
    const edit = renaming
    if (!edit) return
    setRenaming(null)
    const title = edit.value.trim()
    if (!title || title === itemTitle(edit.item)) return
    void bookmarksNamespace?.update(edit.item.id, { title }).catch((error) => {
      console.error('[browser-shell] cv.bookmarks.update title failed', error)
    })
  }, [bookmarksNamespace, renaming])

  const applyContextMenuAction = React.useCallback((
    action: BookmarkContextMenuAction | null,
    item: BookmarkBarItem,
  ) => {
    if (!action || !bookmarksNamespace) return
    if (action === 'rename') {
      setRenaming({ item, value: itemTitle(item) })
      return
    }
    if (action === 'edit-address') {
      if (item.type !== 'bookmark') return
      setRenaming(null)
      void window.browserShell.showBookmarkAddressDialog({ url: item.url })
        .then((result) => {
          if (result.action !== 'save') return
          const url = result.url.trim()
          if (!url || url === item.url) return
          return bookmarksNamespace?.update(item.id, { url })
        })
        .catch((error) => {
          console.error('[browser-shell] bookmark address dialog failed', error)
        })
      return
    }
    if (action === 'move-to-other-bookmarks') {
      void moveBookmark(bookmarksNamespace, item.id, ROOT_OTHER_BOOKMARKS_ID).catch((error) => {
        console.error('[browser-shell] cv.bookmarks.move to Other Bookmarks failed', error)
      })
      return
    }
    if (action === 'new-folder') {
      void window.browserShell.showBookmarkNewFolderDialog()
        .then(async (result) => {
          if (result.action !== 'create') return
          const folder = await bookmarksNamespace.create({
            parentId: ROOT_BOOKMARKS_BAR_ID,
            title: result.title,
          })
          await moveBookmark(bookmarksNamespace, item.id, folder.id)
        })
        .catch((error) => {
          console.error('[browser-shell] create bookmark folder failed', error)
        })
      return
    }
    if (action === 'manage-bookmarks') {
      onOpenUrl('chrome://bookmarks')
      return
    }
    void bookmarksNamespace.remove(item.id).catch((error) => {
      console.error('[browser-shell] cv.bookmarks.remove failed', error)
    })
  }, [bookmarksNamespace, onOpenUrl])

  const handleShowContextMenu = React.useCallback(async (
    event: React.MouseEvent<HTMLElement>,
    item: BookmarkBarItem,
  ) => {
    event.preventDefault()
    event.stopPropagation()
    if (!bookmarksNamespace) return
    try {
      const result = await window.browserShell.showBookmarkContextMenu({
        screenX: event.screenX,
        screenY: event.screenY,
        kind: item.type,
      })
      applyContextMenuAction(result.action, item)
    } catch (error) {
      console.error('[browser-shell] bookmark context menu failed', error)
    }
  }, [applyContextMenuAction, bookmarksNamespace])

  const handleOpenFolder = React.useCallback(async (
    folder: BookmarkBarFolder,
    element: HTMLElement,
  ) => {
    const rect = element.getBoundingClientRect()
    try {
      const menuItems = await buildFolderMenuItems(folder.children, faviconSource)
      const result = await window.browserShell.showBookmarkFolderMenu({
        anchorRect: {
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height,
        },
        items: menuItems,
      })
      if (result.action === 'manage-bookmarks') {
        onOpenUrl('chrome://bookmarks')
        return
      }
      const id = result.id?.trim()
      if (!id) return
      const bookmark = findBookmark(folder.children, id)
      if (bookmark) onOpenUrl(bookmark.url)
    } catch (error) {
      console.error('[browser-shell] bookmark folder menu failed', error)
    }
  }, [faviconSource, onOpenUrl])

  const handleShowBarContextMenu = React.useCallback(async (event: React.MouseEvent<HTMLElement>) => {
    event.preventDefault()
    event.stopPropagation()
    try {
      const result = await window.browserShell.showBookmarkBarContextMenu({
        screenX: event.screenX,
        screenY: event.screenY,
        visibility,
      })
      if (result.action === 'new-folder') {
        const folderResult = await window.browserShell.showBookmarkNewFolderDialog()
        if (folderResult.action === 'create') {
          await bookmarksNamespace?.create({
            parentId: ROOT_BOOKMARKS_BAR_ID,
            title: folderResult.title,
          })
        }
        return
      }
      if (result.action === 'manage-bookmarks') {
        onOpenUrl('chrome://bookmarks')
        return
      }
      if (!result.visibility || result.visibility === visibility) return
      await window.browserShell.updateSettingsPreferences({
        bookmarkBarVisibility: result.visibility,
      })
    } catch (error) {
      console.error('[browser-shell] bookmark bar context menu failed', error)
    }
  }, [bookmarksNamespace, onOpenUrl, visibility])

  const handleToggleOverflowMenu = React.useCallback(() => {
    if (overflowItems.length === 0) return
    if (!nativeOverflowMenu && !treeOverflowMenu) {
      setOverflowOpen((open) => !open)
      return
    }

    if (effectiveOverflowOpen) {
      nativeOverflowRequestRef.current += 1
      setOverflowOpen(false)
      if (nativeOverflowMenu) {
        void window.browserShell.hideBookmarkOverflowMenu().catch((error) => {
          console.error('[browser-shell] bookmark overflow menu hide failed', error)
        })
      }
      return
    }

    const button = overflowButtonRef.current
    if (!button) return
    const requestId = nativeOverflowRequestRef.current + 1
    nativeOverflowRequestRef.current = requestId
    const rect = button.getBoundingClientRect()
    setOverflowOpen(true)

    if (treeOverflowMenu) {
      void buildFolderMenuItems(overflowItems, faviconSource).then((menuItems) => (
        window.browserShell.showBookmarkFolderMenu({
          anchorRect: {
            x: rect.left,
            y: rect.top,
            width: rect.width,
            height: rect.height,
          },
          items: menuItems,
        })
      )).then((result) => {
        if (nativeOverflowRequestRef.current !== requestId) return
        setOverflowOpen(false)
        if (result.action === 'manage-bookmarks') {
          onOpenUrl('chrome://bookmarks')
          return
        }
        const id = result.id?.trim()
        if (!id) return
        const bookmark = findBookmark(overflowItems, id)
        if (bookmark) onOpenUrl(bookmark.url)
      }).catch((error) => {
        if (nativeOverflowRequestRef.current === requestId) setOverflowOpen(false)
        console.error('[browser-shell] bookmark folder overflow menu failed', error)
      })
      return
    }

    const overflowBookmarks = overflowItems.filter(
      (item): item is BookmarkBarBookmark => item.type === 'bookmark',
    )
    const resolvedItems = buildOverflowMenuItems(overflowBookmarks)

    void window.browserShell
      .showBookmarkOverflowMenu({
        anchorRect: {
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height,
        },
        items: resolvedItems,
      })
      .then((result) => {
        if (nativeOverflowRequestRef.current !== requestId) return
        setOverflowOpen(false)
        const id = result.id?.trim()
        const action = result.action
        if (!id || !action) return
        const bookmark = overflowBookmarks.find((candidate) => candidate.id === id)
        if (!bookmark) return
        if (action === 'open') {
          onOpenUrl(bookmark.url)
          return
        }
        applyContextMenuAction(action, bookmark)
      })
      .catch((error) => {
        if (nativeOverflowRequestRef.current === requestId) {
          setOverflowOpen(false)
        }
        console.error('[browser-shell] bookmark overflow menu failed', error)
      })
  }, [
    applyContextMenuAction,
    effectiveOverflowOpen,
    faviconSource,
    nativeOverflowMenu,
    onOpenUrl,
    overflowItems,
    treeOverflowMenu,
  ])

  return (
    <div
      className="browser-bookmarks-bar"
      aria-label="Bookmarks"
      onContextMenu={handleShowBarContextMenu}
    >
      <div
        className="browser-bookmarks-bar__track"
      >
        <div ref={containerRef} className="browser-bookmarks-bar__items">
          {visibleItems.map((item) => (
            <BookmarkButton
              key={item.id}
              item={item}
              onOpenUrl={onOpenUrl}
              onOpenFolder={handleOpenFolder}
              onShowContextMenu={handleShowContextMenu}
              editing={renaming?.item.id === item.id}
              editValue={renaming?.item.id === item.id ? renaming.value : undefined}
              onEditValueChange={handleRenameValueChange}
              onCommitEdit={handleCommitRename}
              onCancelEdit={handleCancelRename}
              faviconSource={faviconSource}
            />
          ))}
          {overflowItems.length > 0 ? (
            <div className="browser-bookmarks-bar__overflow">
              <button
                ref={overflowButtonRef}
                type="button"
                className="browser-bookmarks-bar__more"
                aria-label="Show overflow bookmarks"
                aria-expanded={effectiveOverflowOpen}
                aria-haspopup="menu"
                onClick={handleToggleOverflowMenu}
              >
                <ChevronsRight className="browser-bookmarks-bar__more-icon" aria-hidden="true" />
              </button>
              {inlineOverflowOpen ? (
                <div
                  ref={overflowMenuRef}
                  className="browser-bookmarks-bar__overflow-menu"
                  role="menu"
                >
                  {overflowItems.map((item) => (
                    item.type === 'bookmark' && renaming?.item.id === item.id ? (
                      <OverflowRenameItem
                        key={item.id}
                        bookmark={item}
                        value={renaming.value}
                        onShowContextMenu={handleShowContextMenu}
                        onValueChange={handleRenameValueChange}
                        onCommit={handleCommitRename}
                        onCancel={handleCancelRename}
                        faviconSource={faviconSource}
                      />
                    ) : (
                      <button
                        key={item.id}
                        type="button"
                        className="browser-bookmarks-bar__overflow-item"
                        role="menuitem"
                        title={itemTooltip(item)}
                        aria-haspopup={item.type === 'folder' ? 'menu' : undefined}
                        onClick={(event) => {
                          if (item.type === 'bookmark') {
                            handleOpenOverflowBookmark(item.url)
                          } else {
                            setOverflowOpen(false)
                            handleOpenFolder(item, event.currentTarget)
                          }
                        }}
                        onContextMenu={(event) => handleShowContextMenu(event, item)}
                      >
                        {item.type === 'bookmark' ? (
                          <BookmarkIcon bookmark={item} faviconSource={faviconSource} />
                        ) : (
                          <Folder className="browser-bookmarks-bar__icon" aria-hidden="true" />
                        )}
                        <span className="browser-bookmarks-bar__overflow-label">
                          {itemTitle(item)}
                        </span>
                      </button>
                    )
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
      <div className="browser-bookmarks-bar__measure" aria-hidden="true">
        {items.map((item, index) => (
          <BookmarkButton
            key={item.id}
            item={item}
            onOpenUrl={onOpenUrl}
            measureRef={(element) => {
              measureRefs.current[index] = element
            }}
            faviconSource={faviconSource}
          />
        ))}
      </div>
    </div>
  )
}
