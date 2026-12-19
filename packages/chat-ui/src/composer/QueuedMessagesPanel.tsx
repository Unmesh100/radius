'use client'

import * as React from 'react'
import {
  CornerDownRight,
  CornerUpRight,
  ListX,
  MoreHorizontal,
  Pencil,
  Trash2,
} from 'lucide-react'

import { Button, cn } from '@inspector/ui'

import type { ChatInputQueueFeature } from './composerTypes'

type QueuedMessagesPanelProps = {
  queueFeature?: ChatInputQueueFeature
}

export function QueuedMessagesPanel({ queueFeature }: QueuedMessagesPanelProps) {
  const messages = queueFeature?.messages ?? []
  const lastQueuedMessageId = messages[messages.length - 1]?.id
  const [openMenuId, setOpenMenuId] = React.useState<string | null>(null)
  const menuRef = React.useRef<HTMLDivElement>(null)
  const menuTriggerRef = React.useRef<HTMLButtonElement | null>(null)

  React.useEffect(() => {
    if (openMenuId) menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [openMenuId])

  React.useEffect(() => {
    if (!openMenuId) return
    if (messages.some((message) => message.id === openMenuId)) return
    setOpenMenuId(null)
  }, [openMenuId, messages])

  React.useEffect(() => {
    if (!openMenuId) return

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('[data-chat-queued-message-menu]')) return
      setOpenMenuId(null)
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpenMenuId(null)
        menuTriggerRef.current?.focus()
      }
    }

    document.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [openMenuId])

  if (messages.length === 0) return null

  return (
    <div className="pointer-events-auto mx-auto w-[calc(100%-56px)] max-w-[752px] min-w-0 overflow-visible rounded-t-2xl border border-b-0 border-[var(--chat-input-border)] bg-[var(--chat-input-bg)] shadow-[var(--chat-input-shadow)]">
      {messages.map((message) => (
        <div
          key={message.id}
          data-chat-queued-message=""
          className="flex min-h-8 items-center gap-2 border-t border-[var(--chat-input-border)] px-3 py-1.5 text-[13px] leading-5 text-neutral-600 first:border-t-0 dark:text-neutral-300"
        >
          <CornerDownRight className="size-3.5 shrink-0 text-neutral-400 dark:text-neutral-500" />
          <div className="min-w-0 flex-1">
            <div className="truncate" title={message.text}>{message.text}</div>
            {(message.steerBlockedReason || message.steerError) && (
              <div role="status" className="text-xs text-neutral-500">
                Queued for the next turn: {message.steerBlockedReason || message.steerError}
              </div>
            )}
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 shrink-0 gap-1 rounded-md px-1.5 text-[13px] font-normal text-neutral-500 hover:bg-[var(--chat-surface-muted)] hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-100"
            disabled={!queueFeature?.onSteer || Boolean(message.steerBlockedReason)}
            onClick={() => queueFeature?.onSteer?.(message.id)}
            aria-label="Steer with queued message"
            title={message.steerBlockedReason || 'Steer'}
          >
            <CornerUpRight className="size-3.5" />
            <span>Steer</span>
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-6 shrink-0 rounded-md text-neutral-400 hover:bg-[var(--chat-surface-muted)] hover:text-neutral-700 dark:text-neutral-500 dark:hover:text-neutral-200"
            disabled={!queueFeature?.onDelete}
            onClick={() => queueFeature?.onDelete?.(message.id)}
            aria-label="Delete queued message"
            title="Delete"
          >
            <Trash2 className="size-3.5" />
          </Button>
          <div className="relative shrink-0 pr-0.5" data-chat-queued-message-menu="">
            <Button
              variant="ghost"
              size="icon"
              className={cn(
                'size-6 shrink-0 rounded-md text-neutral-400 hover:bg-[var(--chat-surface-muted)] hover:text-neutral-700 dark:text-neutral-500 dark:hover:text-neutral-200',
                openMenuId === message.id && 'bg-[var(--chat-surface-muted)] text-neutral-700 dark:text-neutral-200',
              )}
              aria-label="Queued message actions"
              title="More"
              aria-haspopup="menu"
              aria-expanded={openMenuId === message.id}
              onClick={(event) => {
                event.preventDefault()
                event.stopPropagation()
                menuTriggerRef.current = event.currentTarget
                setOpenMenuId((current) => current === message.id ? null : message.id)
              }}
            >
              <MoreHorizontal className="size-3.5" />
            </Button>
            {openMenuId === message.id ? (
              <div
                ref={menuRef}
                className="absolute right-0 bottom-[calc(100%+4px)] z-[80] w-[176px] overflow-hidden rounded-xl border border-neutral-200 bg-white p-1 shadow-[0_14px_32px_rgba(15,23,42,0.16)] dark:border-neutral-700 dark:bg-neutral-900 dark:shadow-[0_18px_36px_rgba(0,0,0,0.42)]"
                role="menu"
                data-chat-queued-message-menu-content=""
                onKeyDown={(event) => {
                  if (event.key === 'Tab') {
                    setOpenMenuId(null)
                    return
                  }
                  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
                  event.preventDefault()
                  const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
                  const index = items.indexOf(document.activeElement as HTMLButtonElement)
                  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
                    : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
                  items[next]?.focus()
                }}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] text-neutral-700 outline-none hover:bg-neutral-100 disabled:pointer-events-none disabled:opacity-50 dark:text-neutral-100 dark:hover:bg-neutral-800"
                  disabled={!queueFeature?.onEdit || message.id !== lastQueuedMessageId}
                  data-chat-queued-message-edit=""
                  onClick={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    if (message.id !== lastQueuedMessageId) return
                    setOpenMenuId(null)
                    queueFeature?.onEdit?.(message.id)
                  }}
                >
                  <Pencil className="size-4" />
                  <span>Edit message</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] text-neutral-700 outline-none hover:bg-neutral-100 disabled:pointer-events-none disabled:opacity-50 dark:text-neutral-100 dark:hover:bg-neutral-800"
                  disabled={!queueFeature?.onTurnOffQueueing}
                  onClick={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    setOpenMenuId(null)
                    queueFeature?.onTurnOffQueueing?.()
                  }}
                >
                  <ListX className="size-4" />
                  <span>Clear queue</span>
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ))}
    </div>
  )
}
