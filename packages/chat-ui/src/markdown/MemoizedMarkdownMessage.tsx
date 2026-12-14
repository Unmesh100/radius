import * as React from 'react'
import { createAssistantMarkdownComponents } from './assistantMarkdownComponents'
import { MarkdownBody } from './MarkdownMessage'

// Streamdown's default elements compare source positions, so a same-length
// correction can be missed. Use the same components as live assistant replies.
const defaults = createAssistantMarkdownComponents()

export const MemoizedMarkdownMessage = React.memo(
  function MemoizedMarkdownMessage({
    id, visualizationSourceId, components, ...props
  }: React.ComponentProps<typeof MarkdownBody> & { id: string }) {
    const overrides = React.useMemo(
      () => components ? { ...defaults, ...components } : defaults,
      [components],
    )
    if (!props.text) return null
    return <MarkdownBody {...props} components={overrides} visualizationSourceId={visualizationSourceId ?? id} />
  },
)
