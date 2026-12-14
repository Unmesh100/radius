import type { AgentRunEntry, ExploreItem, ToolItem } from '@inspector/chat-core'

// Most rows are unchanged. Copy only the path to a removed or replaced tool.
function projectItems<T>(items: T[], project: (item: T) => T | null): T[] {
  let result: T[] | undefined
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const next = project(item)
    if (next !== item) result ??= items.slice(0, i)
    if (next !== null) result?.push(next)
  }
  return result ?? items
}

export function projectTranscriptTools(
  runs: AgentRunEntry[],
  project: (tool: ToolItem, run: AgentRunEntry) => ToolItem | null,
  { includeThinking }: { includeThinking: boolean },
): AgentRunEntry[] {
  return projectItems(runs, run => {
    function tool(item: ToolItem) {
      return project(item, run)
    }
    function explore(item: ExploreItem) {
      const items = projectItems(item.items, tool)
      if (!items.length) return null
      return items === item.items ? item : { ...item, items }
    }

    const items = projectItems(run.items, item => {
      if (item.kind === 'tool') return tool(item)
      if (item.kind === 'explore') return explore(item)
      if (item.kind === 'interleaved-explore') {
        const nested = projectItems(item.items, child => child.kind === 'tool' ? tool(child) : child)
        if (!nested.length) return null
        return nested === item.items ? item : { ...item, items: nested }
      }
      if (includeThinking && item.kind === 'thinking' && item.children?.length) {
        const children = projectItems(item.children, child => child.kind === 'tool' ? tool(child) : explore(child))
        return children === item.children ? item : { ...item, children }
      }
      return item
    })
    return items === run.items ? run : { ...run, items }
  })
}
