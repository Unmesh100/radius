import * as React from 'react'
import { createPortal } from 'react-dom'
import { Check, CheckCircle2, ChevronDown, ChevronRight, Circle, ListTodo } from 'lucide-react'
import { normalizePlanStepStatus } from '@inspector/chat-core'
import { GradientSpinner } from '../../components/GradientSpinner'

export type SharedTodoStatus =
  | 'TODO_STATUS_COMPLETED'
  | 'TODO_STATUS_PENDING'
  | 'TODO_STATUS_IN_PROGRESS'
  | 'TODO_STATUS_CANCELLED'
  | 'completed'
  | 'pending'
  | 'in_progress'
  | 'inProgress'
  | 'cancelled'

export interface SharedTodoItem {
  id: string
  content: string
  status: SharedTodoStatus
  createdAt?: string
  updatedAt?: string
  dependencies?: string[]
}

export interface TodosToolPresentationProps {
  active: boolean
  globalIsStreaming: boolean
  todos: SharedTodoItem[]
  totalCount?: number
  merge?: boolean
}

function isCompleted(status: SharedTodoStatus): boolean {
  return normalizePlanStepStatus(status) === 'completed'
}

function isCancelled(status: SharedTodoStatus): boolean {
  return normalizePlanStepStatus(status) === 'cancelled'
}

function isInProgress(status: SharedTodoStatus): boolean {
  return normalizePlanStepStatus(status) === 'in_progress'
}

function TodoStatusIcon({ status }: { status: SharedTodoStatus }) {
  if (isCompleted(status)) {
    return <Check className="size-3 shrink-0 text-(--browser-chrome-icon)" />
  }
  if (isCancelled(status)) {
    return <Circle className="size-3 shrink-0 text-(--browser-chrome-icon) opacity-40" />
  }
  if (isInProgress(status)) {
    return <GradientSpinner size={12} className="shrink-0 text-(--browser-chrome-icon)" />
  }
  return <Circle className="size-3 shrink-0 text-(--browser-chrome-icon)" />
}

function TodoPopup({ todos, anchorRef }: { todos: SharedTodoItem[]; anchorRef: React.RefObject<HTMLElement | null> }) {
  const [pos, setPos] = React.useState<{ top: number; left: number } | null>(null)

  React.useLayoutEffect(() => {
    if (!anchorRef.current) return
    const rect = anchorRef.current.getBoundingClientRect()
    setPos({ top: rect.bottom + 4, left: rect.left })
  }, [anchorRef])

  if (!pos) return null

  return createPortal(
    <div
      className="fixed z-[9999] min-w-56 max-w-80 rounded-lg border border-(--chat-surface-border) bg-(--chat-surface-elevated) px-2 py-1.5 shadow-lg"
      style={{ top: pos.top, left: pos.left }}
    >
      {todos.map((todo) => (
        <div key={todo.id} className="flex items-start gap-1.5 py-0.5">
          <span className="mt-0.5">
            <TodoStatusIcon status={todo.status} />
          </span>
          <span className={`text-xs text-(--browser-chrome-icon) ${isCancelled(todo.status) ? 'line-through' : ''}`}>
            {todo.content}
          </span>
        </div>
      ))}
    </div>,
    document.body
  )
}

function TodosCreationView({ active, todos, totalCount }: { active: boolean; todos: SharedTodoItem[]; totalCount: number }) {
  const [isExpanded, setIsExpanded] = React.useState(false)

  const inProgressTodo = todos.find((t) => isInProgress(t.status))

  return (
    <div className="group/todos-card overflow-hidden rounded-lg border border-(--chat-surface-border) text-xs">
      <div className="flex items-center gap-1.5 rounded-b-lg border-b border-(--chat-surface-border) px-2 py-1.5">
        {active ? (
          <GradientSpinner size={14} className="shrink-0 text-(--browser-chrome-icon)" />
        ) : (
          <ListTodo className="size-3.5 shrink-0 text-(--browser-chrome-icon)" />
        )}
        <span className="font-medium text-(--browser-chrome-icon)">
          Todo
        </span>
      </div>

      <button
        type="button"
        aria-expanded={isExpanded}
        className="group/todos-toggle flex w-full cursor-pointer items-center gap-1.5 px-2 py-1 text-left"
        onClick={() => setIsExpanded(!isExpanded)}
      >
        <span className="grid size-3 shrink-0 place-items-center">
          <Circle className="col-start-1 row-start-1 size-3 shrink-0 text-(--browser-chrome-icon) group-hover/todos-card:opacity-0 group-focus-visible/todos-toggle:opacity-0" />
          <span className="col-start-1 row-start-1 flex items-center justify-center opacity-0 group-hover/todos-card:opacity-100 group-focus-visible/todos-toggle:opacity-100">
            {isExpanded ? (
              <ChevronDown className="size-3 shrink-0 text-(--browser-chrome-icon)" />
            ) : (
              <ChevronRight className="size-3 shrink-0 text-(--browser-chrome-icon)" />
            )}
          </span>
        </span>
        <span className="text-(--browser-chrome-icon)">
          {totalCount} {totalCount === 1 ? 'todo' : 'todos'}
          {inProgressTodo ? ` · ${inProgressTodo.content}` : ''}
        </span>
      </button>

      {isExpanded && (
        <div className="px-2 pb-1">
          {todos.map((todo) => (
            <div key={todo.id} className="flex items-start gap-1.5 py-0.5">
              <span className="mt-0.5">
                <TodoStatusIcon status={todo.status} />
              </span>
              <span className={`text-xs text-(--browser-chrome-icon) ${isCancelled(todo.status) ? 'line-through' : ''}`}>
                {todo.content}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function TodosUpdateView({ todos, totalCount }: { todos: SharedTodoItem[]; totalCount: number }) {
  const [showPopup, setShowPopup] = React.useState(false)
  const anchorRef = React.useRef<HTMLDivElement>(null)

  const completedCount = todos.filter((t) => isCompleted(t.status)).length
  const inProgressTodo = todos.find((t) => isInProgress(t.status))
  const completedTodo = todos.find((t) => isCompleted(t.status))

  let prefix: string
  let icon: React.ReactNode
  let todoName: string

  if (inProgressTodo) {
    prefix = 'Started to-do'
    icon = <CheckCircle2 className="size-3 shrink-0 text-(--browser-chrome-icon)" />
    todoName = inProgressTodo.content
  } else if (completedTodo) {
    prefix = `Completed ${completedCount} of ${totalCount}`
    icon = <CheckCircle2 className="size-3 shrink-0 text-(--browser-chrome-icon)" />
    todoName = completedTodo.content
  } else {
    prefix = `Updated ${todos.length} ${todos.length === 1 ? 'todo' : 'todos'}`
    icon = <ListTodo className="size-3 shrink-0 text-(--browser-chrome-icon)" />
    todoName = ''
  }

  return (
    <div
      ref={anchorRef}
      className="relative flex min-w-0 items-center gap-1.5 text-sm text-(--browser-chrome-icon)"
      onMouseEnter={() => setShowPopup(true)}
      onMouseLeave={() => setShowPopup(false)}
    >
      <span className="shrink-0">{prefix}</span>
      {icon}
      {todoName && <span className="truncate">{todoName}</span>}
      {showPopup && <TodoPopup todos={todos} anchorRef={anchorRef} />}
    </div>
  )
}

export function TodosToolPresentation({ active, globalIsStreaming: _globalIsStreaming, todos, totalCount = todos.length, merge }: TodosToolPresentationProps) {
  if (active && todos.length === 0) return null
  if (merge) {
    return <TodosUpdateView todos={todos} totalCount={totalCount} />
  }
  return <TodosCreationView active={active} todos={todos} totalCount={totalCount} />
}
