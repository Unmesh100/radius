import type { AgentEventItem, AgentRunEntry, ToolItem } from '@inspector/chat-core'

import type { UserMessageEntry } from '@renderer/features/chat/components/chat-surface.helpers'

export interface ChatRenderBenchmarkTranscript {
  userMessageEntries: UserMessageEntry[]
  agentRuns: AgentRunEntry[]
}

export interface ChatRenderBenchmarkConfig {
  preset: ChatRenderBenchmarkPresetName
  seed: number
  pageCount: number
  visiblePageCount: number
  turnsPerPage: number
  assistantTargetChars: number
  toolsPerTurn: number
  streamingPageCount: number
  streamHz: number
  charsPerTick: number
  renderHiddenPages: boolean
  hiddenTailTurnCount: number
  suspendHiddenAgentContent: boolean
  includeToolWork: boolean
  includeErrors: boolean
  loopStream: boolean
}

export type ChatRenderBenchmarkPresetName =
  | 'single-long'
  | 'multi-visible'
  | 'background-stress'
  | 'markdown-heavy'

export const CHAT_RENDER_BENCHMARK_PRESETS = {
  'single-long': {
    preset: 'single-long',
    seed: 42,
    pageCount: 1,
    visiblePageCount: 1,
    turnsPerPage: 80,
    assistantTargetChars: 2_400,
    toolsPerTurn: 3,
    streamingPageCount: 1,
    streamHz: 20,
    charsPerTick: 96,
    renderHiddenPages: true,
    hiddenTailTurnCount: 8,
    suspendHiddenAgentContent: true,
    includeToolWork: true,
    includeErrors: true,
    loopStream: true,
  },
  'multi-visible': {
    preset: 'multi-visible',
    seed: 77,
    pageCount: 4,
    visiblePageCount: 2,
    turnsPerPage: 48,
    assistantTargetChars: 1_800,
    toolsPerTurn: 3,
    streamingPageCount: 3,
    streamHz: 18,
    charsPerTick: 88,
    renderHiddenPages: true,
    hiddenTailTurnCount: 8,
    suspendHiddenAgentContent: true,
    includeToolWork: true,
    includeErrors: false,
    loopStream: true,
  },
  'background-stress': {
    preset: 'background-stress',
    seed: 121,
    pageCount: 8,
    visiblePageCount: 1,
    turnsPerPage: 64,
    assistantTargetChars: 2_200,
    toolsPerTurn: 4,
    streamingPageCount: 6,
    streamHz: 24,
    charsPerTick: 110,
    renderHiddenPages: true,
    hiddenTailTurnCount: 8,
    suspendHiddenAgentContent: true,
    includeToolWork: true,
    includeErrors: true,
    loopStream: true,
  },
  'markdown-heavy': {
    preset: 'markdown-heavy',
    seed: 202,
    pageCount: 2,
    visiblePageCount: 1,
    turnsPerPage: 32,
    assistantTargetChars: 6_500,
    toolsPerTurn: 2,
    streamingPageCount: 2,
    streamHz: 16,
    charsPerTick: 160,
    renderHiddenPages: true,
    hiddenTailTurnCount: 8,
    suspendHiddenAgentContent: true,
    includeToolWork: true,
    includeErrors: false,
    loopStream: true,
  },
} satisfies Record<ChatRenderBenchmarkPresetName, ChatRenderBenchmarkConfig>

const PROVIDERS = ['pi', 'codex', 'claude-code']
const MODELS = ['gpt-5.5-codex', 'claude-sonnet-4.5', 'gpt-5.5-fast']
const TOOL_NAMES = ['Read', 'Grep', 'Bash', 'Edit', 'Write', 'WebSearch']
const STARTED_AT_MS = Date.UTC(2026, 5, 21, 12, 0, 0)

function hash(seed: number, pageIndex: number, turnIndex: number, salt: number): number {
  let value = seed + pageIndex * 1_103 + turnIndex * 9_973 + salt * 37_719
  value ^= value << 13
  value ^= value >>> 17
  value ^= value << 5
  return Math.abs(value)
}

function choose<T>(
  values: readonly T[],
  seed: number,
  pageIndex: number,
  turnIndex: number,
  salt: number,
): T {
  return values[hash(seed, pageIndex, turnIndex, salt) % values.length]
}

function makeUserEntry(
  config: ChatRenderBenchmarkConfig,
  pageIndex: number,
  turnIndex: number,
): UserMessageEntry {
  return {
    key: `p${pageIndex}-u${turnIndex}`,
    turnIndex,
    messageIndex: turnIndex * 2,
    text: `Page ${pageIndex + 1} turn ${turnIndex + 1}: inspect the recent work, summarize the risk, and propose the next concrete change.`,
    contentAsHTML: false,
    providerId: choose(PROVIDERS, config.seed, pageIndex, turnIndex, 1),
    modelId: choose(MODELS, config.seed, pageIndex, turnIndex, 2),
    sentAt: STARTED_AT_MS + pageIndex * 60_000 + turnIndex * 35_000,
    imageAttachments: [],
  }
}

function toolKindForName(toolName: string): NonNullable<ToolItem['tool']>['kind'] {
  switch (toolName) {
    case 'Read':
      return 'read'
    case 'Grep':
      return 'grep'
    case 'Edit':
      return 'edit'
    case 'Write':
      return 'write'
    case 'WebSearch':
      return 'search'
    case 'Bash':
      return 'terminal'
    default:
      return 'unknown'
  }
}

function makeTool(
  pageIndex: number,
  turnIndex: number,
  toolIndex: number,
): ToolItem {
  const toolName = TOOL_NAMES[(turnIndex + toolIndex) % TOOL_NAMES.length]
  const kind = toolKindForName(toolName)
  const callId = `p${pageIndex}-t${turnIndex}-tool${toolIndex}`
  const path = `src/features/chat/mock-${pageIndex}-${turnIndex}-${toolIndex}.tsx`
  const status: ToolItem['status'] = turnIndex % 19 === 0 && toolIndex === 0 ? 'cancelled' : 'completed'
  const tool = {
    kind,
    protocol: kind === 'terminal' ? 'bash' : kind === 'search' ? 'web' : 'native',
    isExploreLike: kind === 'grep' || kind === 'read' || kind === 'search',
    ...(kind === 'terminal' ? { command: `pnpm test --filter chat-render-${turnIndex}` } : {}),
  } satisfies NonNullable<ToolItem['tool']>
  const common = {
    kind: 'tool' as const,
    key: callId,
    runId: `p${pageIndex}-run${turnIndex}`,
    callId,
    label: kind === 'grep' || kind === 'search' ? 'Searching' : kind === 'terminal' ? 'Running' : `${toolName}ing`,
    toolName,
    status,
    tool,
  }

  if (kind === 'edit' || kind === 'write') {
    return {
      ...common,
      payload: {
        args: { path, content: `export const value${toolIndex} = ${turnIndex};\n` },
        result: {
          success: {
            files: [
              {
                path,
                additions: 8 + (turnIndex % 5),
                deletions: toolIndex % 2,
                diff: [
                  '@@',
                  '-const stale = true',
                  `+const generatedTurn = ${turnIndex}`,
                  '+export function renderedBenchmarkCase() {',
                  '+  return generatedTurn',
                  '+}',
                ].join('\n'),
                firstChangedLine: 12 + toolIndex,
              },
            ],
          },
        },
      },
    }
  }

  if (kind === 'terminal') {
    return {
      ...common,
      payload: {
        args: { command: tool.command },
        streamingOutput: [
          `running deterministic case ${turnIndex}`,
          'rendered 64 turns',
          `duration=${12 + toolIndex}ms`,
        ].join('\n'),
        result: { success: { exitCode: 0 } },
      },
    }
  }

  return {
    ...common,
    payload: {
      args: kind === 'grep'
        ? { pattern: 'ChatScrollableTranscript', path: 'packages/chat-ui/src' }
        : { path },
      result: {
        success: {
          content: [
            `mock result for ${toolName}`,
            `page=${pageIndex}`,
            `turn=${turnIndex}`,
            `tool=${toolIndex}`,
          ].join('\n'),
        },
      },
    },
  }
}

function makeInterleavedWork(
  config: ChatRenderBenchmarkConfig,
  pageIndex: number,
  turnIndex: number,
): AgentEventItem {
  const runId = `p${pageIndex}-run${turnIndex}`
  const items: NonNullable<Extract<AgentEventItem, { kind: 'interleaved-explore' }>['items']> = []
  for (let toolIndex = 0; toolIndex < config.toolsPerTurn; toolIndex += 1) {
    items.push({
      kind: 'thinking-segment',
      key: `p${pageIndex}-t${turnIndex}-think-${toolIndex}`,
      text: `Checking branch ${toolIndex + 1} of the render tree before choosing a smaller update surface.`,
    })
    items.push(makeTool(pageIndex, turnIndex, toolIndex))
  }
  return {
    kind: 'interleaved-explore',
    key: `p${pageIndex}-t${turnIndex}-interleaved`,
    runId,
    items,
    isActive: false,
    startedAtMs: STARTED_AT_MS + turnIndex * 35_000,
    completedAtMs: STARTED_AT_MS + turnIndex * 35_000 + 2_200,
  }
}

function markdownBlock(pageIndex: number, turnIndex: number, blockIndex: number): string {
  const componentName = `RenderCase${pageIndex}_${turnIndex}_${blockIndex}`
  return [
    `### Render pass ${blockIndex + 1}`,
    '',
    `The transcript keeps page ${pageIndex + 1}, turn ${turnIndex + 1} stable while the active assistant segment changes. This paragraph intentionally includes **bold text**, inline code like \`segmentKey\`, and a [mock source](https://example.invalid/source-${blockIndex}).`,
    '',
    '| Area | Expected behavior | Cost pressure |',
    '| --- | --- | --- |',
    `| Markdown | Streaming prefix ${blockIndex} remains parseable | high |`,
    '| Tools | Collapsed work stays cheap | medium |',
    '| Hidden pages | No foreground commits | high |',
    '',
    '```tsx',
    `export function ${componentName}({ value }: { value: number }) {`,
    `  const label = value > ${blockIndex} ? 'active' : 'settled'`,
    '  return <span data-render-case={label}>{label}</span>',
    '}',
    '```',
    '',
    '- preserve old turn identity where possible',
    '- avoid repaint work for background chat pages',
    '- keep the final streamed answer readable',
    '',
  ].join('\n')
}

function makeAssistantMarkdown(
  config: ChatRenderBenchmarkConfig,
  pageIndex: number,
  turnIndex: number,
): string {
  const blocks: string[] = []
  let blockIndex = 0
  while (blocks.join('\n').length < config.assistantTargetChars) {
    blocks.push(markdownBlock(pageIndex, turnIndex, blockIndex))
    blockIndex += 1
  }
  return blocks.join('\n')
}

function makeRun(
  config: ChatRenderBenchmarkConfig,
  pageIndex: number,
  turnIndex: number,
): AgentRunEntry {
  const runId = `p${pageIndex}-run${turnIndex}`
  const items: AgentEventItem[] = []

  if (config.includeToolWork && config.toolsPerTurn > 0 && turnIndex % 2 === 0) {
    items.push(makeInterleavedWork(config, pageIndex, turnIndex))
  } else if (config.includeToolWork && config.toolsPerTurn > 0) {
    items.push({
      kind: 'thinking',
      key: `p${pageIndex}-t${turnIndex}-thinking`,
      runId,
      text: `Reasoning about update fan-out for turn ${turnIndex + 1}.`,
      isComplete: true,
      startedAtMs: STARTED_AT_MS + turnIndex * 35_000,
      completedAtMs: STARTED_AT_MS + turnIndex * 35_000 + 1_800,
      children: Array.from({ length: Math.min(config.toolsPerTurn, 2) }, (_, toolIndex) =>
        makeTool(pageIndex, turnIndex, toolIndex),
      ),
    })
  }

  if (config.includeErrors && turnIndex > 0 && turnIndex % 29 === 0) {
    items.push({
      kind: 'error',
      key: `p${pageIndex}-t${turnIndex}-error`,
      runId,
      message: 'Synthetic recoverable render-path warning',
      source: 'chat-render-benchmark',
      details: {
        turnIndex,
        pageIndex,
        reason: 'Injected to keep error disclosure code in the benchmark path.',
      },
    })
  }

  items.push({
    kind: 'assistant',
    key: `p${pageIndex}-t${turnIndex}-assistant`,
    runId,
    segmentId: `p${pageIndex}-t${turnIndex}-assistant-segment`,
    text: makeAssistantMarkdown(config, pageIndex, turnIndex),
    isFinal: true,
  })

  return {
    key: `p${pageIndex}-run-entry-${turnIndex}`,
    turnIndex,
    runId,
    turnId: `p${pageIndex}-turn-${turnIndex}`,
    items,
  }
}

export function generateChatRenderBenchmarkTranscript(
  config: ChatRenderBenchmarkConfig,
  pageIndex: number,
): ChatRenderBenchmarkTranscript {
  const userMessageEntries: UserMessageEntry[] = []
  const agentRuns: AgentRunEntry[] = []

  for (let turnIndex = 0; turnIndex < config.turnsPerPage; turnIndex += 1) {
    userMessageEntries.push(makeUserEntry(config, pageIndex, turnIndex))
    agentRuns.push(makeRun(config, pageIndex, turnIndex))
  }

  return { userMessageEntries, agentRuns }
}

export function applyChatRenderBenchmarkStreamingFrame(
  transcript: ChatRenderBenchmarkTranscript,
  config: ChatRenderBenchmarkConfig,
  pageIndex: number,
  frame: number,
  running: boolean,
): ChatRenderBenchmarkTranscript {
  if (!running || pageIndex >= config.streamingPageCount || transcript.agentRuns.length === 0) {
    return transcript
  }

  const lastRunIndex = transcript.agentRuns.length - 1
  const lastRun = transcript.agentRuns[lastRunIndex]
  let assistantIndex = -1
  for (let idx = lastRun.items.length - 1; idx >= 0; idx -= 1) {
    if (lastRun.items[idx]?.kind === 'assistant') {
      assistantIndex = idx
      break
    }
  }
  if (assistantIndex < 0) return transcript

  const assistant = lastRun.items[assistantIndex]
  if (assistant.kind !== 'assistant') return transcript

  const fullText = assistant.text
  const rawLength = frame * config.charsPerTick
  const cycleLength = Math.max(1, fullText.length + config.charsPerTick * 10)
  const loopedLength = config.loopStream ? rawLength % cycleLength : Math.min(rawLength, fullText.length)
  const visibleLength = Math.min(fullText.length, loopedLength)
  const isFinal = !config.loopStream && visibleLength >= fullText.length
  const nextAssistant = {
    ...assistant,
    text: fullText.slice(0, visibleLength),
    isFinal,
  }
  const nextItems = lastRun.items.slice()
  nextItems[assistantIndex] = nextAssistant
  const nextRuns = transcript.agentRuns.slice()
  nextRuns[lastRunIndex] = {
    ...lastRun,
    items: nextItems,
  }

  return {
    userMessageEntries: transcript.userMessageEntries,
    agentRuns: nextRuns,
  }
}
