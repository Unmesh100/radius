'use client'

import * as React from 'react'
import { EditorContent, useEditor, type Editor, type UseEditorOptions } from '@tiptap/react'
import Placeholder from '@tiptap/extension-placeholder'
import StarterKit from '@tiptap/starter-kit'

import { useToolHostContext } from '../tools/ToolHostContext'
import { observeReadOnlyOverflow } from './observeReadOnlyOverflow'
import { ComposerLinkMenu } from './ComposerLinkMenu'
import { createComposerLinkDecorations } from './composerLinkDecorations'
import { parsePastedLinkContent, shouldAutoLinkComposerUrl } from './pastedLinks'

type TipTapEditorProps = {
  value: string
  onChange: (value: string) => void
  onContentChange?: (content: { text: string; html: string }) => void
  onLongTextPaste?: (text: string) => boolean | void
  placeholder?: string
  disabled?: boolean
  onKeyDown?: (event: KeyboardEvent) => boolean | void
  className?: string
  editorRef?: React.MutableRefObject<Editor | null>
  workspacePath?: string
  onEditorReady?: (editor: Editor) => void | (() => void)
  htmlValue?: string
  onFocus?: () => void
  onBlur?: () => void
  onOpenLink?: (href: string) => boolean
  readOnlyMaxHeight?: number | null
  /**
   * Collapsible read-only mode. When set (and `disabled`), the editor clamps its
   * height to this value while collapsed, removes the clamp while `readOnlyExpanded`,
   * and reports — via `onReadOnlyOverflowChange` — whether the content exceeds the
   * collapsed height, so the consumer can render a show-more affordance without
   * reaching into the editor's DOM. Takes precedence over `readOnlyMaxHeight`.
   */
  readOnlyCollapsedMaxHeight?: number
  readOnlyExpanded?: boolean
  onReadOnlyOverflowChange?: (overflowing: boolean) => void
  extensions?: UseEditorOptions['extensions']
  immediatelyRender?: boolean
}

type ChatInputEditorStorage = {
  chatInput?: {
    workspacePath?: string
  }
}

const MAX_HEIGHT_PX = 180
const BASE_HEIGHT_PX = 32
const READ_ONLY_MAX_HEIGHT_PX = 60

function createDefaultExtensions(placeholder: string): UseEditorOptions['extensions'] {
  const defaultExtensions = [
    StarterKit.configure({
      heading: false,
      blockquote: false,
      codeBlock: false,
      horizontalRule: false,
      bulletList: false,
      orderedList: false,
      listItem: false,
      bold: false,
      italic: false,
      strike: false,
      code: false,
      hardBreak: {},
      link: {
        enableClickSelection: false,
        HTMLAttributes: {
          'data-chat-composer-link': '',
        },
        openOnClick: false,
        shouldAutoLink: shouldAutoLinkComposerUrl,
      },
    }),
    Placeholder.configure({
      placeholder,
    }),
  ] satisfies NonNullable<UseEditorOptions['extensions']>

  return defaultExtensions
}

function getChatInputEditorStorage(editor: Editor): NonNullable<ChatInputEditorStorage['chatInput']> {
  const storage = editor.storage as ChatInputEditorStorage
  storage.chatInput ??= {}
  return storage.chatInput
}

export function TipTapEditor({
  value,
  onChange,
  onContentChange,
  onLongTextPaste,
  placeholder = 'Plan, @ for context, / for skills, ...',
  disabled = false,
  onKeyDown,
  className = 'app-selection-surface chat-input-scroll w-full bg-transparent px-1 py-2.5 text-[15px] text-neutral-900 placeholder:text-neutral-400 focus:outline-none dark:text-neutral-100 dark:placeholder:text-neutral-500 disabled:opacity-50 disabled:cursor-not-allowed resize-none overflow-y-auto',
  editorRef,
  workspacePath,
  onEditorReady,
  htmlValue,
  onFocus,
  onBlur,
  onOpenLink,
  readOnlyMaxHeight,
  readOnlyCollapsedMaxHeight,
  readOnlyExpanded = false,
  onReadOnlyOverflowChange,
  extensions,
  immediatelyRender = false,
}: TipTapEditorProps) {
  const containerRef = React.useRef<HTMLDivElement | null>(null)
  const onLongTextPasteRef = React.useRef(onLongTextPaste)
  const onEditorReadyRef = React.useRef(onEditorReady)
  const { openLinkHref: hostOpenLinkHref } = useToolHostContext()
  const resolvedOpenLink = onOpenLink ?? hostOpenLinkHref

  React.useEffect(() => {
    onLongTextPasteRef.current = onLongTextPaste
  }, [onLongTextPaste])

  React.useEffect(() => {
    onEditorReadyRef.current = onEditorReady
  }, [onEditorReady])

  const editor = useEditor({
    immediatelyRender,
    extensions: extensions ?? createDefaultExtensions(placeholder),
    content: htmlValue || value || '',
    editable: !disabled,
    onFocus: () => onFocus?.(),
    onBlur: () => onBlur?.(),
    onUpdate: ({ editor: currentEditor }) => {
      const text = currentEditor.getText()
      onChange(text)
      onContentChange?.({ text, html: currentEditor.getHTML() })
    },
    editorProps: {
      attributes: {
        class: className,
      },
      decorations: createComposerLinkDecorations,
      handlePaste: (view, event) => {
        if (event.defaultPrevented) return true

        const clipboardData = event.clipboardData
        if (!clipboardData) return false

        const text = clipboardData.getData('text/plain')
        if (!text) return false

        if (onLongTextPasteRef.current?.(text)) {
          event.preventDefault()
          return true
        }

        event.preventDefault()

        const linkMark = view.state.schema.marks.link
        const pastedContent = linkMark ? parsePastedLinkContent(text) : { text, ranges: [] }
        if (!linkMark || pastedContent.ranges.length === 0) {
          view.dispatch(view.state.tr.insertText(text))
          return true
        }

        const { from, to } = view.state.selection
        let transaction = view.state.tr.insertText(pastedContent.text, from, to)
        for (const range of pastedContent.ranges) {
          transaction = transaction.addMark(
            from + range.from,
            from + range.to,
            linkMark.create({ href: range.href }),
          )
        }
        transaction = transaction.removeStoredMark(linkMark)
        view.dispatch(transaction)
        return true
      },
    },
    onCreate: ({ editor: currentEditor }) => {
      getChatInputEditorStorage(currentEditor).workspacePath = workspacePath
    },
  })

  React.useEffect(() => {
    if (!editor) return
    let registered = false
    let registration = 0
    let release: void | (() => void)
    const unregister = () => {
      if (!registered) return
      registered = false
      registration += 1
      const cleanup = release
      release = undefined
      if (editorRef?.current === editor) editorRef.current = null
      cleanup?.()
    }
    const register = () => {
      if (registered || editor.isDestroyed || !editor.view.dom.isConnected) return
      registered = true
      const currentRegistration = ++registration
      if (editorRef) editorRef.current = editor
      const cleanup = onEditorReadyRef.current?.(editor)
      if (registered && currentRegistration === registration) release = cleanup
      else cleanup?.()
    }
    editor.on('mount', register)
    editor.on('unmount', unregister)
    editor.on('destroy', unregister)
    register()
    return () => {
      editor.off('mount', register)
      editor.off('unmount', unregister)
      editor.off('destroy', unregister)
      unregister()
    }
  }, [editor, editorRef])

  React.useEffect(() => {
    if (!editor) return
    if (workspacePath) {
      getChatInputEditorStorage(editor).workspacePath = workspacePath
    }
  }, [editor, workspacePath])

  React.useEffect(() => {
    if (!editor) return

    // A boot handoff or user edit can replace this document before the queued
    // props synchronization runs. That edit is newer than these props; do not
    // briefly erase it (or clobber input typed during hydration) with old state.
    const documentAtSchedule = editor.state.doc
    const timeoutId = window.setTimeout(() => {
      if (editor.isDestroyed || editor.state.doc !== documentAtSchedule) return
      if (htmlValue !== undefined) {
        const currentHTML = editor.getHTML()
        if (htmlValue !== currentHTML) {
          editor.commands.setContent(htmlValue || '', { emitUpdate: false })
        }
      } else {
        const currentText = editor.getText()
        if (value !== currentText) {
          editor.commands.setContent(value || '', { emitUpdate: false })
        }
      }
    }, 0)

    return () => window.clearTimeout(timeoutId)
  }, [editor, value, htmlValue])

  React.useEffect(() => {
    if (!editor) return
    // Editable state is not a content edit. TipTap emits onUpdate by default,
    // which can publish the initial empty document before restored value sync.
    editor.setEditable(!disabled, false)
  }, [disabled, editor])

  React.useLayoutEffect(() => {
    if (!disabled || !editor) return

    const container = containerRef.current
    if (!container) return
    const editorEl = container.querySelector('.ProseMirror') as HTMLElement | null
    if (!editorEl) return

    const collapsible = readOnlyCollapsedMaxHeight != null
    if ((collapsible && readOnlyExpanded) || (!collapsible && readOnlyMaxHeight === null)) {
      editorEl.style.maxHeight = 'none'
      editorEl.style.overflowY = 'visible'
    } else if (collapsible) {
      editorEl.style.maxHeight = `${readOnlyCollapsedMaxHeight}px`
      editorEl.style.overflowY = 'hidden'
    } else {
      const maxHeight = readOnlyMaxHeight ?? READ_ONLY_MAX_HEIGHT_PX
      editorEl.style.maxHeight = `${maxHeight}px`
      editorEl.style.overflowY = 'hidden'
    }
    editorEl.style.minHeight = 'auto'
    editorEl.style.height = 'auto'
  }, [disabled, editor, value, htmlValue, readOnlyMaxHeight, readOnlyCollapsedMaxHeight, readOnlyExpanded])

  React.useEffect(() => {
    if (!disabled || !editor || readOnlyCollapsedMaxHeight == null || !onReadOnlyOverflowChange) return
    const element = containerRef.current?.querySelector<HTMLElement>('.ProseMirror')
    if (!element) return
    return observeReadOnlyOverflow(element, readOnlyCollapsedMaxHeight, onReadOnlyOverflowChange)
  }, [disabled, editor, value, htmlValue, readOnlyCollapsedMaxHeight, onReadOnlyOverflowChange])

  React.useLayoutEffect(() => {
    if (disabled || !editor) return

    const container = containerRef.current
    if (!container) return

    const editorEl = container.querySelector('.ProseMirror') as HTMLElement | null
    if (!editorEl) return

    editorEl.style.minHeight = `${BASE_HEIGHT_PX}px`
    editorEl.style.maxHeight = `${MAX_HEIGHT_PX}px`
    editorEl.style.height = 'auto'
    editorEl.style.overflowY = 'auto'
  }, [disabled, editor])

  React.useEffect(() => {
    if (!editor) return

    const handleTipTapKeyDown = (_view: unknown, event: KeyboardEvent) => {
      if (event.key === 'Enter' && event.shiftKey) {
        ;(editor.commands as typeof editor.commands & { setHardBreak?: () => boolean }).setHardBreak?.()
        return true
      }

      return onKeyDown?.(event) === true
    }

    editor.setOptions({
      editorProps: {
        ...editor.options.editorProps,
        handleKeyDown: handleTipTapKeyDown,
      },
    })
  }, [editor, onKeyDown])

  return (
    <div ref={containerRef}>
      {editor ? (
        <>
          <EditorContent editor={editor} />
          {!disabled ? <ComposerLinkMenu editor={editor} onOpenLink={resolvedOpenLink} /> : null}
        </>
      ) : null}
    </div>
  )
}
