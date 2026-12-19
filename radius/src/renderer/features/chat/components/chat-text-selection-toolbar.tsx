import * as React from 'react'
import { createPortal } from 'react-dom'

const MAX_CHAT_TEXT_SELECTION_LENGTH = 20_000
const TOOLBAR_VIEWPORT_INSET_PX = 8
const TOOLBAR_SELECTION_GAP_PX = 7
const TOOLBAR_BUTTON_CLASS_NAME = 'whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:hover:bg-white/10'

interface SelectionRect {
  left: number
  top: number
  bottom: number
}

interface ToolbarSize {
  width: number
  height: number
}

interface ViewportSize {
  width: number
  height: number
}

interface ActiveSelection {
  text: string
  range: Range
  rect: SelectionRect
}

interface ChatTextSelectionToolbarProps {
  children: React.ReactNode
  onAddToChat: (text: string) => void
  /** Omitted on surfaces that cannot open a side chat; the button is then hidden. */
  onAskInSideChat?: (text: string) => void
}

export function normalizeChatTextSelection(text: string): string {
  return text.trim().slice(0, MAX_CHAT_TEXT_SELECTION_LENGTH)
}

export function positionChatTextSelectionToolbar(
  selectionRect: SelectionRect,
  toolbarSize: ToolbarSize,
  viewportSize: ViewportSize,
): { left: number; top: number } {
  const maxLeft = Math.max(
    TOOLBAR_VIEWPORT_INSET_PX,
    viewportSize.width - toolbarSize.width - TOOLBAR_VIEWPORT_INSET_PX,
  )
  const left = Math.min(
    Math.max(selectionRect.left, TOOLBAR_VIEWPORT_INSET_PX),
    maxLeft,
  )
  const aboveTop = selectionRect.top - toolbarSize.height - TOOLBAR_SELECTION_GAP_PX
  const belowTop = selectionRect.bottom + TOOLBAR_SELECTION_GAP_PX
  const maxTop = Math.max(
    TOOLBAR_VIEWPORT_INSET_PX,
    viewportSize.height - toolbarSize.height - TOOLBAR_VIEWPORT_INSET_PX,
  )

  return {
    left,
    top: aboveTop >= TOOLBAR_VIEWPORT_INSET_PX
      ? aboveTop
      : Math.min(Math.max(belowTop, TOOLBAR_VIEWPORT_INSET_PX), maxTop),
  }
}

function nodeInside(root: HTMLElement, node: Node): boolean {
  const element = node.nodeType === Node.TEXT_NODE ? node.parentNode : node
  return Boolean(element && root.contains(element))
}

function firstVisibleRangeRect(range: Range): SelectionRect | null {
  const rect = Array.from(range.getClientRects()).find(
    (candidate) => candidate.width > 0 && candidate.height > 0,
  ) ?? range.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  return { left: rect.left, top: rect.top, bottom: rect.bottom }
}

function readSelection(root: HTMLElement): ActiveSelection | null {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null
  const range = selection.getRangeAt(0)
  if (!nodeInside(root, range.commonAncestorContainer)) return null
  const text = normalizeChatTextSelection(selection.toString())
  const rect = firstVisibleRangeRect(range)
  if (!text || !rect) return null
  return { text, range: range.cloneRange(), rect }
}

function selectionRectsEqual(a: SelectionRect, b: SelectionRect): boolean {
  return a.left === b.left && a.top === b.top && a.bottom === b.bottom
}

function clearDocumentSelection(): void {
  window.getSelection()?.removeAllRanges()
}

export function ChatTextSelectionToolbar({
  children,
  onAddToChat,
  onAskInSideChat,
}: ChatTextSelectionToolbarProps) {
  const rootRef = React.useRef<HTMLDivElement | null>(null)
  const toolbarRef = React.useRef<HTMLDivElement | null>(null)
  const frameRef = React.useRef<number | null>(null)
  const draggingRef = React.useRef(false)
  const [selection, setSelection] = React.useState<ActiveSelection | null>(null)
  const [position, setPosition] = React.useState<{ left: number; top: number } | null>(null)
  const selectionRectRef = React.useRef<SelectionRect | null>(null)
  selectionRectRef.current = selection?.rect ?? null
  const positionRef = React.useRef<{ left: number; top: number } | null>(null)
  positionRef.current = position
  const hasSideChatAction = Boolean(onAskInSideChat)

  const cancelScheduledSelectionRead = React.useCallback(() => {
    if (frameRef.current === null) return
    window.cancelAnimationFrame(frameRef.current)
    frameRef.current = null
  }, [])

  const scheduleSelectionRead = React.useCallback(() => {
    cancelScheduledSelectionRead()
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = null
      const root = rootRef.current
      setSelection(root ? readSelection(root) : null)
    })
  }, [cancelScheduledSelectionRead])

  const updateToolbarPosition = React.useCallback((rect: SelectionRect) => {
    const toolbar = toolbarRef.current
    if (!toolbar) {
      if (positionRef.current !== null) setPosition(null)
      return
    }
    const toolbarRect = toolbar.getBoundingClientRect()
    const nextPosition = positionChatTextSelectionToolbar(
      rect,
      { width: toolbarRect.width, height: toolbarRect.height },
      { width: window.innerWidth, height: window.innerHeight },
    )
    const current = positionRef.current
    if (current && current.left === nextPosition.left && current.top === nextPosition.top) {
      return
    }
    setPosition(nextPosition)
  }, [])

  React.useEffect(() => {
    const root = rootRef.current
    if (!root) return undefined
    const handlePointerDown = () => {
      cancelScheduledSelectionRead()
      draggingRef.current = true
      setSelection(null)
    }
    const handlePointerUp = () => {
      if (!draggingRef.current) return
      draggingRef.current = false
      scheduleSelectionRead()
    }
    const handlePointerCancel = () => {
      draggingRef.current = false
    }
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.shiftKey || event.key === 'Shift') scheduleSelectionRead()
    }
    const dismissCollapsedSelection = () => {
      const current = window.getSelection()
      if (!current || current.isCollapsed) setSelection(null)
    }

    root.addEventListener('pointerdown', handlePointerDown)
    root.addEventListener('keyup', handleKeyUp)
    document.addEventListener('pointerup', handlePointerUp)
    document.addEventListener('pointercancel', handlePointerCancel)
    document.addEventListener('selectionchange', dismissCollapsedSelection)
    return () => {
      root.removeEventListener('pointerdown', handlePointerDown)
      root.removeEventListener('keyup', handleKeyUp)
      document.removeEventListener('pointerup', handlePointerUp)
      document.removeEventListener('pointercancel', handlePointerCancel)
      document.removeEventListener('selectionchange', dismissCollapsedSelection)
      cancelScheduledSelectionRead()
    }
  }, [cancelScheduledSelectionRead, scheduleSelectionRead])

  const selectionRange = selection?.range ?? null

  React.useEffect(() => {
    if (!selectionRange) return undefined
    let rectFrame: number | null = null
    let pendingResize = false
    const updateRangeRect = () => {
      rectFrame = null
      const resized = pendingResize
      pendingResize = false
      const root = rootRef.current
      if (!root || selectionRange.collapsed || !nodeInside(root, selectionRange.commonAncestorContainer)) {
        setSelection(null)
        return
      }
      const rect = firstVisibleRangeRect(selectionRange)
      if (!rect) {
        setSelection(null)
        return
      }
      if (selectionRectRef.current && selectionRectsEqual(selectionRectRef.current, rect)) {
        if (resized) updateToolbarPosition(rect)
        return
      }
      setSelection((current) => (
        current && !selectionRectsEqual(current.rect, rect) ? { ...current, rect } : current
      ))
    }
    const scheduleRectUpdate = (fromResize: boolean) => {
      if (fromResize) pendingResize = true
      if (rectFrame !== null) return
      rectFrame = window.requestAnimationFrame(updateRangeRect)
    }
    const handleResize = () => scheduleRectUpdate(true)
    const handleScroll = () => scheduleRectUpdate(false)
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      clearDocumentSelection()
      setSelection(null)
    }

    window.addEventListener('resize', handleResize)
    document.addEventListener('scroll', handleScroll, true)
    document.addEventListener('keydown', dismissOnEscape)
    return () => {
      window.removeEventListener('resize', handleResize)
      document.removeEventListener('scroll', handleScroll, true)
      document.removeEventListener('keydown', dismissOnEscape)
      if (rectFrame !== null) window.cancelAnimationFrame(rectFrame)
    }
  }, [selectionRange, updateToolbarPosition])

  React.useLayoutEffect(() => {
    if (!selection) {
      if (positionRef.current !== null) setPosition(null)
      return
    }
    updateToolbarPosition(selection.rect)
  }, [selection, hasSideChatAction, updateToolbarPosition])

  const runAction = React.useCallback((action: (text: string) => void) => {
    if (!selection) return
    action(selection.text)
    clearDocumentSelection()
    setSelection(null)
  }, [selection])

  const toolbar = selection
    ? createPortal(
        <div
          ref={toolbarRef}
          role="toolbar"
          aria-label="Selected text actions"
          data-chat-text-selection-toolbar=""
          className="fixed z-[1000] flex items-center gap-0.5 rounded-lg border border-black/10 bg-white p-1 text-neutral-900 shadow-lg dark:border-white/15 dark:bg-neutral-900 dark:text-neutral-100"
          style={position ?? { left: 0, top: 0, visibility: 'hidden' }}
          onPointerDown={(event) => event.preventDefault()}
        >
          <button
            type="button"
            className={TOOLBAR_BUTTON_CLASS_NAME}
            onClick={() => runAction(onAddToChat)}
          >
            Add to chat
          </button>
          {onAskInSideChat ? (
            <button
              type="button"
              className={TOOLBAR_BUTTON_CLASS_NAME}
              onClick={() => runAction(onAskInSideChat)}
            >
              Ask in side chat
            </button>
          ) : null}
        </div>,
        document.body,
      )
    : null

  return (
    <div ref={rootRef} data-chat-text-selection-region="" className="h-full min-h-0">
      {children}
      {toolbar}
    </div>
  )
}
