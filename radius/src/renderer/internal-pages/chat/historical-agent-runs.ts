import type { AgentRunEntry, ChatTurnRenderManifest } from '@inspector/chat-core'
import type { ChatTurnLayoutPlan } from '../../../../../packages/chat-ui/src/shells/chatTurnDeterministicLayout.ts'
import type { ChatMessage } from '@inspector/contracts'
import * as chatTurnRenderManifestModule from '../../../../../packages/chat-core/src/agent/chat-turn-render-manifest.ts'

function resolveModuleNamespace<T extends object>(module: T): T {
  const moduleExports = Reflect.get(module, 'module.exports')
  if (moduleExports && typeof moduleExports === 'object') return moduleExports as T
  const defaultExport = Reflect.get(module, 'default')
  if (defaultExport && typeof defaultExport === 'object') return defaultExport as T
  return module
}

const { buildChatTextRenderManifest, buildChatTurnRenderManifestFromSource, isChatTurnRestorationSource } = resolveModuleNamespace(chatTurnRenderManifestModule)

function getFinalAssistantMessageText(message: Pick<ChatMessage, 'parts'>): string {
  for (let index = message.parts.length - 1; index >= 0; index -= 1) {
    const part = message.parts[index]
    if (part?.type !== 'text' || typeof part.text !== 'string') continue
    const text = part.text.trim()
    if (text) return text
  }
  return ''
}

// The caller has already verified the prefix and the viewport inputs.
// A masked row, a retraction or a change in turn mapping needs a full rebuild.
export function updateHistoricalReply(
  runs: AgentRunEntry[],
  before: ChatMessage | undefined,
  after: ChatMessage | undefined,
): AgentRunEntry[] | undefined {
  const run = runs.at(-1)
  const item = run?.items.at(-1)
  if (!run || item?.kind !== 'assistant' || before?.role !== 'assistant' || after?.role !== 'assistant'
    || before.id !== after.id || run.key !== `message-run-${after.id}`
    || before.metadata?.turnId !== after.metadata?.turnId
    || before.metadata?.runId !== after.metadata?.runId
    || before.metadata?.callId !== after.metadata?.callId
    || before.metadata?.restoredTurnLayout || after.metadata?.restoredTurnLayout) return
  const text = getFinalAssistantMessageText(after)
  if (!text || item.text !== getFinalAssistantMessageText(before)) return
  if (item.text === text) return runs
  const items = run.items.slice()
  items[items.length - 1] = { ...item, text }
  const next = runs.slice()
  next[next.length - 1] = { ...run, items }
  return next
}

interface HistoryProjection {
  unmasked: ReadonlySet<number>
  manifests?: ReadonlyMap<number, ChatTurnRenderManifest>
  layouts?: ReadonlyMap<number, ChatTurnLayoutPlan>
}

/**
 * Project the durable, lightweight assistant messages into transcript runs.
 *
 * This is the correctness floor for historical rendering: raw event hydration
 * is intentionally byte-bounded and may omit an event-heavy turn, while the
 * persisted message transcript still owns that turn's finalized response.
 */
export function buildHistoricalMessageAgentRuns(
  messages: readonly ChatMessage[],
  isStreaming: boolean,
  projection?: HistoryProjection,
): AgentRunEntry[] {
  let nextTurnIndex = 0
  let currentTurnIndex = -1
  const runs: AgentRunEntry[] = []
  const runIndexByTurnIndex = new Map<number, number>()
  const turnIdByTurnIndex = new Map<number, string>()
  const steers: Array<{ turnId?: string; index: number }> = []
  const restoredLayouts = new Map<string, { turnId?: string; source?: unknown }>()
  messages.forEach((message, messageIndex) => {
    if (message.role === 'user') {
      if (message.metadata?.delivery === 'steer') {
        const turnId = typeof message.metadata.turnId === 'string'
          ? message.metadata.turnId
          : undefined
        steers.push({ turnId, index: Math.max(0, currentTurnIndex) })
        if (turnId && currentTurnIndex >= 0) {
          turnIdByTurnIndex.set(currentTurnIndex, turnId)
          const existingRunIndex = runIndexByTurnIndex.get(currentTurnIndex)
          const existingRun = existingRunIndex === undefined ? undefined : runs[existingRunIndex]
          if (existingRunIndex !== undefined && existingRun && existingRun.turnId !== turnId) {
            runs[existingRunIndex] = { ...existingRun, turnId }
          }
        }
        return
      }
      const stampedIndex = message.metadata?.activeTurnIndex
      currentTurnIndex = typeof stampedIndex === 'number' && Number.isInteger(stampedIndex) && stampedIndex >= 0
        ? stampedIndex : nextTurnIndex
      nextTurnIndex = Math.max(nextTurnIndex, currentTurnIndex + 1)
      if (typeof message.metadata?.turnId === 'string') {
        turnIdByTurnIndex.set(currentTurnIndex, message.metadata.turnId)
      }
      return
    }
    if (message.role !== 'assistant') return
    // One persisted assistant message can contain many discrete text events:
    // progress updates that belong inside Worked, followed by the final reply.
    // The rich event projection exposes only the last text event at top level,
    // so the lightweight historical row must do the same. Concatenating every
    // part makes the pre-projection skeleton reserve the entire expanded run
    // and then collapse by thousands of pixels when rich hydration arrives.
    const text = getFinalAssistantMessageText(message)
    if (!text) return

    const runId = typeof message.metadata?.runId === 'string'
      ? message.metadata.runId
      : `message-run-${message.id}`
    const segmentId = typeof message.metadata?.callId === 'string'
      ? message.metadata.callId
      : `message-segment-${message.id}`
    const turnIndex = Math.max(0, currentTurnIndex)
    const restoredLayout = message.metadata?.restoredTurnLayout as { turnId?: unknown; source?: unknown } | undefined
    const turnId = message.metadata?.turnId ?? restoredLayout?.turnId
    if (typeof turnId === 'string') turnIdByTurnIndex.set(turnIndex, turnId)
    const run: AgentRunEntry = {
      key: `message-run-${message.id}`,
      runId,
      turnIndex,
      ...(turnIdByTurnIndex.has(turnIndex) ? { turnId: turnIdByTurnIndex.get(turnIndex) } : {}),
      items: [
        {
          kind: 'assistant',
          key: `message-assistant-${message.id}`,
          runId,
          segmentId,
          text,
          isFinal: !isStreaming || messageIndex < messages.length - 1,
        },
      ],
    }
    if (projection && restoredLayout) restoredLayouts.set(run.key, {
      turnId: typeof restoredLayout.turnId === 'string' ? restoredLayout.turnId : undefined,
      source: restoredLayout.source,
    })
    const existingRunIndex = runIndexByTurnIndex.get(turnIndex)
    if (existingRunIndex === undefined) {
      runIndexByTurnIndex.set(turnIndex, runs.length)
      runs.push(run)
    } else {
      // A durable turn can contain interim assistant messages before its final
      // reply. The rich event projection renders those inside the collapsed
      // Worked disclosure; concatenating every durable message in the fallback
      // creates a wall of text and a radically different row height. Keep only
      // the latest durable reply so flat and rich rows share the same visible
      // final-response semantics.
      runs[existingRunIndex] = run
    }
  })
  // Steers can be persisted after the assistant placeholder even though they
  // arrived before its final text. A settled fallback must consume those
  // boundaries before the answer, just like the rich event projection.
  if (!steers.length && !projection) return runs
  const steeringCounts = new Map<number, number>()
  if (steers.length) {
    const turnIndexes = new Map<string, number>()
    for (const run of runs) if (run.turnId) turnIndexes.set(run.turnId, run.turnIndex)
    for (const { turnId, index } of steers) {
      const target = turnId ? turnIndexes.get(turnId) ?? index : index
      steeringCounts.set(target, (steeringCounts.get(target) ?? 0) + 1)
    }
  }
  return runs.map(run => {
    const count = steeringCounts.get(run.turnIndex) ?? 0
    if (projection && !projection.unmasked.has(run.turnIndex)) {
      return pendingHistoricalRun(run, count, restoredLayouts.get(run.key), projection)
    }
    if (isStreaming && run.turnIndex === currentTurnIndex) return run
    if (!count) return run
    return { ...run, items: [
      ...Array.from({ length: count }, (_, ordinal) => ({
        kind: 'system' as const, key: `${run.key}:steer:${ordinal}`, runId: run.runId,
        level: 'info' as const, display: 'status' as const, presentation: 'steering' as const,
        message: 'Steered conversation',
      })),
      ...run.items,
    ] }
  })
}

function steeringAwareFallbackManifest(
  fallbackAssistantText: string,
  steeringMessageCount: number,
): ChatTurnRenderManifest | undefined {
  if (steeringMessageCount <= 0) return undefined
  const steeringStatus = buildChatTextRenderManifest('')
  const finalAssistantBlocks = fallbackAssistantText
    ? [buildChatTextRenderManifest(fallbackAssistantText)]
    : []
  return {
    version: 2,
    finalAssistantBlocks,
    topLevelStatusBlocks: [],
    planDocumentBlocks: [],
    workBlocks: [{
      itemCount: 0,
      toolRowCount: 0,
      hasError: false,
      expandedTextBlocks: [],
      pinnedStatusBlocks: [],
      segments: Array.from({ length: steeringMessageCount }, (_, steerOrdinal) => ({
        kind: 'steering' as const,
        steerOrdinal,
        status: steeringStatus,
      })),
    }],
    contextCompactionCount: 0,
    compactionToolCount: 0,
    fileSummaryCounts: [],
    orderedBlocks: [
      { kind: 'work', blockIndex: 0 },
      ...(finalAssistantBlocks.length > 0
        ? [{ kind: 'final-assistant' as const, blockIndex: 0 }]
        : []),
    ],
  }
}

/**
 * Replace an obsolete durable-text fallback with a bounded visible loading row
 * while main builds the rich projection for that turn. Old history messages
 * can contain every interim assistant segment concatenated together, whereas
 * the rich surface collapses those segments into Worked. Showing the obsolete
 * text during projection creates both a wall of text and a height collapse.
 */
function pendingHistoricalRun(
  run: AgentRunEntry,
  steeringCount: number,
  restoredLayout: { turnId?: string; source?: unknown } | undefined,
  projection: HistoryProjection,
): AgentRunEntry {
  const assistant = run.items[0]
  const fallbackAssistantText = assistant?.kind === 'assistant' ? assistant.text : ''
  const fallbackLineCount = fallbackAssistantText.split('\n').length
  const restoredSource = isChatTurnRestorationSource(restoredLayout?.source) ? restoredLayout.source : undefined
  const layout = projection.layouts?.get(run.turnIndex)
  const manifest = projection.manifests?.get(run.turnIndex)
  const renderSource = manifest || layout ? undefined : restoredSource
  const renderManifest = manifest
    ?? (restoredSource ? buildChatTurnRenderManifestFromSource(restoredSource) : undefined)
    ?? steeringAwareFallbackManifest(fallbackAssistantText, steeringCount)
  return {
    ...run,
    ...(restoredLayout?.turnId ? { turnId: restoredLayout.turnId } : {}),
    key: `projection-pending-${run.key}`,
    items: [{
      kind: 'system',
      key: `projection-pending-${run.runId}`,
      runId: run.runId,
      level: 'info',
      message: 'Loading earlier response…',
      display: 'status',
      // Reuse saved visible structure until runtime-owned geometry arrives.
      // Older/unavailable records retain the bounded text-metrics fallback.
      details: {
        projectionPending: true,
        projectionPendingCharacterCount: fallbackAssistantText.length,
        projectionPendingLineCount: fallbackLineCount,
        ...(renderManifest ? { projectionPendingRenderManifest: renderManifest } : {}),
        ...(renderSource ? { projectionPendingRenderSource: renderSource } : {}),
        ...(layout ? { projectionPendingLayoutPlan: layout } : {}),
      },
    }],
  }
}

/**
 * Order compact layout-plan hydration around the current rich-projection
 * runway. Exact geometry for the rows the user can reach now wins first; the
 * remaining slots cover nearby rows. Budget half the 24-turn rich cache
 * for speculative layout so opening a long chat never walks all of history.
 */
export function prioritizeLayoutPlanTurnIndexes(
  allTurnIndexes: readonly number[],
  richPrefetchTurnIndexes: readonly number[],
  direction: 'up' | 'down' | 'idle',
): number[] {
  const normalizedAll = [...new Set(allTurnIndexes
    .filter((turnIndex) => Number.isFinite(turnIndex))
    .map((turnIndex) => Math.max(0, Math.floor(turnIndex))))]
  const allTurnIndexSet = new Set(normalizedAll)
  const normalizedPrefetch = [...new Set(richPrefetchTurnIndexes
    .filter((turnIndex) => Number.isFinite(turnIndex))
    .map((turnIndex) => Math.max(0, Math.floor(turnIndex))))]
    .filter((turnIndex) => allTurnIndexSet.has(turnIndex))
  if (normalizedPrefetch.length === 0) return []

  const first = Math.min(...normalizedPrefetch)
  const last = Math.max(...normalizedPrefetch)
  const result = [...normalizedPrefetch]
  // User turns are in transcript order. Walk actual neighbors, since
  // background turns and replacements can leave gaps in the indexes.
  let before = normalizedAll.indexOf(first) - 1
  let after = normalizedAll.indexOf(last) + 1
  while (result.length < normalizedPrefetch.length + 12) {
    const left = normalizedAll[before]
    const right = normalizedAll[after]
    if (left === undefined && right === undefined) break
    if (right === undefined || (left !== undefined && (
      first - left < right - last || (first - left === right - last && direction === 'up')
    ))) {
      result.push(left)
      before--
    } else {
      result.push(right)
      after++
    }
  }
  return result
}

function transcriptTurnIndex(run: AgentRunEntry): number {
  return run.origin === 'agent'
    ? run.parentTurnIndex ?? run.turnIndex
    : run.turnIndex
}

/** Recover only a completed, damaged answer whose durable identity is known. */
export function recoverHistoricalAssistantText(run: AgentRunEntry, historical: AgentRunEntry | undefined): AgentRunEntry {
  if (!historical || run.origin === 'agent') return run
  if (historical.turnId && run.turnId && historical.turnId !== run.turnId) return run
  const sameRun = historical.runId === run.runId
  const sameTurn = Boolean(historical.turnId && historical.turnId === run.turnId)
  // An unstamped message uses its own synthetic key as runId. If the provider
  // stamped a real runId, require that too: a retry must not borrow old prose.
  if (!sameRun && (!sameTurn || historical.runId !== historical.key)) return run
  const durable = historical.items.at(-1)
  if (durable?.kind !== 'assistant' || !durable.isFinal || !durable.text.trim()) return run
  const index = run.items.findLastIndex((item) => item.kind === 'assistant')
  const item = run.items[index]
  if (item?.kind !== 'assistant' || !item.isFinal
    || item.phase === 'commentary' || item.phase === 'partial_answer'
    || (item.text.trim() && !item.textTruncated)) return run
  const items = run.items.slice()
  items[index] = { ...item, text: durable.text, textTruncated: false }
  return { ...run, items }
}

/**
 * Merge bounded rich event runs over the durable message projection per turn.
 *
 * The old all-or-nothing choice (`live.length ? live : historical`) erased
 * every older assistant response as soon as the recent hydration page produced
 * one run. A normal live/root run replaces only its own lightweight projection;
 * agent-initiated child runs are additive and must not hide the parent reply.
 */
export function mergeHistoricalAndLiveAgentRuns(
  historicalRuns: readonly AgentRunEntry[],
  liveRuns: readonly AgentRunEntry[],
  // Includes the streaming root if the caller renders it separately.
  rootTurnIndexes: readonly number[] = liveRuns.filter(run => run.origin !== 'agent').map(run => run.turnIndex),
): AgentRunEntry[] {
  if (!liveRuns.length && !rootTurnIndexes.length) return historicalRuns as AgentRunEntry[]
  if (!historicalRuns.length) return liveRuns as AgentRunEntry[]

  // Retain only the fallbacks that rich runs can actually replace. Most
  // restored conversations have far more durable turns than live roots.
  const liveRootTurnIndexes = new Set(rootTurnIndexes)
  const fallback = new Map<number, AgentRunEntry>()
  const merged: AgentRunEntry[] = []
  for (const run of historicalRuns) {
    if (liveRootTurnIndexes.has(run.turnIndex)) fallback.set(run.turnIndex, run)
    else merged.push(run)
  }
  for (const run of liveRuns) merged.push(recoverHistoricalAssistantText(run, fallback.get(run.turnIndex)))
  // Stable sort preserves the original order within a turn.
  return merged.sort((left, right) => transcriptTurnIndex(left) - transcriptTurnIndex(right))
}
