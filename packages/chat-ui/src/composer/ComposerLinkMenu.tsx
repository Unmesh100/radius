import * as React from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRight, Check, Link2, Pencil } from 'lucide-react'
import type { Editor } from '@tiptap/react'

import { normalizeComposerLinkHref } from './pastedLinks'

type ComposerLinkMenuProps = {
  editor: Editor
  onOpenLink?: (href: string) => boolean
}

type LinkEditState = {
  kind: 'text' | 'href'
  value: string
}

type LinkTarget = {
  element: HTMLAnchorElement
  href: string
  from: number
  to: number
  attrs: Record<string, unknown>
}

type LinkRect = {
  left: number
  right: number
  top: number
  bottom: number
}

type MenuSize = {
  width: number
  height: number
}

type ViewportSize = {
  width: number
  height: number
}

type LinkMenuThemeStyle = React.CSSProperties & {
  '--chat-input-send-bg'?: string
  '--chat-input-send-bg-hover'?: string
  '--chat-input-send-fg'?: string
}

const MENU_VIEWPORT_INSET_PX = 8
const MENU_LINK_GAP_PX = 7
const MENU_CLASS_NAME =
  'fixed z-[1000] flex items-center gap-0.5 rounded-lg border border-black/10 bg-white p-1 text-neutral-900 shadow-lg dark:border-white/15 dark:bg-neutral-900 dark:text-neutral-100'
const EDIT_MENU_CLASS_NAME =
  'fixed z-[1000] w-[28rem] max-w-[calc(100vw-1rem)] rounded-full border border-black/10 bg-white p-1 pl-3 text-neutral-900 shadow-lg dark:border-white/15 dark:bg-neutral-900 dark:text-neutral-100'
const MENU_BUTTON_CLASS_NAME =
  'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:hover:bg-white/10'

export function positionComposerLinkMenu(
  linkRect: LinkRect,
  menuSize: MenuSize,
  viewportSize: ViewportSize,
): { left: number; top: number } {
  const maxLeft = Math.max(
    MENU_VIEWPORT_INSET_PX,
    viewportSize.width - menuSize.width - MENU_VIEWPORT_INSET_PX,
  )
  const linkCenter = linkRect.left + ((linkRect.right - linkRect.left) / 2)
  const centeredLeft = linkCenter - (menuSize.width / 2)
  const left = Math.min(Math.max(centeredLeft, MENU_VIEWPORT_INSET_PX), maxLeft)
  const aboveTop = linkRect.top - menuSize.height - MENU_LINK_GAP_PX
  const belowTop = linkRect.bottom + MENU_LINK_GAP_PX
  const maxTop = Math.max(
    MENU_VIEWPORT_INSET_PX,
    viewportSize.height - menuSize.height - MENU_VIEWPORT_INSET_PX,
  )

  return {
    left,
    top: aboveTop >= MENU_VIEWPORT_INSET_PX
      ? aboveTop
      : Math.min(Math.max(belowTop, MENU_VIEWPORT_INSET_PX), maxTop),
  }
}

function composerLinkFromEventTarget(target: EventTarget | null, editorRoot: HTMLElement): HTMLAnchorElement | null {
  if (!(target instanceof Element)) return null
  const link = target.closest('a[data-chat-composer-link][href]')
  if (!link || link.tagName !== 'A' || !editorRoot.contains(link)) return null
  return link as HTMLAnchorElement
}

function linkMarkAttributes(
  editor: Editor,
  from: number,
  to: number,
  href: string,
): Record<string, unknown> {
  let attrs: Record<string, unknown> = { href }
  let found = false

  editor.state.doc.nodesBetween(from, to, (node) => {
    if (found || !node.isText) return
    const linkMark = node.marks.find((mark) => mark.type.name === 'link')
    if (!linkMark) return
    attrs = { ...linkMark.attrs, href }
    found = true
  })

  return attrs
}

function linkTargetFromElement(editor: Editor, element: HTMLAnchorElement): LinkTarget | null {
  const href = element.getAttribute('href')?.trim()
  if (!href) return null

  try {
    const firstPosition = editor.view.posAtDOM(element, 0)
    const lastPosition = editor.view.posAtDOM(element, element.childNodes.length)
    const from = Math.min(firstPosition, lastPosition)
    const to = Math.max(firstPosition, lastPosition)
    if (to <= from) return null
    return {
      element,
      href,
      from,
      to,
      attrs: linkMarkAttributes(editor, from, to, href),
    }
  } catch {
    return null
  }
}

function openWebLinkFallback(href: string): void {
  try {
    const url = new URL(href)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return
    window.open(url.href, '_blank', 'noopener,noreferrer')
  } catch {
    // Local and host deep links require the injected chat navigation handler.
  }
}

export function ComposerLinkMenu({ editor, onOpenLink }: ComposerLinkMenuProps) {
  const menuRef = React.useRef<HTMLDivElement | null>(null)
  const [target, setTarget] = React.useState<LinkTarget | null>(null)
  const [editState, setEditState] = React.useState<LinkEditState | null>(null)
  const [position, setPosition] = React.useState<{ left: number; top: number } | null>(null)

  const menuThemeStyle = React.useMemo<LinkMenuThemeStyle>(() => {
    if (!target || typeof window === 'undefined') return {}
    const editorStyle = window.getComputedStyle(editor.view.dom)
    const sendBackground = editorStyle.getPropertyValue('--chat-input-send-bg').trim()
    const sendBackgroundHover = editorStyle.getPropertyValue('--chat-input-send-bg-hover').trim()
    const sendForeground = editorStyle.getPropertyValue('--chat-input-send-fg').trim()

    return {
      ...(sendBackground ? { '--chat-input-send-bg': sendBackground } : {}),
      ...(sendBackgroundHover ? { '--chat-input-send-bg-hover': sendBackgroundHover } : {}),
      ...(sendForeground ? { '--chat-input-send-fg': sendForeground } : {}),
    }
  }, [editor, target])

  React.useEffect(() => {
    const editorRoot = editor.view?.dom
    if (!editorRoot) return undefined

    const handleLinkPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      const link = composerLinkFromEventTarget(event.target, editorRoot)
      if (!link) return
      const nextTarget = linkTargetFromElement(editor, link)
      if (!nextTarget) return

      // Run before ProseMirror's pointer handling so opening the action menu
      // does not replace the caret with a highlighted link selection.
      event.preventDefault()
      event.stopPropagation()
      setPosition(null)
      setEditState(null)
      setTarget(nextTarget)
    }

    editorRoot.addEventListener('pointerdown', handleLinkPointerDown, true)
    return () => editorRoot.removeEventListener('pointerdown', handleLinkPointerDown, true)
  }, [editor])

  const updatePosition = React.useCallback(() => {
    const menu = menuRef.current
    if (!target || !menu || !target.element.isConnected) return
    const linkRect = target.element.getBoundingClientRect()
    const menuRect = menu.getBoundingClientRect()
    setPosition(positionComposerLinkMenu(
      linkRect,
      { width: menuRect.width, height: menuRect.height },
      { width: window.innerWidth, height: window.innerHeight },
    ))
  }, [target])

  React.useLayoutEffect(() => {
    if (!target) {
      setPosition(null)
      return
    }
    setPosition(null)
    updatePosition()
  }, [editState?.kind, target, updatePosition])

  React.useEffect(() => {
    if (!target) return undefined
    const activeLink = target.element
    activeLink.setAttribute('data-chat-composer-link-active', '')

    return () => activeLink.removeAttribute('data-chat-composer-link-active')
  }, [target])

  React.useEffect(() => {
    if (!target) return undefined
    const dismissOutside = (event: PointerEvent) => {
      const eventTarget = event.target
      if (eventTarget instanceof Node && (
        menuRef.current?.contains(eventTarget)
        || target.element.contains(eventTarget)
      )) return
      setTarget(null)
      setEditState(null)
    }
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.isComposing || event.key !== 'Escape') return
      setTarget(null)
      setEditState(null)
    }

    window.addEventListener('resize', updatePosition)
    document.addEventListener('scroll', updatePosition, true)
    document.addEventListener('pointerdown', dismissOutside, true)
    document.addEventListener('keydown', dismissOnEscape)
    return () => {
      window.removeEventListener('resize', updatePosition)
      document.removeEventListener('scroll', updatePosition, true)
      document.removeEventListener('pointerdown', dismissOutside, true)
      document.removeEventListener('keydown', dismissOnEscape)
    }
  }, [target, updatePosition])

  const beginEdit = React.useCallback((kind: LinkEditState['kind']) => {
    if (!target) return
    setEditState({
      kind,
      value: kind === 'text'
        ? editor.state.doc.textBetween(target.from, target.to)
        : target.href,
    })
  }, [editor, target])

  const handleOpen = React.useCallback(() => {
    if (!target) return
    if (onOpenLink?.(target.href) !== true) openWebLinkFallback(target.href)
    setTarget(null)
    setEditState(null)
  }, [onOpenLink, target])

  const handleCancel = React.useCallback(() => {
    setEditState(null)
  }, [])

  const handleSubmit = React.useCallback((event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!editState || !target) return

    const value = editState.value.trim()
    if (!value) return

    if (editState.kind === 'text') {
      editor
        .chain()
        .focus()
        .insertContentAt(
          { from: target.from, to: target.to },
          {
            type: 'text',
            text: value,
            marks: [{ type: 'link', attrs: target.attrs }],
          },
        )
        .setTextSelection(target.from + value.length)
        .run()
    } else {
      const href = normalizeComposerLinkHref(value)
      if (!href) return
      editor
        .chain()
        .focus()
        .setTextSelection({ from: target.from, to: target.to })
        .setLink({ ...target.attrs, href })
        .setTextSelection(target.to)
        .run()
    }

    setTarget(null)
    setEditState(null)
  }, [editState, editor, target])

  const handleInputKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    handleCancel()
  }, [handleCancel])

  if (!target || typeof document === 'undefined') return null

  return createPortal(
    <div
      ref={menuRef}
      role="toolbar"
      aria-label="Link actions"
      data-chat-composer-link-menu=""
      className={editState ? EDIT_MENU_CLASS_NAME : MENU_CLASS_NAME}
      style={{
        ...menuThemeStyle,
        ...(position ?? { left: 0, top: 0, visibility: 'hidden' }),
      }}
    >
      {editState ? (
        <form
          className="flex w-full items-center gap-2"
          data-chat-composer-link-editor=""
          onSubmit={handleSubmit}
        >
          <input
            autoFocus
            aria-label={editState.kind === 'text' ? 'Link text' : 'Link URL'}
            className="h-8 min-w-0 flex-1 bg-transparent px-1 text-sm leading-5 text-neutral-900 outline-none placeholder:text-neutral-400 dark:text-neutral-100 dark:placeholder:text-neutral-500"
            value={editState.value}
            onChange={(event) => setEditState((current) => current
              ? { ...current, value: event.target.value }
              : current)}
            onKeyDown={handleInputKeyDown}
          />
          <button
            type="submit"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--chat-input-send-bg)] text-[var(--chat-input-send-fg)] transition-colors hover:bg-[var(--chat-input-send-bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--chat-input-send-bg)]"
            aria-label="Save link changes"
          >
            <Check className="size-4" strokeWidth={1.8} />
          </button>
        </form>
      ) : (
        <>
          <button type="button" className={MENU_BUTTON_CLASS_NAME} onClick={handleOpen}>
            <ArrowUpRight className="size-3.5" />
            Open link
          </button>
          <button type="button" className={MENU_BUTTON_CLASS_NAME} onClick={() => beginEdit('text')}>
            <Pencil className="size-3.5" />
            Edit text
          </button>
          <button type="button" className={MENU_BUTTON_CLASS_NAME} onClick={() => beginEdit('href')}>
            <Link2 className="size-3.5" />
            Edit link
          </button>
        </>
      )}
    </div>,
    document.body,
  )
}
