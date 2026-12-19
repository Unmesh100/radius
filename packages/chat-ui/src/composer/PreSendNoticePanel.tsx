'use client'

import * as React from 'react'
import { X } from 'lucide-react'

import {
  actionCardHeadingClassName,
  actionCardSurfaceClassName,
} from '../components/actionCardStyles'
import type { ChatInputPreSendNoticeFeature } from './composerTypes'

type PreSendNoticePanelProps = {
  notice: ChatInputPreSendNoticeFeature
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !== null
}

/**
 * Blocking confirmation card above the composer, sharing the permission
 * approval card's visual language (numbered option rows, keyboard digits,
 * Esc to dismiss). Purely presentational: options and their effects belong
 * to the caller.
 */
export function PreSendNoticePanel({ notice }: PreSendNoticePanelProps) {
  const { title, description, options, onSelect, onDismiss } = notice
  const [selected, setSelected] = React.useState<string | null>(options[0]?.id ?? null)

  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      const capturing = event.eventPhase === Event.CAPTURING_PHASE
      const inTextField = isEditableTarget(event.target)
      if (event.key === 'Escape') {
        // esc from the composer waits so an open @ or / menu closes first
        if (inTextField && capturing) return
        event.preventDefault()
        onDismiss()
        return
      }
      // digits typed into the composer are text, not choices
      if (!capturing || event.altKey || event.ctrlKey || event.metaKey || inTextField) return
      const digit = Number(event.key)
      if (Number.isInteger(digit) && digit >= 1 && digit <= options.length) {
        const option = options[digit - 1]
        if (option) {
          event.preventDefault()
          onSelect(option.id)
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown, true)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [options, onDismiss, onSelect])

  return (
    <div
      className={`pointer-events-auto mb-1.5 ${actionCardSurfaceClassName}`}
      data-pre-send-notice-card=""
    >
      <div className="flex items-start gap-2 px-1 pb-1.5">
        <div className="min-w-0 flex-1">
          <div className={actionCardHeadingClassName}>
            {title}
          </div>
          {description ? (
            <div className="mt-0.5 text-xs leading-4 text-neutral-500 dark:text-neutral-400">
              {description}
            </div>
          ) : null}
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="-mr-1 flex size-6 shrink-0 items-center justify-center rounded-full text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-500 dark:hover:bg-neutral-900 dark:hover:text-neutral-100"
        >
          <X className="size-3.5" />
        </button>
      </div>

      <div className="space-y-0.5">
        {options.map((option, index) => {
          const isSelected = option.id === selected
          return (
            <button
              key={option.id}
              type="button"
              onClick={() => onSelect(option.id)}
              onMouseEnter={() => setSelected(option.id)}
              title={option.description}
              className={`group flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left transition-colors ${
                isSelected
                  ? 'bg-neutral-100 text-neutral-950 dark:bg-neutral-800 dark:text-neutral-50'
                  : 'text-neutral-500 hover:bg-neutral-50 hover:text-neutral-900 dark:text-neutral-500 dark:hover:bg-neutral-900 dark:hover:text-neutral-100'
              }`}
            >
              <span
                className={`w-4 shrink-0 text-[15px] tabular-nums ${
                  isSelected ? 'text-neutral-400 dark:text-neutral-500' : 'text-neutral-300 dark:text-neutral-600'
                }`}
              >
                {index + 1}.
              </span>
              <span className="min-w-0 flex-1 truncate text-[14px]">{option.label}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
