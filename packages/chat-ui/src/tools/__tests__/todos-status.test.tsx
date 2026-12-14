// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ToolItem } from '@inspector/chat-core'

import { SharedAgentItemRenderer } from '../../agent-items/SharedAgentItemRenderer'
import { TodosTool } from '../Todos/Container'
import { TodosToolPresentation } from '../Todos/Presentation'
import { ToolHostProvider } from '../ToolHostContext'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

describe('todo status spellings', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  function render(element: React.ReactElement) {
    act(() => {
      root.render(
        <ToolHostProvider value={{ isGlobalStreaming: false, pendingMcpToolCalls: [] }}>
          {element}
        </ToolHostProvider>,
      )
    })
  }

  it('treats a Codex inProgress step as the current todo', () => {
    render(
      <TodosToolPresentation
        active={false}
        globalIsStreaming={false}
        todos={[
          { id: '1', content: 'Read the issue', status: 'TODO_STATUS_COMPLETED' },
          { id: '2', content: 'Write the fix', status: 'inProgress' },
          { id: '3', content: 'Open the PR', status: 'TODO_STATUS_PENDING' },
        ]}
      />,
    )
    expect(container.textContent).toContain('3 todos · Write the fix')
  })

  it('shows Started to-do for an inProgress update', () => {
    render(
      <TodosToolPresentation
        active={false}
        globalIsStreaming={false}
        merge
        todos={[{ id: '2', content: 'Write the fix', status: 'inProgress' }]}
        totalCount={3}
      />,
    )
    expect(container.textContent).toContain('Started to-do')
    expect(container.textContent).toContain('Write the fix')
  })

  const todoWrite: ToolItem = {
    kind: 'tool',
    key: 'todo',
    runId: 'run',
    callId: 'todo',
    label: 'Planning',
    status: 'completed',
    toolName: 'TodoWrite',
    payload: {
      args: {
        todos: [
          { id: '1', content: 'Read the issue', status: 'TODO_STATUS_COMPLETED' },
          { id: '2', content: 'Write the fix', status: 'pending' },
        ],
      },
    },
  }

  it('reads a TODO_STATUS_COMPLETED step as completed progress in TodosTool', () => {
    render(<TodosTool item={todoWrite} payload={todoWrite.payload} />)
    expect(container.textContent).toContain('Completed 1 of 2')
  })

  it('reads a TODO_STATUS_COMPLETED step as completed progress in SharedAgentItemRenderer', () => {
    render(<SharedAgentItemRenderer item={todoWrite} />)
    expect(container.textContent).toContain('Completed 1 of 2')
  })
})
