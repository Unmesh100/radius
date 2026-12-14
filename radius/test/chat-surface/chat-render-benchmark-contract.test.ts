import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  CHAT_RENDER_BENCHMARK_PRESETS,
  applyChatRenderBenchmarkStreamingFrame,
  generateChatRenderBenchmarkTranscript,
} from '../../src/renderer/internal-pages/chat/chat-render-benchmark-data.ts'
import { readChatPageSource } from '../helpers/chat-page-source.ts'

const chatMainSource = readChatPageSource(
  'main.tsx', 'use-chat-history.ts', 'use-chat-transcript.tsx', 'use-chat-viewport.ts', 'use-chat-page-bridge.ts',
)
const chatTranscriptSource = readFileSync(
  new URL('../../../packages/chat-ui/src/shells/ChatScrollableTranscript.tsx', import.meta.url),
  'utf8',
)
const chatTurnVirtualizationSource = readFileSync(
  new URL('../../../packages/chat-ui/src/shells/chatTurnVirtualization.ts', import.meta.url),
  'utf8',
)
const chatContractSource = readFileSync(
  new URL('../../src/shared/internal-pages/contracts/chat.ts', import.meta.url),
  'utf8',
)
const chatVisibilityBridgeSource = readFileSync(
  new URL('../../src/renderer/features/tabs/runtime/renderer-chat-page-visibility-service.ts', import.meta.url),
  'utf8',
)
const benchmarkPageSource = readFileSync(
  new URL('../../src/renderer/internal-pages/chat/chat-render-benchmark.tsx', import.meta.url),
  'utf8',
)
const benchmarkDataSource = readFileSync(
  new URL('../../src/renderer/internal-pages/chat/chat-render-benchmark-data.ts', import.meta.url),
  'utf8',
)
test('chat internal page exposes a radius://chat render benchmark mode', () => {
  assert.match(chatMainSource, /isChatRenderBenchmarkMode/)
  assert.match(chatMainSource, /<ChatRenderBenchmarkPage \/>/)
  assert.match(benchmarkPageSource, /BENCHMARK_SEARCH_PARAM = 'benchmark'/)
  assert.match(benchmarkPageSource, /BENCHMARK_SEARCH_VALUE = 'render'/)
  assert.match(benchmarkPageSource, /chatRenderBenchmark'\) === '1'/)
})

test('chat render benchmark drives the real transcript surface with deterministic data', () => {
  assert.match(benchmarkPageSource, /ChatSurfaceCore/)
  assert.match(benchmarkPageSource, /ChatScrollableTranscript/)
  assert.match(benchmarkPageSource, /AgentItemRenderer/)
  assert.match(benchmarkDataSource, /CHAT_RENDER_BENCHMARK_PRESETS/)
  assert.match(benchmarkDataSource, /'background-stress'/)
  assert.match(benchmarkDataSource, /hiddenTailTurnCount/)
  assert.match(benchmarkDataSource, /suspendHiddenAgentContent/)
  assert.doesNotMatch(benchmarkDataSource + benchmarkPageSource + chatTranscriptSource, /deferHistoricalAgentContent|deferredAgentBatch/)
  assert.match(benchmarkDataSource, /generateChatRenderBenchmarkTranscript/)
  assert.match(benchmarkDataSource, /applyChatRenderBenchmarkStreamingFrame/)
  assert.match(benchmarkPageSource, /agentItemRenderCount/)
  assert.match(benchmarkPageSource, /recordAgentItemRender/)
  assert.match(benchmarkPageSource, /offscreenContainedTurnGroupCount/)
  assert.match(benchmarkPageSource, /mountedTurnGroupCount/)
  assert.match(benchmarkPageSource, /renderWindowHiddenTurnGroupCount/)
  assert.match(benchmarkPageSource, /mountedVirtualRowCount/)
  assert.match(benchmarkPageSource, /suspendedAgentContentCount/)
  assert.match(benchmarkPageSource, /containOffscreenTurnGroups={hidden}/)
  assert.match(benchmarkPageSource, /virtualizeTurnGroups={hidden \? undefined : \{\}}/)
})

test('chat render benchmark exposes an automation API', () => {
  assert.match(benchmarkPageSource, /window\.__radiusChatRenderBenchmark = api/)
  assert.match(benchmarkPageSource, /runBenchmark/)
  assert.match(benchmarkPageSource, /settleAnimationFrames/)
  assert.match(benchmarkPageSource, /setTimeout\(finish, 50\)/)
  assert.match(benchmarkPageSource, /visibilitychange/)
  assert.match(benchmarkPageSource, /document\.visibilityState/)
  assert.match(benchmarkPageSource, /BENCHMARK_BACKGROUND_SEARCH_PARAM = 'benchmarkBackground'/)
  assert.match(benchmarkPageSource, /readBenchmarkStartsHidden/)
})

test('streaming benchmark updates only the last assistant on a running page', () => {
  const config = {
    ...CHAT_RENDER_BENCHMARK_PRESETS['single-long'],
    turnsPerPage: 3, streamingPageCount: 1, assistantTargetChars: 180, loopStream: false, charsPerTick: 4,
  }
  const original = generateChatRenderBenchmarkTranscript(config, 0)
  const next = applyChatRenderBenchmarkStreamingFrame(original, config, 0, 1, true)
  assert.equal(next.userMessageEntries, original.userMessageEntries)
  assert.equal(next.agentRuns[0], original.agentRuns[0])
  assert.equal(next.agentRuns[1], original.agentRuns[1])
  const lastAssistant = next.agentRuns[2].items.findLast(item => item.kind === 'assistant')
  assert.equal(lastAssistant?.text.length, 4)
  assert.equal(lastAssistant?.isFinal, false)
  assert.deepEqual(original, generateChatRenderBenchmarkTranscript(config, 0))
  assert.equal(applyChatRenderBenchmarkStreamingFrame(original, config, 1, 1, true), original)
  assert.equal(applyChatRenderBenchmarkStreamingFrame(original, config, 0, 1, false), original)
})

test('production chat tabs receive host visibility state for background rendering', () => {
  assert.match(chatContractSource, /interface ChatPageVisibilityStatePayload/)
  assert.match(chatContractSource, /'chat:visibility-state': channel<ChatPageVisibilityStatePayload>/)
  assert.match(chatVisibilityBridgeSource, /class RendererChatPageVisibilityService/)
  assert.match(chatVisibilityBridgeSource, /isChatPageUrl/)
  assert.match(chatVisibilityBridgeSource, /pageVisible/)
  assert.match(chatVisibilityBridgeSource, /lifecycleVisibility/)
  assert.match(chatVisibilityBridgeSource, /whenReady/)
  assert.match(chatVisibilityBridgeSource, /subscribeToNewtabReady/)
  assert.match(chatVisibilityBridgeSource, /fanOutInternalPageMessage/)
  assert.match(chatVisibilityBridgeSource, /'chat:visibility-state'/)
  assert.match(chatMainSource, /hostVisibilityState/)
  assert.match(chatMainSource, /isInternalChatPageVisible/)
  assert.doesNotMatch(chatMainSource, /renderWindow={transcriptRenderWindow}/)
  assert.match(chatMainSource, /containOffscreenTurnGroups={false}/)
  assert.match(chatMainSource, /virtualizeTurnGroups={transcriptVirtualization}/)
  assert.match(chatMainSource, /onVisibleTurnIndexesChange: handleVirtualizedTurnIndexesChange/)
  assert.match(chatMainSource, /ensureRichSurfaceTurns/)
  assert.doesNotMatch(chatMainSource, /suspendAgentContent={suspendAgentContent}/)
  assert.match(chatMainSource, /transcriptFollowsBottom = isInternalChatPageVisible \|\| hasBeenForeground/)
  assert.match(chatMainSource, /scrollToBottomOnMount={transcriptFollowsBottom}/)
})

test('foreground history uses the lightweight message projection without a manual window', () => {
  assert.match(chatMainSource, /mergeHistoricalAndLiveAgentRuns\(masked, history, rootIndexes\)/)
  assert.doesNotMatch(chatMainSource, /const transcriptRenderWindow = !isInternalChatPageVisible/)
  assert.doesNotMatch(chatMainSource, /maxTurnGroups: Math\.max\(1, surfaceTurns\.hydratedTurnCount\)/)
  assert.doesNotMatch(chatTranscriptSource, /onClick={renderWindow\.onShowEarlier}/)
  assert.doesNotMatch(chatTranscriptSource, /`Show \$\{hiddenTurnGroupCount\} earlier turns`/)
})

test('foreground chat uses measured-height turn virtualization with arithmetic anchoring', () => {
  const rowSource = readFileSync(
    new URL('../../../packages/chat-ui/src/shells/ChatVirtualMeasuredRow.tsx', import.meta.url),
    'utf8',
  )
  assert.match(rowSource, /data-chat-virtual-row="true"/)
  assert.match(chatTranscriptSource, /<ChatVirtualMeasuredRow/)
  assert.match(chatTranscriptSource, /data-chat-virtual-top-spacer="true"/)
  assert.match(chatTranscriptSource, /data-chat-virtual-bottom-spacer="true"/)
  assert.match(chatTranscriptSource, /containOffscreenTurnGroups && !virtualizeTurnGroupsEnabled/)
  assert.match(chatTurnVirtualizationSource, /computeChatVirtualOffsets/)
  assert.match(chatTurnVirtualizationSource, /findChatVirtualVisibleRange/)
  assert.match(chatTurnVirtualizationSource, /findChatVirtualPrefetchRange/)
  assert.match(chatTurnVirtualizationSource, /dropStaleChatVirtualMeasurements/)
  assert.match(chatTurnVirtualizationSource, /resolveChatVirtualAnchorScrollTop/)
  assert.match(chatTranscriptSource, /CHAT_VIRTUAL_SCROLL_SETTLE_MS = 120/)
  assert.match(chatMainSource, /deferPublication: intent\.isScrolling/)
  assert.match(chatMainSource, /incrementalPublication: true/)
})
