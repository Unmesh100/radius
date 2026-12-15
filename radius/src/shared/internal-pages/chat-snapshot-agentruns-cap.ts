import type { AgentEventItem, AgentRunEntry, ThinkingSegment, ToolItem } from '@inspector/chat-core'

// Bound tool and terminal previews before serializing a viewport projection.
export const SNAPSHOT_AGENTRUN_MAX_STRING_CHARS = 50_000

export interface SnapshotAgentRunsBudget {
  maxRuns: number
  maxItems: number
  maxTotalStringChars: number
}

export interface SnapshotAgentRunsUsage {
  runCount: number
  itemCount: number
  stringChars: number
}

export const SNAPSHOT_AGENTRUNS_BUDGET: SnapshotAgentRunsBudget = {
  maxRuns: 12,
  maxItems: 240,
  maxTotalStringChars: 1_000_000,
}

/**
 * Cap a copy of the reduced viewport runs. Reserve structure and the newest
 * assistant prose before spending the remaining budget on tools and reasoning.
 * The renderer can recover explicitly marked, truncated answers from history.
 */
export function capAgentRunsForSnapshot(
  runs: readonly AgentRunEntry[],
  cap: number = SNAPSHOT_AGENTRUN_MAX_STRING_CHARS,
  budget: SnapshotAgentRunsBudget = SNAPSHOT_AGENTRUNS_BUDGET,
  usage?: SnapshotAgentRunsUsage,
): AgentRunEntry[] {
  if (!Array.isArray(runs) || runs.length === 0) {
    if (usage) Object.assign(usage, { runCount: 0, itemCount: 0, stringChars: 0 })
    return runs as AgentRunEntry[]
  }
  const selectedRuns = selectRecentRuns(runs, budget.maxRuns)
  const maxItems = Math.max(0, Math.floor(budget.maxItems))
  const maxTotalStringChars = Math.max(0, Math.floor(budget.maxTotalStringChars))
  const itemBudget = { remaining: maxItems }
  const perFieldCapped: AgentRunEntry[] = []
  for (let runIndex = selectedRuns.length - 1; runIndex >= 0 && itemBudget.remaining > 0; runIndex -= 1) {
    const run = selectedRuns[runIndex]
    if (!Array.isArray(run?.items)) continue
    const items: AgentEventItem[] = []
    for (let itemIndex = run.items.length - 1; itemIndex >= 0 && itemBudget.remaining > 0; itemIndex -= 1) {
      const item = capItemWithinBudget(run.items[itemIndex], cap, itemBudget)
      if (item) items.unshift(item)
    }
    if (items.length > 0) perFieldCapped.unshift({ ...run, items })
  }
  const stringBudget = { remaining: maxTotalStringChars }
  const admittedRuns = reserveSnapshotStructure(perFieldCapped, stringBudget)
  const assistantText = new Map<AgentEventItem, string>()
  // A final reply usually follows the largest tool outputs. Reserve prose
  // before walking content in display order, or those outputs can erase it.
  for (let runIndex = admittedRuns.length - 1; runIndex >= 0; runIndex -= 1) {
    const items = admittedRuns[runIndex].items
    for (let itemIndex = items.length - 1; itemIndex >= 0; itemIndex -= 1) {
      const item = items[itemIndex]
      if (item.kind === 'assistant') assistantText.set(item, boundedString(item.text, stringBudget))
    }
  }
  const cappedRuns = admittedRuns.map((run) => ({
    ...run,
    items: run.items.map((item) => {
      const capped = mapItemContent(item, (content) => (
        deepLimitStringChars(content, stringBudget, new WeakSet())
      ), assistantText.get(item))
      return item.kind === 'assistant' && capped.kind === 'assistant' && capped.text !== item.text
        ? { ...capped, textTruncated: true }
        : capped
    }),
  }))
  if (usage) {
    Object.assign(usage, {
      runCount: cappedRuns.length,
      itemCount: cappedRuns.reduce((total, run) => (
        total + run.items.reduce((count, item) => count + countItems(item), 0)
      ), 0),
      stringChars: maxTotalStringChars - stringBudget.remaining,
    })
  }
  return cappedRuns
}

function selectRecentRuns(
  runs: readonly AgentRunEntry[],
  maxRunCount: number,
): AgentRunEntry[] {
  const maxRuns = Math.max(0, Math.floor(maxRunCount))
  if (maxRuns === 0) return []
  const firstRunIndex = Math.max(0, runs.length - maxRuns)
  return runs.slice(firstRunIndex) as AgentRunEntry[]
}

interface StringBudgetState {
  remaining: number
}

type SnapshotItem = AgentEventItem | ThinkingSegment

/** Only content may be shortened; unlisted fields are preserved by default. */
function mapItemContent<T extends SnapshotItem>(
  item: T,
  mapContent: (value: unknown) => unknown,
  reservedAssistantText?: string,
): T {
  const next: Record<string, unknown> = { ...item }
  for (const field of [
    'text', 'message', 'label', 'payload', 'streamingContent',
    'thinkingHistory', 'activityHistory', 'details',
  ]) {
    if (Object.prototype.hasOwnProperty.call(next, field)) {
      next[field] = field === 'text' && reservedAssistantText !== undefined
        ? reservedAssistantText
        : mapContent(next[field])
    }
  }
  if (item.kind === 'tool' && Array.isArray(item.contentHistory)) {
    next.contentHistory = item.contentHistory.map((entry) => ({
      ...entry,
      content: mapContent(entry.content),
    }))
  }
  if (item.kind === 'thinking' && item.children) {
    next.children = item.children.map((child) => mapItemContent(child, mapContent))
  } else if (item.kind === 'explore' || item.kind === 'interleaved-explore') {
    next.items = item.items.map((child) => mapItemContent(child, mapContent))
  }
  return next as T
}

function countStringChars(value: unknown): number {
  if (typeof value === 'string') return value.length
  if (Array.isArray(value)) return value.reduce((total, entry) => total + countStringChars(entry), 0)
  if (value && typeof value === 'object') {
    return Object.values(value).reduce<number>((total, entry) => total + countStringChars(entry), 0)
  }
  return 0
}

function countItems(item: SnapshotItem): number {
  const children = item.kind === 'thinking'
    ? item.children ?? []
    : item.kind === 'explore' || item.kind === 'interleaved-explore' ? item.items : []
  return 1 + children.reduce((total, child) => total + countItems(child), 0)
}

/**
 * Reserve every structural string before any prose/output consumes the budget.
 * If even an item's metadata cannot fit, omit that whole item. Admit newest first
 * instead of publishing an object with empty discriminants or identifiers.
 */
function reserveSnapshotStructure(runs: AgentRunEntry[], budget: StringBudgetState): AgentRunEntry[] {
  const admitted: AgentRunEntry[] = []
  for (let runIndex = runs.length - 1; runIndex >= 0; runIndex -= 1) {
    const run = runs[runIndex]
    const runChars = countStringChars({ ...run, items: [] })
    if (runChars > budget.remaining) continue
    budget.remaining -= runChars
    const items: AgentEventItem[] = []
    for (let itemIndex = run.items.length - 1; itemIndex >= 0; itemIndex -= 1) {
      const item = run.items[itemIndex]
      const structuralChars = countStringChars(mapItemContent(item, () => undefined))
      if (structuralChars > budget.remaining) continue
      budget.remaining -= structuralChars
      items.unshift(item)
    }
    if (items.length > 0) admitted.unshift({ ...run, items })
    else budget.remaining += runChars
  }
  return admitted
}

const AGGREGATE_TRUNCATION_MARKER = '\n… chat snapshot budget reached …'

function boundedString(value: string, state: StringBudgetState): string {
  if (state.remaining <= 0) return ''
  if (value.length <= state.remaining) {
    state.remaining -= value.length
    return value
  }
  const marker = AGGREGATE_TRUNCATION_MARKER.slice(0, state.remaining)
  const prefixLength = Math.max(0, state.remaining - marker.length)
  const output = `${value.slice(0, prefixLength)}${marker}`
  state.remaining = 0
  return output
}

/** Clone content while enforcing its remaining aggregate character budget. */
function deepLimitStringChars(
  value: unknown,
  state: StringBudgetState,
  seen: WeakSet<object>,
): unknown {
  if (typeof value === 'string') return boundedString(value, state)
  if (value === null || typeof value !== 'object') return value
  if (seen.has(value)) return boundedString('[Circular]', state)
  seen.add(value)
  if (Array.isArray(value)) {
    const output: unknown[] = []
    for (const entry of value) output.push(deepLimitStringChars(entry, state, seen))
    seen.delete(value)
    return output
  }
  const output: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    output[key] = deepLimitStringChars(entry, state, seen)
  }
  seen.delete(value)
  return output
}

interface ItemBudgetState {
  remaining: number
}

function capToolWithinBudget(item: ToolItem, cap: number, budget: ItemBudgetState): ToolItem | null {
  if (budget.remaining <= 0) return null
  budget.remaining -= 1
  return capToolItem(item, cap)
}

function capItemWithinBudget(
  item: AgentEventItem,
  cap: number,
  budget: ItemBudgetState,
): AgentEventItem | null {
  if (budget.remaining <= 0) return null
  budget.remaining -= 1
  switch (item.kind) {
    case 'tool':
      return capToolItem(item, cap)
    case 'explore': {
      const items: ToolItem[] = []
      for (let index = item.items.length - 1; index >= 0 && budget.remaining > 0; index -= 1) {
        const child = capToolWithinBudget(item.items[index], cap, budget)
        if (child) items.unshift(child)
      }
      return { ...item, items }
    }
    case 'interleaved-explore': {
      const items: typeof item.items = []
      for (let index = item.items.length - 1; index >= 0 && budget.remaining > 0; index -= 1) {
        const entry = item.items[index]
        if (entry.kind === 'tool') {
          const child = capToolWithinBudget(entry, cap, budget)
          if (child) items.unshift(child)
        } else {
          budget.remaining -= 1
          items.unshift(entry)
        }
      }
      return { ...item, items }
    }
    case 'thinking': {
      const children: NonNullable<typeof item.children> = []
      const sourceChildren = item.children ?? []
      for (let index = sourceChildren.length - 1; index >= 0 && budget.remaining > 0; index -= 1) {
        const child = capItemWithinBudget(sourceChildren[index], cap, budget)
        if (child) children.unshift(child as (typeof children)[number])
      }
      return item.children ? { ...item, children } : item
    }
    default:
      return item
  }
}

function truncate(value: string, cap: number): string {
  if (value.length <= cap) return value
  return `${value.slice(0, cap)}\n… truncated ${value.length - cap} chars for chat snapshot …`
}

/** Recursively truncate every string in a value (used for opaque tool payloads). */
function deepTruncateStrings(value: unknown, cap: number, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') return truncate(value, cap)
  if (value === null || typeof value !== 'object') return value
  if (seen.has(value)) return '[Circular]'
  seen.add(value)
  if (Array.isArray(value)) {
    const output = value.map((entry) => deepTruncateStrings(entry, cap, seen))
    seen.delete(value)
    return output
  }
  const output: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    output[key] = deepTruncateStrings(entry, cap, seen)
  }
  seen.delete(value)
  return output
}

/** Cap the heavy fields of a single tool item; leaves label/status/etc. as-is. */
function capToolItem(item: ToolItem, cap: number): ToolItem {
  const next: ToolItem = { ...item }
  if (item.payload !== undefined) next.payload = deepTruncateStrings(item.payload, cap, new WeakSet()) as ToolItem['payload']
  if (typeof item.streamingContent === 'string') next.streamingContent = truncate(item.streamingContent, cap)
  if (typeof item.thinkingHistory === 'string') next.thinkingHistory = truncate(item.thinkingHistory, cap)
  if (Array.isArray(item.activityHistory)) {
    next.activityHistory = item.activityHistory.map((entry) =>
      typeof entry === 'string' ? truncate(entry, cap) : entry,
    )
  }
  if (Array.isArray(item.contentHistory)) {
    next.contentHistory = item.contentHistory.map((entry) =>
      entry && typeof entry.content === 'string' ? { ...entry, content: truncate(entry.content, cap) } : entry,
    )
  }
  return next
}
