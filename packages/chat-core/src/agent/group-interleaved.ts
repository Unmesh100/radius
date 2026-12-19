/**
 * Shared utility for grouping interleaved batches into the final item list.
 *
 * Used by IncrementalAgentProcessor so that batch-ordering logic (including
 * promoteBeforeKey) lives in one place.
 */

import type {
  InterleavedBatch,
  InterleavedExploreItem,
  AgentEventItem,
  ToolItem,
} from './output-types'

type BatchInfo = {
  runId: string
  batchIndex: number
  batch: InterleavedBatch
}

export interface GroupInterleavedOptions {
  /** Skip Bash tool items whose command arg is not yet populated */
  skipBashWithoutCommand?: boolean
  /** Optional precomputed numeric key order map to avoid parsing `prefix-<n>` keys */
  keyNumByKey?: ReadonlyMap<string, number>
}

export function parseItemKeyNum(key: string): number {
  const dash = key.lastIndexOf('-')
  const tail = dash >= 0 ? key.slice(dash + 1) : key
  return Number.parseInt(tail || '0', 10)
}

/**
 * Merge interleaved batches into the flat item list in the correct order.
 *
 * Batches are interleaved with `items` based on key numbering. Two mechanisms
 * ensure correct placement:
 *
 * 1. `startKeyNum` ordering — batches whose startKeyNum is lower than an
 *    item's key number are emitted before that item.
 * 2. `promoteBeforeKey` — when the API sends text before thinking (e.g.
 *    `[text:"\n\n", thinking, text:"response"]`), the batch records the
 *    assistant key it should precede. This guarantees the thinking block
 *    renders before the assistant text even though the assistant has a
 *    lower key number.
 */
export function groupInterleavedBatches(
  items: AgentEventItem[],
  batchesByRunId: Map<string, InterleavedBatch[]>,
  toolsInInterleaved: Set<string>,
  options?: GroupInterleavedOptions,
): AgentEventItem[] {
  const grouped: AgentEventItem[] = []
  const keyNumByKey = options?.keyNumByKey

  const allBatches: BatchInfo[] = []
  for (const [runId, batches] of batchesByRunId) {
    for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
      const batch = batches[batchIndex]
      if (batch.items.length > 0) {
        allBatches.push({ runId, batchIndex, batch })
      }
    }
  }
  allBatches.sort((a, b) => a.batch.startKeyNum - b.batch.startKeyNum)

  const batchCount = allBatches.length
  const emitted = new Uint8Array(batchCount)
  let promotedByKey: Map<string, number[]> | null = null
  for (let i = 0; i < batchCount; i++) {
    const promoteKey = allBatches[i].batch.promoteBeforeKey
    if (!promoteKey) continue
    if (!promotedByKey) promotedByKey = new Map()
    const list = promotedByKey.get(promoteKey)
    if (list) list.push(i)
    else promotedByKey.set(promoteKey, [i])
  }

  const createInterleavedExplore = (info: BatchInfo): InterleavedExploreItem => {
    const { runId, batchIndex, batch } = info
    return {
      kind: 'interleaved-explore',
      key: `interleaved-explore-${runId}-${batchIndex}`,
      runId,
      // Clone so consumers (React.useMemo deps) see a fresh array reference
      // each rebuild. `batch.items` is mutated in place via `push`, which
      // would otherwise cause downstream useMemo([items]) to keep returning
      // its first cached value (e.g. '' when the batch had 0 tools).
      items: [...batch.items],
      isActive: !batch.isComplete,
      startedAtMs: batch.startedAtMs,
      completedAtMs: batch.completedAtMs,
    }
  }

  // `allBatches` is sorted ascending by `startKeyNum`, so a monotonic cursor
  // emits the exact same prefix of pending batches in O(M + B) instead of O(M * B).
  // Even if a floating in-progress tool at the end of `items` has a lower keyNum
  // than an earlier non-floating item, any batch with startKeyNum < that lower
  // keyNum was already < the larger earlier keyNum and has already been emitted.
  let nextPendingCursor = 0
  const emitPendingBatches = (beforeKeyNum: number) => {
    while (nextPendingCursor < batchCount) {
      if (emitted[nextPendingCursor]) {
        nextPendingCursor++
        continue
      }
      const info = allBatches[nextPendingCursor]
      if (info.batch.startKeyNum >= beforeKeyNum) break
      emitted[nextPendingCursor] = 1
      nextPendingCursor++
      grouped.push(createInterleavedExplore(info))
    }
  }

  const emitPromotedBatches = (beforeKey: string) => {
    if (!promotedByKey) return
    const indices = promotedByKey.get(beforeKey)
    if (!indices) return
    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i]
      if (emitted[idx]) continue
      emitted[idx] = 1
      grouped.push(createInterleavedExplore(allBatches[idx]))
    }
  }

  const getKeyNum = (key: string): number => keyNumByKey?.get(key) ?? parseItemKeyNum(key)

  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (item.kind === 'tool' && toolsInInterleaved.has(item.key)) {
      emitPendingBatches(getKeyNum(item.key))
      continue
    }

    if (options?.skipBashWithoutCommand && item.kind === 'tool' && (item.toolName || '').toLowerCase() === 'bash') {
      const command = (((item as ToolItem).payload as Record<string, unknown>)?.args as Record<string, unknown>)?.command
      if (!command) continue
    }

    if (item.kind === 'thinking') {
      continue
    }

    emitPendingBatches(getKeyNum(item.key))

    if (item.kind === 'assistant') {
      emitPromotedBatches(item.key)
    }

    grouped.push(item)
  }

  for (let i = nextPendingCursor; i < batchCount; i++) {
    if (!emitted[i]) {
      emitted[i] = 1
      grouped.push(createInterleavedExplore(allBatches[i]))
    }
  }

  return grouped
}
