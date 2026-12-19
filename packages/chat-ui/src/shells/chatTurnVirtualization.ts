import type { ChatTextRenderManifest, ChatTurnRenderManifest } from '@inspector/chat-core'
import {
  CHAT_AGENT_RUN_ACTIONS_HEIGHT_PX,
  layoutChatFileSummaryHeight,
} from './chatTurnDeterministicLayout'

export { CHAT_AGENT_RUN_ACTIONS_HEIGHT_PX } from './chatTurnDeterministicLayout'

export type ChatVirtualRow = {
  key: string
  estimatedHeight: number
  measurementIdentity: string
  /** Turn-only measurements exclude the divider above the message. */
  dividerHeight?: number
  /** Agent-body reservation used by a rich-projection loading skeleton. */
  projectionPlaceholderHeight?: number
  projectionPlaceholderContentHeight?: number
}

export type ChatVirtualMeasurementSnapshot = {
  estimatedHeight: number
  measurementIdentity: string
}

export type ChatVirtualMeasuredHeightSnapshot = {
  height: number
  measurementIdentity: string
}

type ChatOffsets = Pick<readonly number[], 'length' | 'at'>

export type ChatVirtualLayoutSnapshot = {
  offsets: ChatOffsets
  rowKeys: string[]
  scrollTop: number
}

export const DEFAULT_CHAT_TURN_OVERSCAN_PX = 1_200
export const CHAT_VIRTUAL_ANCHOR_CORRECTION_TOLERANCE_PX = 0.5
export const CHAT_VIRTUAL_ANCHOR_MAX_DIRECTION_REVERSALS = 3
export const CHAT_VIRTUAL_ANCHOR_MAX_BURST_CORRECTIONS = 64

export type ChatVirtualAnchorCorrectionCandidate = {
  currentScrollTop: number
  target: number
  rowKeys: readonly string[]
  clamped: boolean
}

export type ChatVirtualAnchorCorrectionApplied = {
  previousScrollTop: number
  target: number
  appliedScrollTop: number
  rowKeys: readonly string[]
}

type ChatVirtualAnchorCorrectionEntry = {
  target: number
  appliedScrollTop: number
}

/**
 * Guards virtual scroll-anchor correction against geometry feedback loops.
 *
 * When a layout measurement shifts `scrollTop` and the subsequent viewport sync
 * causes the row geometry to flip back (or clamp repeatedly), re-applying a
 * previously visited target or bouncing direction repeatedly would keep
 * oscillating forever. Legitimate monotonic measurement cascades and one-time
 * transient reverts remain allowed, and the guard resets once scrolling
 * settles, the user scrolls, or the turn list changes structurally.
 */
export class ChatVirtualAnchorCorrectionGuard {
  private readonly entries: ChatVirtualAnchorCorrectionEntry[] = []
  private lastAppliedScrollTop: number | null = null
  private lastDirection: -1 | 0 | 1 = 0
  private directionReversals = 0
  private tripped = false
  private rowCount = 0
  private firstRowKey: string | undefined = undefined
  private lastRowKey: string | undefined = undefined

  constructor(
    private readonly maxDirectionReversals = CHAT_VIRTUAL_ANCHOR_MAX_DIRECTION_REVERSALS,
    private readonly maxBurstCorrections = CHAT_VIRTUAL_ANCHOR_MAX_BURST_CORRECTIONS,
  ) {}

  get hasHistory(): boolean {
    return this.entries.length > 0 || this.tripped
  }

  get isTripped(): boolean {
    return this.tripped
  }

  reset(): void {
    this.entries.length = 0
    this.lastAppliedScrollTop = null
    this.lastDirection = 0
    this.directionReversals = 0
    this.tripped = false
    this.rowCount = 0
    this.firstRowKey = undefined
    this.lastRowKey = undefined
  }

  noteClampedScrollTop(scrollTop: number): void {
    if (this.entries.length > 0) {
      this.lastAppliedScrollTop = scrollTop
    }
  }

  private evaluate(candidate: ChatVirtualAnchorCorrectionCandidate): {
    shouldReset: boolean
    trackClampedScrollTop: boolean
    allow: boolean
    shouldTrip: boolean
  } {
    const nextRowCount = candidate.rowKeys.length
    const nextFirstKey = candidate.rowKeys[0]
    const nextLastKey = candidate.rowKeys[nextRowCount - 1]
    const rowStructureChanged = this.hasHistory
      && (
        nextRowCount !== this.rowCount
        || nextFirstKey !== this.firstRowKey
        || nextLastKey !== this.lastRowKey
      )
    if (rowStructureChanged) {
      return { shouldReset: true, trackClampedScrollTop: false, allow: true, shouldTrip: false }
    }

    if (this.hasHistory && candidate.clamped) {
      // Browser scroll-range clamping moved container.scrollTop without user
      // input; track that clamped offset even if this candidate is skipped so
      // the next non-clamped bounce does not mistake it for a user scroll.
      if (this.tripped) {
        return { shouldReset: false, trackClampedScrollTop: true, allow: false, shouldTrip: false }
      }
    } else if (
      this.hasHistory
      && this.lastAppliedScrollTop !== null
      && Math.abs(candidate.currentScrollTop - this.lastAppliedScrollTop) > CHAT_VIRTUAL_ANCHOR_CORRECTION_TOLERANCE_PX
    ) {
      return { shouldReset: true, trackClampedScrollTop: false, allow: true, shouldTrip: false }
    }

    const trackClampedScrollTop = this.hasHistory && candidate.clamped

    // Once an oscillation is detected in an unsettled burst, keep anchor
    // corrections latched off until layout settles or the user interacts:
    // skipping one correction changes which row sits under scrollTop, so
    // subsequent bounces would otherwise produce fresh target numbers.
    if (this.tripped) {
      return { shouldReset: false, trackClampedScrollTop, allow: false, shouldTrip: false }
    }

    if (this.entries.length >= this.maxBurstCorrections) {
      return { shouldReset: false, trackClampedScrollTop, allow: false, shouldTrip: true }
    }

    for (const entry of this.entries) {
      if (
        Math.abs(entry.target - candidate.target) <= CHAT_VIRTUAL_ANCHOR_CORRECTION_TOLERANCE_PX
        || Math.abs(entry.appliedScrollTop - candidate.target) <= CHAT_VIRTUAL_ANCHOR_CORRECTION_TOLERANCE_PX
      ) {
        return { shouldReset: false, trackClampedScrollTop, allow: false, shouldTrip: true }
      }
    }

    const delta = candidate.target - candidate.currentScrollTop
    const direction: -1 | 0 | 1 = delta > CHAT_VIRTUAL_ANCHOR_CORRECTION_TOLERANCE_PX
      ? 1
      : delta < -CHAT_VIRTUAL_ANCHOR_CORRECTION_TOLERANCE_PX
        ? -1
        : 0
    if (
      direction !== 0
      && this.lastDirection !== 0
      && direction !== this.lastDirection
      && this.directionReversals + 1 >= this.maxDirectionReversals
    ) {
      return { shouldReset: false, trackClampedScrollTop, allow: false, shouldTrip: true }
    }

    return { shouldReset: false, trackClampedScrollTop, allow: true, shouldTrip: false }
  }

  /**
   * Side-effect-free peek used during render so mounted-window prediction
   * stays aligned with what `shouldApply` will allow in `useLayoutEffect`.
   */
  wouldApply(candidate: ChatVirtualAnchorCorrectionCandidate): boolean {
    return this.evaluate(candidate).allow
  }

  shouldApply(candidate: ChatVirtualAnchorCorrectionCandidate): boolean {
    const decision = this.evaluate(candidate)
    if (decision.shouldReset) {
      this.reset()
    }
    if (decision.trackClampedScrollTop) {
      this.lastAppliedScrollTop = candidate.currentScrollTop
    }
    if (decision.shouldTrip) {
      this.tripped = true
    }
    return decision.allow
  }

  recordApplied(applied: ChatVirtualAnchorCorrectionApplied): void {
    const delta = applied.target - applied.previousScrollTop
    const direction: -1 | 0 | 1 = delta > CHAT_VIRTUAL_ANCHOR_CORRECTION_TOLERANCE_PX
      ? 1
      : delta < -CHAT_VIRTUAL_ANCHOR_CORRECTION_TOLERANCE_PX
        ? -1
        : 0
    if (direction !== 0) {
      if (this.lastDirection !== 0 && direction !== this.lastDirection) {
        this.directionReversals += 1
      }
      this.lastDirection = direction
    }
    this.entries.push({
      target: applied.target,
      appliedScrollTop: applied.appliedScrollTop,
    })
    this.lastAppliedScrollTop = applied.appliedScrollTop
    this.rowCount = applied.rowKeys.length
    this.firstRowKey = applied.rowKeys[0]
    this.lastRowKey = applied.rowKeys[applied.rowKeys.length - 1]
  }
}
/** Fixed vertical footprint of the timestamp/copy action row beneath an agent run. */
export interface ChatTurnRenderManifestHeightOptions {
  includeAgentRunActions?: boolean
}

export function computeChatVirtualOffsets(heights: readonly number[]): number[] {
  const offsets = new Array<number>(heights.length + 1)
  offsets[0] = 0
  for (let index = 0; index < heights.length; index += 1) {
    offsets[index + 1] = offsets[index] + heights[index]
  }
  return offsets
}

// A resize changes one block of local prefix sums and the starts of later
// blocks. Keep the previous snapshot intact for scroll anchoring.
const BLOCK_SIZE = 128

export class ChatRowOffsets {
  private constructor(
    readonly length: number,
    private readonly starts: number[],
    private readonly blocks: number[][],
  ) {}

  static fromHeights(heights: number[]): ChatRowOffsets {
    const starts = [0]
    const blocks: number[][] = []
    for (let index = 0; index < heights.length; index += BLOCK_SIZE) {
      const block = computeChatVirtualOffsets(heights.slice(index, index + BLOCK_SIZE))
      blocks.push(block)
      starts.push(starts[starts.length - 1] + block[block.length - 1])
    }
    return new ChatRowOffsets(heights.length + 1, starts, blocks)
  }

  at(index: number): number {
    const block = Math.floor(index / BLOCK_SIZE)
    const local = index % BLOCK_SIZE
    return this.starts[block] + (local === 0 ? 0 : this.blocks[block][local])
  }

  height(index: number): number {
    return this.at(index + 1) - this.at(index)
  }

  withHeights(changes: ReadonlyMap<number, number>): ChatRowOffsets {
    let next: ChatRowOffsets | undefined
    for (const [index, height] of changes) {
      const delta = height - this.height(index)
      if (!delta) continue
      next ??= new ChatRowOffsets(this.length, this.starts.slice(), this.blocks.slice())
      const block = Math.floor(index / BLOCK_SIZE)
      if (next.blocks[block] === this.blocks[block]) next.blocks[block] = this.blocks[block].slice()
      const offsets = next.blocks[block]
      for (let i = index % BLOCK_SIZE + 1; i < offsets.length; i++) offsets[i] += delta
      for (let i = block + 1; i < next.starts.length; i++) next.starts[i] += delta
    }
    return next ?? this
  }
}

export function findChatVirtualRowIndexAt(offsets: ChatOffsets, top: number): number {
  const rowCount = offsets.length - 1
  if (rowCount <= 0) return 0
  let low = 0
  let high = rowCount - 1
  while (low < high) {
    const middle = (low + high) >> 1
    if (offsets.at(middle + 1)! <= top) {
      low = middle + 1
    } else {
      high = middle
    }
  }
  return low
}

export function findChatVirtualVisibleRange(
  offsets: ChatOffsets,
  scrollTop: number,
  viewportHeight: number,
  overscanPx = DEFAULT_CHAT_TURN_OVERSCAN_PX,
): { startIndex: number; endIndex: number } {
  const rowCount = offsets.length - 1
  if (rowCount <= 0) return { startIndex: 0, endIndex: -1 }
  const startIndex = findChatVirtualRowIndexAt(
    offsets,
    Math.max(0, scrollTop - overscanPx),
  )
  const endIndex = findChatVirtualRowIndexAt(
    offsets,
    Math.min(offsets.at(rowCount)!, scrollTop + viewportHeight + overscanPx),
  )
  return { startIndex, endIndex: Math.min(endIndex, rowCount - 1) }
}

/**
 * Select a data-preparation runway independently from the mounted DOM
 * overscan. Chat turns can take hundreds of milliseconds to project, so their
 * rich models must start loading several viewport lengths before the mounted
 * window reaches them. Keeping before/after distances separate lets the
 * caller spend most of that runway in the current scroll direction.
 */
export function findChatVirtualPrefetchRange(
  offsets: ChatOffsets,
  scrollTop: number,
  viewportHeight: number,
  beforePx: number,
  afterPx: number,
): { startIndex: number; endIndex: number } {
  const rowCount = offsets.length - 1
  if (rowCount <= 0) return { startIndex: 0, endIndex: -1 }
  const startIndex = findChatVirtualRowIndexAt(
    offsets,
    Math.max(0, scrollTop - Math.max(0, beforePx)),
  )
  const endIndex = findChatVirtualRowIndexAt(
    offsets,
    Math.min(
      offsets.at(rowCount)!,
      scrollTop + Math.max(0, viewportHeight) + Math.max(0, afterPx),
    ),
  )
  return { startIndex, endIndex: Math.min(endIndex, rowCount - 1) }
}

export function syncChatRowMeasurement(
  row: ChatVirtualRow,
  previousMeasurements: Map<string, ChatVirtualMeasurementSnapshot>,
  measuredHeights: Map<string, ChatVirtualMeasuredHeightSnapshot>,
): boolean {
  let dropped = false
  const previous = previousMeasurements.get(row.key)
  const measured = measuredHeights.get(row.key)
  if (
    previous
    && previous.measurementIdentity !== row.measurementIdentity
    && measured?.measurementIdentity !== row.measurementIdentity
  ) {
    dropped = measuredHeights.delete(row.key)
  }
  previousMeasurements.set(row.key, {
    estimatedHeight: row.estimatedHeight,
    measurementIdentity: row.measurementIdentity,
  })
  return dropped
}

/**
 * Discard a measured height when the logical row changes presentation.
 *
 * Projection-to-rich hydration and disclosure-state changes both update the
 * measurement identity. Their deterministic estimate describes the incoming
 * subtree, while the retained measurement describes the outgoing subtree.
 * Reusing the old value clips or leaves blank space for a frame before
 * ResizeObserver catches up. Switching to the new deterministic geometry in
 * the same render avoids that stale-layout flash.
 */
export function dropStaleChatVirtualMeasurements(
  rows: readonly ChatVirtualRow[],
  previousMeasurements: Map<string, ChatVirtualMeasurementSnapshot>,
  measuredHeights: Map<string, ChatVirtualMeasuredHeightSnapshot>,
): boolean {
  let dropped = false
  const liveKeys = new Set<string>()
  for (const row of rows) {
    liveKeys.add(row.key)
    dropped = syncChatRowMeasurement(row, previousMeasurements, measuredHeights) || dropped
  }

  for (const key of Array.from(previousMeasurements.keys())) {
    if (!liveKeys.has(key)) previousMeasurements.delete(key)
  }
  for (const key of Array.from(measuredHeights.keys())) {
    if (!liveKeys.has(key)) dropped = measuredHeights.delete(key) || dropped
  }
  return dropped
}

/**
 * Keep the same logical row and the same offset within that row at the top of
 * the viewport after rows are prepended or measured heights change.
 */
export function resolveChatVirtualAnchorScrollTop(
  previous: ChatVirtualLayoutSnapshot,
  nextOffsets: ChatOffsets,
  nextRowKeys: readonly string[],
): number | null {
  if (previous.rowKeys.length === 0 || nextRowKeys.length === 0) return null
  const anchorIndex = findChatVirtualRowIndexAt(previous.offsets, previous.scrollTop)
  const anchorKey = previous.rowKeys[anchorIndex]
  const nextIndex = previous.rowKeys === nextRowKeys ? anchorIndex : nextRowKeys.indexOf(anchorKey)
  if (nextIndex < 0) return null

  const previousRowTop = previous.offsets.at(anchorIndex) ?? 0
  const offsetWithinAnchor = Math.max(0, previous.scrollTop - previousRowTop)
  const nextRowTop = nextOffsets.at(nextIndex) ?? 0
  const nextRowBottom = nextOffsets.at(nextIndex + 1) ?? nextRowTop
  return nextRowTop + Math.min(offsetWithinAnchor, Math.max(0, nextRowBottom - nextRowTop))
}

export function estimateWrappedTextLineCount(text: string, charactersPerLine: number): number {
  const safeCharactersPerLine = Math.max(1, Math.floor(charactersPerLine))
  if (!text) return 1
  let lineCount = 0
  for (const line of text.split('\n')) {
    lineCount += Math.max(1, Math.ceil(line.length / safeCharactersPerLine))
  }
  return lineCount
}

export function estimateChatTextRenderManifestHeight(
  manifest: ChatTextRenderManifest,
  charactersPerLine: number,
  lineHeight: number,
): number {
  const wrappedProseLines = Math.max(
    1,
    manifest.proseExplicitLineCount,
    Math.ceil(manifest.proseCharacterCount / Math.max(1, charactersPerLine)),
  )
  const codeHeight = manifest.codeBlockLineCounts.reduce((height, lineCount) => (
    height + Math.min(288, Math.max(1, lineCount) * 18 + 24) + 12
  ), 0)
  // Explicit blank lines already reserve most Markdown margin. Code-heavy
  // responses amplify that reservation because their capped block geometry is
  // also exact, so adding Markdown margin a second time makes those rows shrink
  // when the real response mounts. Prose-only surfaces still need the bounded
  // structural correction for paragraph/list/card spacing.
  const markdownSpacing = manifest.codeBlockLineCounts.length === 0
    ? Math.max(0, manifest.blockBreakCount ?? 0) * 8
      + Math.max(0, manifest.headingCount ?? 0) * 8
      + Math.max(0, manifest.listItemCount ?? 0) * 2
      + Math.max(0, manifest.tableRowCount ?? 0) * 4
    : 0
  return wrappedProseLines * lineHeight
    + codeHeight
    + manifest.imageCount * 180
    + markdownSpacing
}

/**
 * Estimate the eventual rich turn from main's string-free structural manifest.
 * Completed work is represented by disclosure headers; error blocks are open
 * by design, so their bounded text/tool geometry is included as well.
 */
export function estimateChatTurnRenderManifestHeight(
  value: unknown,
  charactersPerLine: number,
  options: ChatTurnRenderManifestHeightOptions = {},
): number | undefined {
  const manifest = value as (Omit<ChatTurnRenderManifest, 'version'> & { version: 1 | 2 }) | undefined
  if (!manifest || (manifest.version !== 1 && manifest.version !== 2)) return undefined
  if (!Array.isArray(manifest.finalAssistantBlocks)
    || !Array.isArray(manifest.topLevelStatusBlocks)
    || !Array.isArray(manifest.planDocumentBlocks)
    || !Array.isArray(manifest.workBlocks)
    || !Array.isArray(manifest.fileSummaryCounts)) return undefined

  let height = options.includeAgentRunActions === false
    ? 0
    : CHAT_AGENT_RUN_ACTIONS_HEIGHT_PX
  for (const block of manifest.finalAssistantBlocks) {
    height += 24 + estimateChatTextRenderManifestHeight(block, charactersPerLine, 24)
  }
  for (const block of manifest.topLevelStatusBlocks) {
    height += 24 + estimateChatTextRenderManifestHeight(block, charactersPerLine, 22)
  }
  for (const block of manifest.planDocumentBlocks) {
    height += 72 + estimateChatTextRenderManifestHeight(block, charactersPerLine, 22)
  }
  for (const block of manifest.workBlocks) {
    if (block.itemCount > 0) height += 52
    for (const pinned of block.pinnedStatusBlocks) {
      height += 24 + estimateChatTextRenderManifestHeight(pinned, charactersPerLine, 22)
    }
    if (block.hasError) {
      height += block.toolRowCount * 38
      for (const text of block.expandedTextBlocks) {
        height += 16 + estimateChatTextRenderManifestHeight(text, charactersPerLine, 20)
      }
    }
  }
  height += Math.max(0, manifest.contextCompactionCount) * 64
  height += Math.max(0, manifest.compactionToolCount) * 56
  for (const fileCount of manifest.fileSummaryCounts) {
    if (fileCount <= 0) continue
    height += layoutChatFileSummaryHeight(fileCount)
  }
  return Math.max(56, Math.ceil(height))
}
