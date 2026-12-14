import { describe, expect, it } from 'vitest'

import {
  CHAT_AGENT_RUN_ACTIONS_HEIGHT_PX,
  ChatRowOffsets,
  computeChatVirtualOffsets,
  dropStaleChatVirtualMeasurements,
  estimateChatTurnRenderManifestHeight,
  estimateWrappedTextLineCount,
  findChatVirtualPrefetchRange,
  findChatVirtualVisibleRange,
  resolveChatVirtualAnchorScrollTop,
  type ChatVirtualMeasurementSnapshot,
  type ChatVirtualRow,
} from '../chatTurnVirtualization'

describe('chat turn virtualization', () => {
  it.each([0, 1, 127, 128, 129, 256, 5_000])('matches a full layout across %i rows after batched resizes', (size) => {
    const heights = Array.from({ length: size }, (_, i) => i % 71 + 80)
    const previous = ChatRowOffsets.fromHeights(heights)
    const original = computeChatVirtualOffsets(heights)
    const changes = new Map<number, number>()
    for (const i of [0, 1, 126, 127, 128, 129, 255, 256, size - 1]) {
      if (i >= 0 && i < size) changes.set(i, i % 2 ? heights[i] - 1 : heights[i] + 400)
    }
    const updated = previous.withHeights(changes)
    for (const [i, height] of changes) heights[i] = height
    const next = computeChatVirtualOffsets(heights)
    expect(updated.withHeights(changes)).toBe(updated)
    expect(original.map((_, i) => previous.at(i))).toEqual(original)
    expect(next.map((_, i) => updated.at(i))).toEqual(next)
    expect(heights.map((_, i) => updated.height(i))).toEqual(heights)
    const top = original[Math.floor(size / 2)]
    expect(findChatVirtualVisibleRange(updated, top, 600)).toEqual(findChatVirtualVisibleRange(next, top, 600))
    expect(findChatVirtualPrefetchRange(updated, top, 600, 20, 700))
      .toEqual(findChatVirtualPrefetchRange(next, top, 600, 20, 700))
    const rowKeys = heights.map((_, i) => String(i))
    expect(resolveChatVirtualAnchorScrollTop({ offsets: previous, rowKeys, scrollTop: top }, updated, rowKeys))
      .toBe(resolveChatVirtualAnchorScrollTop({ offsets: original, rowKeys, scrollTop: top }, next, [...rowKeys]))
  })

  it.each([
    [1, 111],
    [2, 148],
    [3, 185],
    [4, 222],
    [5, 222],
  ])('reserves exact collapsed file-summary geometry for %i edited files', (fileCount, expectedHeight) => {
    expect(estimateChatTurnRenderManifestHeight({
      version: 2,
      finalAssistantBlocks: [],
      topLevelStatusBlocks: [],
      planDocumentBlocks: [],
      workBlocks: [],
      contextCompactionCount: 0,
      compactionToolCount: 0,
      fileSummaryCounts: [fileCount],
      orderedBlocks: [{ kind: 'file-summary', blockIndex: 0 }],
    }, 80, { includeAgentRunActions: false })).toBe(expectedHeight)
  })

  it('selects only rows inside the viewport overscan', () => {
    const offsets = computeChatVirtualOffsets([100, 200, 300, 400, 500])
    expect(offsets).toEqual([0, 100, 300, 600, 1000, 1500])
    expect(findChatVirtualVisibleRange(offsets, 650, 200, 100)).toEqual({
      startIndex: 2,
      endIndex: 3,
    })
  })

  it('uses asymmetric pixel runways for velocity-aware prefetch', () => {
    const offsets = computeChatVirtualOffsets(Array.from({ length: 12 }, () => 100))

    expect(findChatVirtualPrefetchRange(offsets, 500, 200, 400, 100)).toEqual({
      startIndex: 1,
      endIndex: 8,
    })
    expect(findChatVirtualPrefetchRange(offsets, 500, 200, 100, 400)).toEqual({
      startIndex: 4,
      endIndex: 11,
    })
  })

  it('keeps the same row and intra-row offset when earlier rows prepend', () => {
    const previousOffsets = computeChatVirtualOffsets([100, 200, 300])
    const nextOffsets = computeChatVirtualOffsets([80, 120, 100, 200, 300])
    const target = resolveChatVirtualAnchorScrollTop(
      {
        offsets: previousOffsets,
        rowKeys: ['a', 'b', 'c'],
        scrollTop: 150,
      },
      nextOffsets,
      ['older-a', 'older-b', 'a', 'b', 'c'],
    )
    expect(target).toBe(350)
  })

  it('corrects the anchor when a measured row above it changes height', () => {
    const target = resolveChatVirtualAnchorScrollTop(
      {
        offsets: computeChatVirtualOffsets([100, 100, 100]),
        rowKeys: ['a', 'b', 'c'],
        scrollTop: 220,
      },
      computeChatVirtualOffsets([180, 100, 100]),
      ['a', 'b', 'c'],
    )
    expect(target).toBe(300)
  })

  it('drops measurements across content identity changes and removes deleted rows', () => {
    const rows: ChatVirtualRow[] = [
      { key: 'a', estimatedHeight: 100, measurementIdentity: 'a:old' },
      { key: 'b', estimatedHeight: 200, measurementIdentity: 'b:stable' },
      { key: 'c', estimatedHeight: 300, measurementIdentity: 'c:removed' },
    ]
    const snapshots = new Map<string, ChatVirtualMeasurementSnapshot>(rows.map((row) => [
      row.key,
      { estimatedHeight: row.estimatedHeight, measurementIdentity: row.measurementIdentity },
    ]))
    const measurements = new Map([
      ['a', { height: 110, measurementIdentity: 'a:old' }],
      ['b', { height: 210, measurementIdentity: 'b:stable' }],
      ['c', { height: 310, measurementIdentity: 'c:removed' }],
    ])

    dropStaleChatVirtualMeasurements(
      [
        { key: 'a', estimatedHeight: 140, measurementIdentity: 'a:new' },
        rows[1],
      ],
      snapshots,
      measurements,
    )

    expect(measurements.has('a')).toBe(false)
    expect(measurements.get('b')?.height).toBe(210)
    expect(measurements.has('c')).toBe(false)
    expect(snapshots.has('c')).toBe(false)
  })

  it('uses deterministic rich geometry when flat content becomes rich', () => {
    const snapshots = new Map<string, ChatVirtualMeasurementSnapshot>([
      ['a', { estimatedHeight: 140, measurementIdentity: 'a:flat' }],
      ['b', { estimatedHeight: 200, measurementIdentity: 'b:stable' }],
    ])
    const measurements = new Map([
      ['a', { height: 1200, measurementIdentity: 'a:flat' }],
      ['b', { height: 200, measurementIdentity: 'b:stable' }],
    ])

    dropStaleChatVirtualMeasurements(
      [
        { key: 'a', estimatedHeight: 180, measurementIdentity: 'a:rich' },
        { key: 'b', estimatedHeight: 200, measurementIdentity: 'b:stable' },
      ],
      snapshots,
      measurements,
    )

    const richOffsets = computeChatVirtualOffsets([
      measurements.get('a')?.height ?? 180,
      measurements.get('b')?.height ?? 200,
    ])
    expect(resolveChatVirtualAnchorScrollTop(
      {
        offsets: computeChatVirtualOffsets([1200, 200]),
        rowKeys: ['a', 'b'],
        scrollTop: 900,
      },
      richOffsets,
      ['a', 'b'],
    )).toBe(180)
  })

  it('estimates wrapped and explicit lines without creating one giant placeholder', () => {
    expect(estimateWrappedTextLineCount('1234567890', 4)).toBe(3)
    expect(estimateWrappedTextLineCount('one\ntwo', 80)).toBe(2)
  })

  it('always reserves the completed agent action footer in projection geometry', () => {
    const manifest = {
      version: 2 as const,
      finalAssistantBlocks: [{
        proseCharacterCount: 800,
        proseExplicitLineCount: 12,
        codeBlockLineCounts: [],
        imageCount: 0,
        blockBreakCount: 2,
        headingCount: 0,
        listItemCount: 0,
        tableRowCount: 0,
      }],
      topLevelStatusBlocks: [],
      planDocumentBlocks: [],
      workBlocks: [],
      contextCompactionCount: 0,
      compactionToolCount: 0,
      fileSummaryCounts: [],
      orderedBlocks: [{ kind: 'final-assistant' as const, blockIndex: 0 }],
    }

    const withActions = estimateChatTurnRenderManifestHeight(manifest, 80)
    const withoutActions = estimateChatTurnRenderManifestHeight(
      manifest,
      80,
      { includeAgentRunActions: false },
    )

    expect(withActions).toBe((withoutActions ?? 0) + CHAT_AGENT_RUN_ACTIONS_HEIGHT_PX)
  })

  it('reserves structural height for worked, steering, code, plan, and diff surfaces', () => {
    const height = estimateChatTurnRenderManifestHeight({
      version: 1,
      finalAssistantBlocks: [{
        proseCharacterCount: 160,
        proseExplicitLineCount: 2,
        codeBlockLineCounts: [20],
        imageCount: 0,
        blockBreakCount: 2,
        headingCount: 1,
        listItemCount: 0,
        tableRowCount: 0,
      }],
      topLevelStatusBlocks: [{
        proseCharacterCount: 20,
        proseExplicitLineCount: 1,
        codeBlockLineCounts: [],
        imageCount: 0,
        blockBreakCount: 0,
        headingCount: 0,
        listItemCount: 0,
        tableRowCount: 0,
      }],
      planDocumentBlocks: [{
        proseCharacterCount: 240,
        proseExplicitLineCount: 6,
        codeBlockLineCounts: [4],
        imageCount: 0,
        blockBreakCount: 3,
        headingCount: 1,
        listItemCount: 3,
        tableRowCount: 0,
      }],
      workBlocks: [{
        itemCount: 8,
        toolRowCount: 5,
        hasError: false,
        expandedTextBlocks: [],
        pinnedStatusBlocks: [{
          proseCharacterCount: 20,
          proseExplicitLineCount: 1,
          codeBlockLineCounts: [],
          imageCount: 0,
          blockBreakCount: 0,
          headingCount: 0,
          listItemCount: 0,
          tableRowCount: 0,
        }],
      }],
      contextCompactionCount: 1,
      compactionToolCount: 1,
      fileSummaryCounts: [5],
    }, 80)

    // A final response with a capped 20-line code block, one collapsed Worked
    // disclosure with a pinned steering row, a plan card, compaction markers,
    // and a collapsed five-file review card must not degrade to text-only size.
    expect(height).toBeGreaterThan(1_100)
  })

  it('accounts for work contents when an error keeps the disclosure expanded', () => {
    const height = estimateChatTurnRenderManifestHeight({
      version: 1,
      finalAssistantBlocks: [],
      topLevelStatusBlocks: [],
      planDocumentBlocks: [],
      workBlocks: [{
        itemCount: 4,
        toolRowCount: 3,
        hasError: true,
        expandedTextBlocks: [{
          proseCharacterCount: 400,
          proseExplicitLineCount: 4,
          codeBlockLineCounts: [10],
          imageCount: 0,
          blockBreakCount: 2,
          headingCount: 0,
          listItemCount: 2,
          tableRowCount: 0,
        }],
        pinnedStatusBlocks: [],
      }],
      contextCompactionCount: 0,
      compactionToolCount: 0,
      fileSummaryCounts: [],
    }, 50)

    expect(height).toBeGreaterThan(500)
  })

  it('does not double-count Markdown spacing beside exact code geometry', () => {
    const base = {
      version: 1 as const,
      finalAssistantBlocks: [],
      topLevelStatusBlocks: [],
      planDocumentBlocks: [],
      workBlocks: [],
      contextCompactionCount: 0,
      compactionToolCount: 0,
      fileSummaryCounts: [],
    }
    const text = {
      proseCharacterCount: 800,
      proseExplicitLineCount: 30,
      codeBlockLineCounts: [20],
      imageCount: 0,
      blockBreakCount: 12,
      headingCount: 3,
      listItemCount: 20,
      tableRowCount: 0,
    }

    const withMarkdownStructure = estimateChatTurnRenderManifestHeight({
      ...base,
      finalAssistantBlocks: [text],
    }, 80)
    const withoutMarkdownStructure = estimateChatTurnRenderManifestHeight({
      ...base,
      finalAssistantBlocks: [{
        ...text,
        blockBreakCount: 0,
        headingCount: 0,
        listItemCount: 0,
      }],
    }, 80)

    expect(withMarkdownStructure).toBe(withoutMarkdownStructure)
  })
})
