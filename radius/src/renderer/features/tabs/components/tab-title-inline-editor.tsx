import * as React from 'react'

export interface TabTitleInlineEditorProps {
  ariaLabel: string
  className: string
  value: string
  onCancel: () => void
  onChange: (value: string) => void
  onCommit: (value: string) => void
}

export function TabTitleInlineEditor({
  ariaLabel,
  className,
  value,
  onCancel,
  onChange,
  onCommit,
}: TabTitleInlineEditorProps) {
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const cancelingRef = React.useRef(false)

  React.useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  return (
    <input
      ref={inputRef}
      aria-label={ariaLabel}
      className={className}
      spellCheck={false}
      value={value}
      onBlur={() => {
        if (cancelingRef.current) return
        onCommit(value)
      }}
      onChange={(event) => onChange(event.target.value)}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') {
          event.preventDefault()
          onCommit(value)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          cancelingRef.current = true
          onCancel()
        }
      }}
      onPointerDown={(event) => event.stopPropagation()}
    />
  )
}
