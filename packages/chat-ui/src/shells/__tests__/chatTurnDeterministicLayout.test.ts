import { describe, expect, it } from 'vitest'

import type { AgentRunEntry } from '@inspector/chat-core'
import { buildChatTurnRestorationSource } from '@inspector/chat-core'
import {
  buildChatTurnLayoutPlan,
  getCachedChatTurnLayoutPlanFromSource,
  getCachedChatUserMessageHeight,
  invalidateChatTurnLayoutCaches,
  layoutChatFileSummaryHeight,
  layoutChatUserMessageHeight,
  layoutChatMarkdownHeight,
  resolveInlineChatTranscriptRowWidth,
  type ChatTextMeasurer,
} from '../chatTurnDeterministicLayout'

const deterministicMeasurer: ChatTextMeasurer = {
  measure(text, font) {
    const size = Number(font.match(/(\d+(?:\.\d+)?)px/)?.[1] ?? 14)
    return Array.from(text).reduce((width, character) => (
      width + (character === 'W' ? size : character === 'i' ? size * 0.25 : size * 0.5)
    ), 0)
  },
}

function assistantRun(text: string): AgentRunEntry {
  return {
    key: 'run',
    runId: 'run',
    turnIndex: 1,
    items: [{
      kind: 'assistant',
      key: 'assistant',
      runId: 'run',
      segmentId: 'assistant',
      text,
      isFinal: true,
    }],
  }
}

describe('deterministic chat turn layout', () => {
  it('reuses a full pass of 5,000 user heights when the capped bubble width is unchanged', () => {
    let calls = 0
    const measurer: ChatTextMeasurer = {
      measure(text, font) {
        calls++
        return deterministicMeasurer.measure(text, font)
      },
    }
    const entries = Array.from({ length: 5_000 }, (_, id) => ({ text: 'Prompt ' + id }))
    const heights = (width: number) => entries.map(entry => getCachedChatUserMessageHeight(entry, width, { measurer }))
    const first = heights(760)
    const initialCalls = calls
    expect(initialCalls).toBeGreaterThan(0)
    expect(heights(1024)).toEqual(first)
    expect(calls).toBe(initialCalls)
    invalidateChatTurnLayoutCaches()
    getCachedChatUserMessageHeight(entries[0]!, 1024, { measurer })
    expect(calls).toBeGreaterThan(initialCalls)
  })

  it('remeasures changed content, available space, attachments and typography', () => {
    const input = { text: 'W'.repeat(30), contentAsHTML: false, attachments: [] as string[] }
    const options = { measurer: deterministicMeasurer, fontFamily: 'Test Sans', intraTurn: false }
    const height = (width = 320) => {
      const actual = getCachedChatUserMessageHeight(input, width, options)
      expect(actual).toBe(layoutChatUserMessageHeight(input, width, options))
      return actual
    }
    const wide = height(760)
    expect(height()).toBeGreaterThan(wide)
    input.text = '<p>abc</p>'.repeat(6)
    const literal = height()
    input.contentAsHTML = true
    const parsed = height()
    expect(parsed).toBeGreaterThan(literal)
    input.attachments.push('a')
    expect(height()).toBeGreaterThan(parsed)
    options.intraTurn = true
    height()
    options.measurer = { measure: (_, font) => font.endsWith('Test Sans') ? 500 : 1 }
    input.text = 'abc def'
    const large = height()
    options.fontFamily = 'Other'
    expect(height()).toBeLessThan(large)
    options.measurer = { measure: () => 500 }
    expect(height()).toBe(large)
  })

  it.each(['Hello123  abc 456', "Don't split 3.14", '例文です 👋🏾 voilà'])(
    'preserves browser word boundaries for %s',
    (text) => {
      const units: string[] = []
      layoutChatUserMessageHeight({ text }, 760, {
        measurer: { measure(unit) { units.push(unit); return 1 } },
      })
      const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' })
      expect(units).toEqual(Array.from(segmenter.segment(text), part => part.segment))
    },
  )

  it.each([320, 640])('keeps truncated reconnect rows at 28px at %ipx width', (width) => {
    const run: AgentRunEntry = {
      key: 'run', runId: 'run', turnIndex: 1,
      items: ['Reconnecting… 1/5', 'Reconnecting to the provider… '.repeat(12)].map((message, index) => ({
        kind: 'system', key: `reconnect-${index}`, runId: 'run', level: 'info',
        display: 'status', presentation: 'reconnecting', message,
      })),
    }
    const layout = buildChatTurnLayoutPlan([run], width, {
      measurer: deterministicMeasurer,
      fontFamily: 'Test Sans',
    })
    const work = layout.blocks.find((block) => block.kind === 'work')
    expect(work?.workSegmentHeights).toEqual([28, 28])
    expect(work?.height).toBe(40 + 2 * 28)
  })

  it('uses the same width and font-aware compiler for restored and rich turns', () => {
    const run = assistantRun('## Result\n\n' + 'WWWW wide words and iii narrow words. '.repeat(25) + '\n\n| File | Change |\n|---|---|\n| one | two |')
    run.items.unshift(
      { kind: 'thinking', key: 'work', text: 'Hidden work '.repeat(10_000), isComplete: true },
      ...Array.from({ length: 4 }, (_, index) => ({
        kind: 'system' as const, key: `reconnect-${index}`, level: 'info' as const,
        display: 'status' as const, presentation: 'reconnecting' as const, message: 'Reconnecting…',
      })),
    )
    const source = buildChatTurnRestorationSource([run])!
    source.fileSummaryCounts = [6]
    source.orderedBlocks.push({ kind: 'file-summary', blockIndex: 0 })
    const options = { measurer: deterministicMeasurer, fontFamily: 'Test Sans', monoFontFamily: 'Test Mono' }
    for (const width of [360, 640, 800, 1_200]) {
      for (const includeAgentRunActions of [true, false]) {
        const restored = getCachedChatTurnLayoutPlanFromSource(source, width, { ...options, includeAgentRunActions })
        const rich = buildChatTurnLayoutPlan([run], width, { ...options, includeAgentRunActions })
        expect(restored.height).toBe(rich.height + layoutChatFileSummaryHeight(6))
        expect(restored.blocks[0].height).toBe(152)
        expect(restored.blocks.at(-1)?.height).toBe(222)
      }
    }
    const narrow = getCachedChatTurnLayoutPlanFromSource(source, 360, options)
    expect(getCachedChatTurnLayoutPlanFromSource(source, 360, options)).toBe(narrow)
    expect(getCachedChatTurnLayoutPlanFromSource(source, 800, options).height).toBeLessThan(narrow.height)
    invalidateChatTurnLayoutCaches()
    expect(getCachedChatTurnLayoutPlanFromSource(source, 360, options)).not.toBe(narrow)
  })
  it.each([
    [1, 111],
    [2, 148],
    [3, 185],
    [4, 222],
    [5, 222],
  ])('matches the rendered collapsed file summary height for %i edited files', (fileCount, expectedHeight) => {
    expect(layoutChatFileSummaryHeight(fileCount)).toBe(expectedHeight)
  })

  it('uses measured glyph widths instead of character-count estimates', () => {
    const wide = layoutChatMarkdownHeight('WWWW WWWW WWWW', 60, {
      measurer: deterministicMeasurer,
      fontFamily: 'Test Sans',
    })
    const narrow = layoutChatMarkdownHeight('iiii iiii iiii', 60, {
      measurer: deterministicMeasurer,
      fontFamily: 'Test Sans',
    })
    expect(wide).toBeGreaterThan(narrow)
  })

  it('collapses adjacent markdown margins like the browser layout', () => {
    const height = layoutChatMarkdownHeight('Before\n\n- one\n- two\n\nAfter', 500, {
      measurer: deterministicMeasurer,
      fontFamily: 'Test Sans',
    })

    expect(height).toBe(107)
  })

  it('merges consecutive code-led paragraphs into the renderer inline flow', () => {
    const height = layoutChatMarkdownHeight(
      'Before\n\n`first code line`\n\n`second code line`\n\nAfter',
      500,
      {
        measurer: deterministicMeasurer,
        fontFamily: 'Test Sans',
        monoFontFamily: 'Test Mono',
      },
    )

    expect(height).toBe(79)
  })

  it('produces stable width-keyed geometry with the action row included', () => {
    const text = 'A response that wraps over several words. '.repeat(8)
    const first = buildChatTurnLayoutPlan([assistantRun(text)], 240, {
      measurer: deterministicMeasurer,
      fontFamily: 'Test Sans',
      monoFontFamily: 'Test Mono',
    })
    const second = buildChatTurnLayoutPlan([assistantRun(text)], 240, {
      measurer: deterministicMeasurer,
      fontFamily: 'Test Sans',
      monoFontFamily: 'Test Mono',
    })
    const withoutActions = buildChatTurnLayoutPlan([assistantRun(text)], 240, {
      measurer: deterministicMeasurer,
      fontFamily: 'Test Sans',
      monoFontFamily: 'Test Mono',
      includeAgentRunActions: false,
    })
    expect(second).toEqual(first)
    expect(first.height - withoutActions.height).toBe(40)
  })

  it('uses the real capped transcript width instead of the outer scroll viewport', () => {
    expect(resolveInlineChatTranscriptRowWidth(1_048)).toBe(768)
    expect(resolveInlineChatTranscriptRowWidth(640)).toBe(608)

    const text = 'WWWW '.repeat(100)
    const wideViewport = buildChatTurnLayoutPlan([assistantRun(text)], 1_048, {
      measurer: deterministicMeasurer,
      fontFamily: 'Test Sans',
    })
    const cappedViewport = buildChatTurnLayoutPlan([assistantRun(text)], 800, {
      measurer: deterministicMeasurer,
      fontFamily: 'Test Sans',
    })
    expect(wideViewport).toEqual(cappedViewport)
  })

  it('includes the always-present user action row and attachment stack', () => {
    const oneLine = layoutChatUserMessageHeight({ text: 'hello' }, 1_048, {
      measurer: deterministicMeasurer,
      fontFamily: 'Test Sans',
    })
    const steering = layoutChatUserMessageHeight({ text: 'hello' }, 1_048, {
      intraTurn: true,
      measurer: deterministicMeasurer,
      fontFamily: 'Test Sans',
    })
    const oneAttachment = layoutChatUserMessageHeight({ text: 'hello', attachments: [{}] }, 1_048, {
      measurer: deterministicMeasurer,
      fontFamily: 'Test Sans',
    })
    const attachmentStack = layoutChatUserMessageHeight({ text: 'hello', attachments: [{}, {}] }, 1_048, {
      measurer: deterministicMeasurer,
      fontFamily: 'Test Sans',
    })

    expect(oneLine).toBe(80)
    expect(steering).toBe(82)
    expect(oneAttachment - oneLine).toBe(67)
    expect(attachmentStack - oneLine).toBe(126)
  })

  it('measures the rendered text inside HTML-backed user messages', () => {
    const htmlBacked = layoutChatUserMessageHeight({
      text: '<p>hello</p>',
      contentAsHTML: true,
      imageAttachments: [{}],
    }, 200, {
      measurer: deterministicMeasurer,
      fontFamily: 'Test Sans',
    })
    const renderedTextOnly = layoutChatUserMessageHeight({
      text: 'hello',
      imageAttachments: [{}],
    }, 200, {
      measurer: deterministicMeasurer,
      fontFamily: 'Test Sans',
    })

    expect(htmlBacked).toBe(renderedTextOnly)
  })

  it.each(['user', 'question-answer'])('keeps completed work collapsed and reserves only visible %s steering status', (steeringSource) => {
    const baseRun: AgentRunEntry = {
      key: 'run',
      runId: 'run',
      turnIndex: 1,
      items: [
        {
          kind: 'thinking',
          key: 'thinking',
          runId: 'run',
          text: 'WWWW '.repeat(80),
          isComplete: true,
        },
        {
          kind: 'system',
          key: 'steer',
          runId: 'run',
          level: 'info',
          display: 'status',
          presentation: 'steering',
          message: 'Steered conversation',
          details: { steeringSource },
        },
      ],
    }
    const collapsed = buildChatTurnLayoutPlan([baseRun], 260, {
      measurer: deterministicMeasurer,
      fontFamily: 'Test Sans',
    })
    const failed = buildChatTurnLayoutPlan([{
      ...baseRun,
      items: [
        ...baseRun.items,
        { kind: 'error', key: 'error', runId: 'run', message: 'Failed' },
      ],
    }], 260, {
      measurer: deterministicMeasurer,
      fontFamily: 'Test Sans',
    })
    const withoutSteering = buildChatTurnLayoutPlan([{ ...baseRun, items: baseRun.items.slice(0, 1) }], 260, {
      measurer: deterministicMeasurer, fontFamily: 'Test Sans',
    })
    if (steeringSource === 'question-answer') expect(collapsed.height).toBe(withoutSteering.height)
    else expect(collapsed.height).toBeGreaterThan(withoutSteering.height)
    expect(collapsed.blocks[0]?.workSegmentHeights?.at(-1)).toBe(steeringSource === 'question-answer' ? 0 : 28)
    expect(failed.height).toBeGreaterThan(collapsed.height)
    expect(collapsed.blocks[0]?.workBodyHeight).toBeGreaterThan(0)
  })

  it('measures inline code runs inside list items instead of the stripped text', () => {
    const options = { measurer: deterministicMeasurer, fontFamily: 'Test Sans', monoFontFamily: 'Test Mono' }
    const plain = layoutChatMarkdownHeight('- aa bb cc dd ee ff gg hh', 120, options)
    const coded = layoutChatMarkdownHeight('- `aa` `bb` `cc` `dd` `ee` `ff` `gg` `hh`', 120, options)
    // Each inline code span carries px-1 padding, so the coded item wraps onto more lines.
    expect(coded).toBeGreaterThan(plain)
  })

  it('measures bold runs in paragraphs at the semibold weight', () => {
    const boldAware: ChatTextMeasurer = {
      measure(text, font) {
        const weight = Number(font.match(/^(\d+) /)?.[1] ?? 400)
        return deterministicMeasurer.measure(text, font) * (weight >= 600 ? 1.3 : 1)
      },
    }
    const options = { measurer: boldAware, fontFamily: 'Test Sans' }
    const plain = layoutChatMarkdownHeight('aaaa bbbb cccc dddd eeee ffff', 120, options)
    const bold = layoutChatMarkdownHeight('**aaaa bbbb cccc dddd eeee ffff**', 120, options)
    expect(bold).toBeGreaterThan(plain)
  })

  it('indents nested list items and adds the nested list margins', () => {
    const options = { measurer: deterministicMeasurer, fontFamily: 'Test Sans' }
    const flat = layoutChatMarkdownHeight('- one\n- two\n- three\n- four', 500, options)
    const nested = layoutChatMarkdownHeight('- one\n  - two\n  - three\n- four', 500, options)
    // Entering the nested list adds its my-1 top margin (4) in place of the
    // 2px sibling gap, and leaving it adds the bottom margin (4) on top of it.
    expect(nested - flat).toBe(6)
    const deepWrap = layoutChatMarkdownHeight('- x\n    - ' + 'word '.repeat(60), 320, options)
    const shallowWrap = layoutChatMarkdownHeight('- x\n- ' + 'word '.repeat(60), 320, options)
    expect(deepWrap).toBeGreaterThan(shallowWrap)
  })

  it('sizes table columns by their content instead of an equal split', () => {
    const options = { measurer: deterministicMeasurer, fontFamily: 'Test Sans' }
    const long = 'word '.repeat(40).trim()
    const single = layoutChatMarkdownHeight(`| Column |\n| --- |\n| ${long} |`, 400, options)
    const padded = layoutChatMarkdownHeight(`| Column | a | b |\n| --- | --- | --- |\n| ${long} | x | y |`, 400, options)
    // The two one-character columns only take their own content width, so the
    // long column keeps nearly the full width instead of a third of it.
    expect(padded).toBeLessThanOrEqual(single + 23)
    // Row geometry: header + body rows at line-height plus py-2 and borders, wrapper border, my-4 margins.
    expect(layoutChatMarkdownHeight('| a |\n| --- |\n| b |', 400, options)).toBe(Math.ceil(16 + (22.75 + 17) * 2 + 2 + 16))
  })

  it('never squeezes a table column below its longest word', () => {
    const options = { measurer: deterministicMeasurer, fontFamily: 'Test Sans' }
    const long = 'word '.repeat(30).trim()
    const header = '| Provider | Discovery | Continuation |\n| --- | --- | --- |\n'
    // A short first column keeps its own width while the long columns share
    // the rest, so "Provider" and a one-letter name produce the same rows.
    const named = layoutChatMarkdownHeight(`${header}| Provider | ${long} | ${long} |`, 400, options)
    const letter = layoutChatMarkdownHeight(`${header}| P | ${long} | ${long} |`, 400, options)
    expect(named).toBe(letter)
  })

  it('keeps overflowing table columns at their longest word instead of wrapping characters', () => {
    const options = { measurer: deterministicMeasurer, fontFamily: 'Test Sans' }
    const word = 'Unbreakable'
    const row = `| ${word} | ${word} | ${word} | ${word} | ${word} | ${word} |`
    const height = layoutChatMarkdownHeight(`${row}\n| --- | --- | --- | --- | --- | --- |\n${row}`, 200, options)
    // Two single-line rows: the table scrolls horizontally rather than breaking words.
    expect(height).toBe(Math.ceil(16 + (22.75 + 17) * 2 + 2 + 16))
  })

  it('measures link labels without their hidden URLs', () => {
    const options = { measurer: deterministicMeasurer, fontFamily: 'Test Sans' }
    const label = 'Guide to the thing'
    const linked = layoutChatMarkdownHeight(`[**${label}**](https://example.com/${'segment/'.repeat(20)})`, 160, options)
    const bare = layoutChatMarkdownHeight(`**${label}**`, 160, options)
    expect(linked).toBe(bare)
  })

  it('measures inline code inside table cells', () => {
    const options = { measurer: deterministicMeasurer, fontFamily: 'Test Sans', monoFontFamily: 'Test Mono' }
    const plain = layoutChatMarkdownHeight('| a |\n| --- |\n| aa bb cc dd ee ff gg hh |', 200, options)
    const coded = layoutChatMarkdownHeight('| a |\n| --- |\n| `aa` `bb` `cc` `dd` `ee` `ff` `gg` `hh` |', 200, options)
    expect(coded).toBeGreaterThan(plain)
  })

  it('treats children of one- and two-digit ordered items as the same depth', () => {
    const options = { measurer: deterministicMeasurer, fontFamily: 'Test Sans' }
    const ragged = layoutChatMarkdownHeight('1. one\n   - child\n10. ten\n    - child', 500, options)
    const even = layoutChatMarkdownHeight('1. one\n   - child\n10. ten\n   - child', 500, options)
    expect(ragged).toBe(even)
  })

  it('keeps literal HTML and link syntax inside inline code', () => {
    const options = { measurer: deterministicMeasurer, fontFamily: 'Test Sans', monoFontFamily: 'Test Mono' }
    const literal = layoutChatMarkdownHeight('- `<div class="a">` `<div class="b">` `<div class="c">` `<div class="d">`', 150, options)
    const stripped = layoutChatMarkdownHeight('- `` `` `` ``', 150, options)
    expect(literal).toBeGreaterThan(stripped)
  })

  it('keeps bold weight across an inline code span', () => {
    const boldAware: ChatTextMeasurer = {
      measure(text, font) {
        const weight = Number(font.match(/^(\d+) /)?.[1] ?? 400)
        return deterministicMeasurer.measure(text, font) * (weight >= 600 ? 1.3 : 1)
      },
    }
    const options = { measurer: boldAware, fontFamily: 'Test Sans', monoFontFamily: 'Test Mono' }
    const spanning = layoutChatMarkdownHeight('**aaaa bbbb `code` cccc dddd eeee ffff**', 150, options)
    const separate = layoutChatMarkdownHeight('**aaaa bbbb** `code` **cccc dddd eeee ffff**', 150, options)
    const plain = layoutChatMarkdownHeight('aaaa bbbb `code` cccc dddd eeee ffff', 150, options)
    expect(spanning).toBe(separate)
    expect(spanning).toBeGreaterThan(plain)
  })

  it('treats unmatched and intraword bold markers as literal text', () => {
    const boldAware: ChatTextMeasurer = {
      measure(text, font) {
        const weight = Number(font.match(/^(\d+) /)?.[1] ?? 400)
        return deterministicMeasurer.measure(text, font) * (weight >= 600 ? 1.3 : 1)
      },
    }
    const options = { measurer: boldAware, fontFamily: 'Test Sans' }
    const words = 'aaaa bbbb cccc dddd eeee ffff gggg hhhh'
    expect(layoutChatMarkdownHeight(`**${words}`, 170, options)).toBe(layoutChatMarkdownHeight(`xx${words}`, 170, options))
    expect(layoutChatMarkdownHeight(`**${words}**`, 170, options)).toBeGreaterThan(layoutChatMarkdownHeight(words, 170, options))
    // CommonMark keeps intraword `__` literal, so an unclosed one must not
    // make the rest of the block semibold.
    expect(layoutChatMarkdownHeight(`snake__case ${words}`, 170, options)).toBe(layoutChatMarkdownHeight(`snakecase ${words}`, 170, options))
  })

  it('bumps the plan version so cached pre-fix geometry is recomputed', () => {
    const layout = buildChatTurnLayoutPlan([assistantRun('hello')], 640, { measurer: deterministicMeasurer, fontFamily: 'Test Sans' })
    expect(layout.version).toBe(7)
  })
})
