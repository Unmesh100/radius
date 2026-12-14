import * as React from 'react'

type TabGroupNameInlineEditorProps = {
  ariaLabel: string
  className: string
  defaultValue: string
  onCancel: () => void
  onCommit: (value: string) => void
}

function isEditableElement(element: Element | null): boolean {
  return element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLElement && element.isContentEditable)
}

export function TabGroupNameInlineEditor({
  ariaLabel,
  className,
  defaultValue,
  onCancel,
  onCommit,
}: TabGroupNameInlineEditorProps) {
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const finishedRef = React.useRef(false)

  React.useEffect(() => {
    const focusAndSelect = (force = false) => {
      const input = inputRef.current
      if (!input) return
      const activeElement = document.activeElement
      if (!force && activeElement !== input && isEditableElement(activeElement)) return
      input.focus({ preventScroll: true })
      input.select()
    }

    focusAndSelect(true)

    const frameId = window.requestAnimationFrame(() => focusAndSelect())
    const timeoutId = window.setTimeout(() => focusAndSelect(), 0)

    return () => {
      window.cancelAnimationFrame(frameId)
      window.clearTimeout(timeoutId)
    }
  }, [])

  const commit = React.useCallback((value: string) => {
    if (finishedRef.current) return
    finishedRef.current = true
    onCommit(value)
  }, [onCommit])

  const cancel = React.useCallback(() => {
    if (finishedRef.current) return
    finishedRef.current = true
    onCancel()
  }, [onCancel])

  return (
    <input
      ref={inputRef}
      aria-label={ariaLabel}
      className={className}
      defaultValue={defaultValue}
      autoFocus
      spellCheck={false}
      onBlur={(event) => commit(event.currentTarget.value)}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') {
          event.preventDefault()
          commit(event.currentTarget.value)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          cancel()
        }
      }}
      onPointerDown={(event) => event.stopPropagation()}
    />
  )
}
