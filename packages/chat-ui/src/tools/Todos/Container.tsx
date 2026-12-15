import * as React from 'react'

import { TodosToolPresentation, type SharedTodoItem } from './Presentation'
import { normalizePlanStepStatus, type ToolItem } from '@inspector/chat-core'
import { useToolHostContext } from '../ToolHostContext'

export const TodosTool: React.FC<{ item: ToolItem; payload: any }> = ({ item, payload }) => {
  const { isGlobalStreaming } = useToolHostContext()
  const active = (item.status === 'started' || item.status === 'streaming') && isGlobalStreaming
  const args = payload?.args ?? {}
  const result = payload?.result ?? {}
  const success = result.success

  const todos: SharedTodoItem[] = success?.todos ?? args?.todos ?? []
  const totalCount = success?.totalCount ?? todos.length
  const hasExplicitMerge = args?.merge !== undefined
  const hasCompletedTodo = todos.some(
    (t: SharedTodoItem) => normalizePlanStepStatus(t.status) === 'completed',
  )
  const merge = hasExplicitMerge ? Boolean(args.merge) : hasCompletedTodo

  return (
    <TodosToolPresentation
      active={active}
      globalIsStreaming={isGlobalStreaming}
      todos={todos}
      totalCount={totalCount}
      merge={merge}
    />
  )
}
