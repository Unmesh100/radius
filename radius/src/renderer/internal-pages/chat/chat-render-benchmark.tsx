import * as React from 'react'
import { Activity, Pause, Play, RotateCcw } from 'lucide-react'

import { ChatScrollableTranscript } from '@inspector/chat-ui'
import type { AgentEventItem } from '@inspector/chat-core'

import { AgentItemRenderer } from '@renderer/features/chat/components/agent-item-renderer'
import { ChatSurfaceCore } from '@renderer/features/chat/components/chat-surface'
import { CitationSourceProvider } from '@renderer/features/chat/components/citation-source-context'
import {
  buildChatSurfaceAccentStyle,
  buildModelChangeEvents,
  type UserMessageEntry,
} from '@renderer/features/chat/components/chat-surface.helpers'

import {
  applyChatRenderBenchmarkStreamingFrame,
  CHAT_RENDER_BENCHMARK_PRESETS,
  generateChatRenderBenchmarkTranscript,
  type ChatRenderBenchmarkConfig,
  type ChatRenderBenchmarkPresetName,
  type ChatRenderBenchmarkTranscript,
} from './chat-render-benchmark-data'

type BenchmarkProfilerSample = {
  id: string
  phase: 'mount' | 'update' | 'nested-update'
  actualDuration: number
  baseDuration: number
  startTime: number
  commitTime: number
}

type BenchmarkLongTaskSample = {
  name: string
  startTime: number
  duration: number
}

type BenchmarkMetricsSummary = {
  sampleCount: number
  commitCount: number
  measuredCommitCount: number
  agentItemRenderCount: number
  offscreenContainedTurnGroupCount: number
  mountedTurnGroupCount: number
  renderWindowHiddenTurnGroupCount: number
  mountedVirtualRowCount: number
  suspendedAgentContentCount: number
  actualDurationTotal: number
  actualDurationP50: number
  actualDurationP95: number
  actualDurationMax: number
  longTaskCount: number
  longTaskTotal: number
  frameDeltaP95: number
  frameDeltaMax: number
  rendersById: Record<string, number>
  agentItemRendersByKind: Record<string, number>
}

type BenchmarkMetricsSnapshot = {
  generatedAt: number
  samples: BenchmarkProfilerSample[]
  commitCounts: Record<string, number>
  agentItemRenderCounts: Record<string, number>
  longTasks: BenchmarkLongTaskSample[]
  frameDeltas: number[]
  events: Array<{ name: string; at: number; detail?: Record<string, unknown> }>
  summary: BenchmarkMetricsSummary
}

type BenchmarkSnapshot = {
  config: ChatRenderBenchmarkConfig
  frame: number
  running: boolean
  metrics: BenchmarkMetricsSnapshot
}

type BenchmarkRunOptions = {
  preset?: ChatRenderBenchmarkPresetName
  config?: Partial<ChatRenderBenchmarkConfig>
  durationMs?: number
  warmupMs?: number
}

type ChatRenderBenchmarkApi = {
  setPreset: (preset: ChatRenderBenchmarkPresetName) => BenchmarkSnapshot
  setConfig: (patch: Partial<ChatRenderBenchmarkConfig>) => BenchmarkSnapshot
  start: () => BenchmarkSnapshot
  stop: () => BenchmarkSnapshot
  settle: (frameCount?: number) => Promise<BenchmarkSnapshot>
  reset: () => BenchmarkSnapshot
  resetMetrics: () => BenchmarkSnapshot
  snapshot: () => BenchmarkSnapshot
  metrics: () => BenchmarkMetricsSnapshot
  runBenchmark: (options?: BenchmarkRunOptions) => Promise<BenchmarkSnapshot>
}

declare global {
  interface Window {
    __radiusChatRenderBenchmark?: ChatRenderBenchmarkApi
  }
}

const MAX_METRIC_SAMPLES = 20_000
const BENCHMARK_SEARCH_PARAM = 'benchmark'
const BENCHMARK_SEARCH_VALUE = 'render'
const BENCHMARK_BACKGROUND_SEARCH_PARAM = 'benchmarkBackground'

const PRESET_NAMES = Object.keys(CHAT_RENDER_BENCHMARK_PRESETS) as ChatRenderBenchmarkPresetName[]

const metrics = {
  samples: [] as BenchmarkProfilerSample[],
  commitCounts: {} as Record<string, number>,
  agentItemRenderCounts: {} as Record<string, number>,
  longTasks: [] as BenchmarkLongTaskSample[],
  frameDeltas: [] as number[],
  events: [] as Array<{ name: string; at: number; detail?: Record<string, unknown> }>,
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

function trim<T>(values: T[]): void {
  if (values.length > MAX_METRIC_SAMPLES) {
    values.splice(0, values.length - MAX_METRIC_SAMPLES)
  }
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = values.slice().sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))
  return sorted[index]
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}

function resetMetrics(): void {
  metrics.samples.length = 0
  metrics.commitCounts = {}
  metrics.agentItemRenderCounts = {}
  metrics.longTasks.length = 0
  metrics.frameDeltas.length = 0
  metrics.events.length = 0
}

function recordEvent(name: string, detail?: Record<string, unknown>): void {
  metrics.events.push({
    name,
    at: nowMs(),
    ...(detail ? { detail } : {}),
  })
  trim(metrics.events)
}

function recordFrameDelta(deltaMs: number): void {
  if (!Number.isFinite(deltaMs) || deltaMs <= 0) return
  metrics.frameDeltas.push(deltaMs)
  trim(metrics.frameDeltas)
}

function recordProfilerSample(sample: BenchmarkProfilerSample): void {
  metrics.samples.push(sample)
  trim(metrics.samples)
}

function recordMeasuredCommit(id: string): void {
  metrics.commitCounts[id] = (metrics.commitCounts[id] ?? 0) + 1
}

function recordAgentItemRender(kind: string): void {
  metrics.agentItemRenderCounts[kind] = (metrics.agentItemRenderCounts[kind] ?? 0) + 1
}

function recordLongTask(sample: BenchmarkLongTaskSample): void {
  metrics.longTasks.push(sample)
  trim(metrics.longTasks)
}

function countOffscreenContainedTurnGroups(): number {
  if (typeof document === 'undefined') return 0
  return document.querySelectorAll('[data-chat-turn-offscreen-contained="true"]').length
}

function countMountedTurnGroups(): number {
  if (typeof document === 'undefined') return 0
  return document.querySelectorAll('[data-chat-turn-group="true"]').length
}

function countRenderWindowHiddenTurnGroups(): number {
  if (typeof document === 'undefined') return 0
  let count = 0
  document.querySelectorAll<HTMLElement>('[data-chat-transcript-render-window="true"]').forEach((element) => {
    const value = Number(element.dataset.chatTranscriptHiddenTurnGroupCount)
    if (Number.isFinite(value) && value > 0) count += value
  })
  return count
}

function countMountedVirtualRows(): number {
  if (typeof document === 'undefined') return 0
  return document.querySelectorAll('[data-chat-virtual-row="true"]').length
}

function countSuspendedAgentContentPlaceholders(): number {
  if (typeof document === 'undefined') return 0
  return document.querySelectorAll('[data-chat-suspended-agent-content="true"]').length
}

function summarizeMetrics(): BenchmarkMetricsSummary {
  const durations = metrics.samples.map((sample) => sample.actualDuration)
  const longTaskDurations = metrics.longTasks.map((sample) => sample.duration)
  const measuredCommitCount = Object.values(metrics.commitCounts).reduce((total, value) => total + value, 0)
  const agentItemRenderCount = Object.values(metrics.agentItemRenderCounts)
    .reduce((total, value) => total + value, 0)
  const rendersById: Record<string, number> = {}
  for (const sample of metrics.samples) {
    rendersById[sample.id] = (rendersById[sample.id] ?? 0) + 1
  }

  return {
    sampleCount: metrics.samples.length,
    commitCount: measuredCommitCount,
    measuredCommitCount,
    agentItemRenderCount,
    offscreenContainedTurnGroupCount: countOffscreenContainedTurnGroups(),
    mountedTurnGroupCount: countMountedTurnGroups(),
    renderWindowHiddenTurnGroupCount: countRenderWindowHiddenTurnGroups(),
    mountedVirtualRowCount: countMountedVirtualRows(),
    suspendedAgentContentCount: countSuspendedAgentContentPlaceholders(),
    actualDurationTotal: round(durations.reduce((total, value) => total + value, 0)),
    actualDurationP50: round(percentile(durations, 0.5)),
    actualDurationP95: round(percentile(durations, 0.95)),
    actualDurationMax: round(durations.reduce((max, value) => Math.max(max, value), 0)),
    longTaskCount: metrics.longTasks.length,
    longTaskTotal: round(longTaskDurations.reduce((total, value) => total + value, 0)),
    frameDeltaP95: round(percentile(metrics.frameDeltas, 0.95)),
    frameDeltaMax: round(metrics.frameDeltas.reduce((max, value) => Math.max(max, value), 0)),
    rendersById: Object.keys(rendersById).length > 0 ? rendersById : { ...metrics.commitCounts },
    agentItemRendersByKind: { ...metrics.agentItemRenderCounts },
  }
}

function getMetricsSnapshot(): BenchmarkMetricsSnapshot {
  return {
    generatedAt: nowMs(),
    samples: metrics.samples.slice(),
    commitCounts: { ...metrics.commitCounts },
    agentItemRenderCounts: { ...metrics.agentItemRenderCounts },
    longTasks: metrics.longTasks.slice(),
    frameDeltas: metrics.frameDeltas.slice(),
    events: metrics.events.slice(),
    summary: summarizeMetrics(),
  }
}

export function isChatRenderBenchmarkMode(rawUrl = window.location.href): boolean {
  try {
    const url = new URL(rawUrl)
    return (
      url.searchParams.get(BENCHMARK_SEARCH_PARAM) === BENCHMARK_SEARCH_VALUE ||
      url.searchParams.get('chatRenderBenchmark') === '1'
    )
  } catch {
    return false
  }
}

function installLongTaskObserver(): () => void {
  if (typeof PerformanceObserver === 'undefined') return () => {}
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        recordLongTask({
          name: entry.name,
          startTime: entry.startTime,
          duration: entry.duration,
        })
      }
    })
    observer.observe({ entryTypes: ['longtask'] })
    return () => observer.disconnect()
  } catch {
    return () => {}
  }
}

function useLatestRef<T>(value: T): React.RefObject<T> {
  const ref = React.useRef(value)
  ref.current = value
  return ref
}

function readInitialPreset(): ChatRenderBenchmarkPresetName {
  try {
    const value = new URL(window.location.href).searchParams.get('preset')
    if (value && PRESET_NAMES.includes(value as ChatRenderBenchmarkPresetName)) {
      return value as ChatRenderBenchmarkPresetName
    }
  } catch {
    // Fall through.
  }
  return 'background-stress'
}

function readInitialRunning(): boolean {
  try {
    const value = new URL(window.location.href).searchParams.get('autostart')
    return value !== '0' && value !== 'false'
  } catch {
    return true
  }
}

function readBenchmarkStartsHidden(): boolean {
  try {
    const value = new URL(window.location.href).searchParams.get(BENCHMARK_BACKGROUND_SEARCH_PARAM)
    return value === '1' || value === 'true'
  } catch {
    return false
  }
}

async function settleAnimationFrames(frameCount = 2): Promise<void> {
  const count = Math.max(1, Math.min(10, Math.floor(frameCount)))
  for (let index = 0; index < count; index += 1) {
    await new Promise<void>((resolve) => {
      let done = false
      let rafId: number | null = null
      let timerId: number | null = null
      const finish = () => {
        if (done) return
        done = true
        if (rafId !== null) window.cancelAnimationFrame(rafId)
        if (timerId !== null) window.clearTimeout(timerId)
        resolve()
      }
      rafId = window.requestAnimationFrame(finish)
      timerId = window.setTimeout(finish, 50)
    })
  }
}

function clampConfig(config: ChatRenderBenchmarkConfig): ChatRenderBenchmarkConfig {
  return {
    ...config,
    pageCount: Math.max(1, Math.min(16, Math.floor(config.pageCount))),
    visiblePageCount: Math.max(1, Math.min(config.pageCount, Math.floor(config.visiblePageCount))),
    turnsPerPage: Math.max(1, Math.min(180, Math.floor(config.turnsPerPage))),
    assistantTargetChars: Math.max(120, Math.min(12_000, Math.floor(config.assistantTargetChars))),
    toolsPerTurn: Math.max(0, Math.min(8, Math.floor(config.toolsPerTurn))),
    streamingPageCount: Math.max(0, Math.min(config.pageCount, Math.floor(config.streamingPageCount))),
    streamHz: Math.max(1, Math.min(60, Math.floor(config.streamHz))),
    charsPerTick: Math.max(1, Math.min(1_000, Math.floor(config.charsPerTick))),
    hiddenTailTurnCount: Math.max(0, Math.min(64, Math.floor(config.hiddenTailTurnCount))),
  }
}

function mergeConfig(
  current: ChatRenderBenchmarkConfig,
  patch: Partial<ChatRenderBenchmarkConfig>,
): ChatRenderBenchmarkConfig {
  const preset = patch.preset ?? current.preset
  const presetConfig = CHAT_RENDER_BENCHMARK_PRESETS[preset]
  return clampConfig({
    ...presetConfig,
    ...current,
    ...patch,
    preset,
  })
}

function renderBenchmarkUserMessage(
  entry: UserMessageEntry,
  args: { visualStyle: 'default' | 'inline-start'; copyText?: string; getCopyText?: () => string | undefined },
): React.ReactNode {
  return (
    <div
      data-chat-user-message-bubble="true"
      className="ml-auto max-w-[min(42rem,92%)] rounded-2xl border border-[var(--chat-message-border)] bg-[var(--chat-user-bubble-bg)] px-4 py-2.5 text-sm leading-6 text-[var(--chat-user-bubble-text)] shadow-sm"
      data-benchmark-visual-style={args.visualStyle}
      data-benchmark-copy-text={args.copyText || args.getCopyText ? 'true' : undefined}
    >
      {entry.text}
    </div>
  )
}

const renderAgentItem = (item: AgentEventItem, isLast: boolean): React.ReactNode => {
  recordAgentItemRender(item.kind)
  return <AgentItemRenderer item={item} isStreaming={isLast} />
}

function BenchmarkProfiler({
  id,
  children,
}: {
  id: string
  children: React.ReactNode
}) {
  React.useEffect(() => {
    recordMeasuredCommit(id)
  })
  const onRender = React.useCallback<React.ProfilerOnRenderCallback>(
    (profilerId, phase, actualDuration, baseDuration, startTime, commitTime) => {
      recordProfilerSample({
        id: profilerId,
        phase,
        actualDuration,
        baseDuration,
        startTime,
        commitTime,
      })
    },
    [],
  )
  return (
    <React.Profiler id={id} onRender={onRender}>
      {children}
    </React.Profiler>
  )
}

function useFrameMonitor(running: boolean): void {
  React.useEffect(() => {
    if (!running) return undefined
    let disposed = false
    let last = nowMs()
    let rafId = 0
    const tick = () => {
      if (disposed) return
      const next = nowMs()
      recordFrameDelta(next - last)
      last = next
      rafId = window.requestAnimationFrame(tick)
    }
    rafId = window.requestAnimationFrame(tick)
    return () => {
      disposed = true
      window.cancelAnimationFrame(rafId)
    }
  }, [running])
}

function readDocumentVisible(): boolean {
  if (typeof document === 'undefined') return true
  return document.visibilityState !== 'hidden'
}

function useDocumentVisible(): boolean {
  const startsHidden = React.useMemo(readBenchmarkStartsHidden, [])
  const [isVisible, setIsVisible] = React.useState(() => startsHidden ? false : readDocumentVisible())

  React.useEffect(() => {
    const handleVisibilityChange = () => {
      setIsVisible(readDocumentVisible())
    }
    if (!startsHidden) handleVisibilityChange()
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange)
  }, [startsHidden])

  return isVisible
}

function buildTranscripts(config: ChatRenderBenchmarkConfig): ChatRenderBenchmarkTranscript[] {
  return Array.from({ length: config.pageCount }, (_, pageIndex) =>
    generateChatRenderBenchmarkTranscript(config, pageIndex),
  )
}

function BenchmarkTranscriptPane({
  config,
  pageIndex,
  transcript,
  isStreaming,
  hidden,
  renderHiddenPages,
}: {
  config: ChatRenderBenchmarkConfig
  pageIndex: number
  transcript: ChatRenderBenchmarkTranscript
  isStreaming: boolean
  hidden: boolean
  renderHiddenPages: boolean
}) {
  const modelChangeEvents = React.useMemo(
    () => buildModelChangeEvents(transcript.userMessageEntries),
    [transcript.userMessageEntries],
  )

  if (hidden && !renderHiddenPages) {
    return (
      <section
        className="benchmark-hidden-placeholder"
        data-benchmark-page={pageIndex}
        data-benchmark-hidden="unmounted"
      >
        Page {pageIndex + 1} suspended
      </section>
    )
  }
  const renderWindow = hidden && config.hiddenTailTurnCount > 0
    ? {
        maxTurnGroups: config.hiddenTailTurnCount,
        label: `${Math.max(0, transcript.userMessageEntries.length - config.hiddenTailTurnCount)} older benchmark turns not mounted in this background pane.`,
      }
    : undefined
  const transcriptIsStreaming = hidden ? false : isStreaming
  const suspendAgentContent = hidden && config.suspendHiddenAgentContent
    ? { placeholderMinHeight: '10rem' }
    : undefined

  return (
    <section
      className={hidden ? 'benchmark-pane benchmark-pane--background' : 'benchmark-pane'}
      data-benchmark-page={pageIndex}
      data-benchmark-hidden={hidden ? 'rendered' : undefined}
    >
      <BenchmarkProfiler id={`ChatPage.${pageIndex}`}>
        <CitationSourceProvider sources={[]}>
          <ChatScrollableTranscript<UserMessageEntry>
            userMessageEntries={transcript.userMessageEntries}
            agentRunEntries={transcript.agentRuns}
            modelChangeEvents={modelChangeEvents}
            renderUserMessage={renderBenchmarkUserMessage}
            renderAgentItem={renderAgentItem}
            isStreaming={transcriptIsStreaming}
            isAwaitingAgentEvent={
              transcriptIsStreaming &&
              (
                transcript.agentRuns.length === 0 ||
                transcript.agentRuns[transcript.agentRuns.length - 1].items.length === 0
              )
            }
            visualStyle="inline-start"
            suppressAgentRunCopyButton
            suppressEmptyState
            scrollToBottomOnMount={!hidden}
            renderWindow={renderWindow}
            containOffscreenTurnGroups={hidden}
            virtualizeTurnGroups={hidden ? undefined : {}}
            suspendAgentContent={suspendAgentContent}
          />
        </CitationSourceProvider>
      </BenchmarkProfiler>
    </section>
  )
}

function MetricValue({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="benchmark-metric">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  )
}

function BenchmarkControlButton({
  children,
  onClick,
}: {
  children: React.ReactNode
  onClick: () => void
}) {
  return (
    <button type="button" className="benchmark-icon-button" onClick={onClick}>
      {children}
    </button>
  )
}

export function ChatRenderBenchmarkPage() {
  const initialPreset = readInitialPreset()
  const [config, setConfigState] = React.useState<ChatRenderBenchmarkConfig>(() =>
    CHAT_RENDER_BENCHMARK_PRESETS[initialPreset],
  )
  const [running, setRunning] = React.useState(readInitialRunning)
  const [frame, setFrame] = React.useState(1)
  const [metricsSnapshot, setMetricsSnapshot] = React.useState<BenchmarkMetricsSnapshot>(() => getMetricsSnapshot())
  const inputShellRef = React.useRef<HTMLDivElement | null>(null)
  const configRef = useLatestRef(config)
  const runningRef = useLatestRef(running)
  const frameRef = useLatestRef(frame)
  const isDocumentVisible = useDocumentVisible()

  useFrameMonitor(running)

  React.useEffect(() => installLongTaskObserver(), [])

  React.useEffect(() => {
    if (!running) return undefined
    const intervalMs = Math.max(16, Math.round(1000 / config.streamHz))
    const timer = window.setInterval(() => {
      setFrame((current) => current + 1)
    }, intervalMs)
    return () => window.clearInterval(timer)
  }, [config.streamHz, running])

  React.useEffect(() => {
    const timer = window.setInterval(() => {
      setMetricsSnapshot(getMetricsSnapshot())
    }, 500)
    return () => window.clearInterval(timer)
  }, [])

  const baseTranscripts = React.useMemo(() => {
    recordEvent('benchmark.transcripts.generate.start', {
      preset: config.preset,
      pageCount: config.pageCount,
      turnsPerPage: config.turnsPerPage,
    })
    const generated = buildTranscripts(config)
    recordEvent('benchmark.transcripts.generate.end', {
      pageCount: generated.length,
    })
    return generated
  }, [config])

  const displayedTranscripts = React.useMemo(
    () => baseTranscripts.map((transcript, pageIndex) =>
      applyChatRenderBenchmarkStreamingFrame(transcript, config, pageIndex, frame, running),
    ),
    [baseTranscripts, config, frame, running],
  )

  const snapshot = React.useCallback((): BenchmarkSnapshot => ({
    config: configRef.current,
    frame: frameRef.current,
    running: runningRef.current,
    metrics: getMetricsSnapshot(),
  }), [configRef, frameRef, runningRef])

  const updateConfig = React.useCallback((patch: Partial<ChatRenderBenchmarkConfig>) => {
    setConfigState((current) => mergeConfig(current, patch))
    setFrame(1)
    return snapshot()
  }, [snapshot])

  const setPreset = React.useCallback((preset: ChatRenderBenchmarkPresetName) => {
    setConfigState(CHAT_RENDER_BENCHMARK_PRESETS[preset])
    setFrame(1)
    return snapshot()
  }, [snapshot])

  const reset = React.useCallback(() => {
    resetMetrics()
    setFrame(1)
    setRunning(true)
    recordEvent('benchmark.reset')
    return snapshot()
  }, [snapshot])

  React.useEffect(() => {
    const api: ChatRenderBenchmarkApi = {
      setPreset,
      setConfig: updateConfig,
      start: () => {
        setRunning(true)
        recordEvent('benchmark.start')
        return snapshot()
      },
      stop: () => {
        setRunning(false)
        recordEvent('benchmark.stop')
        return snapshot()
      },
      settle: async (frameCount) => {
        await settleAnimationFrames(frameCount)
        recordEvent('benchmark.settle', { frameCount: frameCount ?? 2 })
        return snapshot()
      },
      reset,
      resetMetrics: () => {
        resetMetrics()
        recordEvent('benchmark.metrics.reset')
        return snapshot()
      },
      snapshot,
      metrics: getMetricsSnapshot,
      runBenchmark: async (options) => {
        const preset = options?.preset ?? configRef.current.preset
        const nextConfig = mergeConfig(CHAT_RENDER_BENCHMARK_PRESETS[preset], options?.config ?? {})
        setConfigState(nextConfig)
        setFrame(1)
        resetMetrics()
        recordEvent('benchmark.run.start', {
          preset,
          durationMs: options?.durationMs ?? 5_000,
        })
        setRunning(true)
        if (options?.warmupMs) await sleep(options.warmupMs)
        await sleep(options?.durationMs ?? 5_000)
        setRunning(false)
        await sleep(120)
        recordEvent('benchmark.run.end')
        return snapshot()
      },
    }
    window.__radiusChatRenderBenchmark = api
    return () => {
      if (window.__radiusChatRenderBenchmark === api) {
        delete window.__radiusChatRenderBenchmark
      }
    }
  }, [configRef, reset, setPreset, snapshot, updateConfig])

  const style = React.useMemo(
    () => buildChatSurfaceAccentStyle('#4365f5'),
    [],
  )
  const summary = metricsSnapshot.summary
  const visibleCount = isDocumentVisible
    ? Math.min(config.visiblePageCount, displayedTranscripts.length)
    : 0

  const messagesContent = (
    <BenchmarkProfiler id={`ChatRenderBenchmark.Grid.${isDocumentVisible ? 'visible' : 'hidden'}`}>
      <div className="benchmark-grid" data-benchmark-running={running ? 'true' : 'false'}>
        {displayedTranscripts.map((transcript, pageIndex) => (
          <BenchmarkTranscriptPane
            config={config}
            key={pageIndex}
            pageIndex={pageIndex}
            transcript={transcript}
            isStreaming={running && pageIndex < config.streamingPageCount}
            hidden={pageIndex >= visibleCount}
            renderHiddenPages={config.renderHiddenPages}
          />
        ))}
      </div>
    </BenchmarkProfiler>
  )

  const inputContent = (
    <div className="benchmark-toolbar" data-benchmark-toolbar="">
      <div className="benchmark-toolbar-main">
        <Activity className="size-4" strokeWidth={1.8} />
        <select
          aria-label="Benchmark preset"
          value={config.preset}
          onChange={(event) => setPreset(event.currentTarget.value as ChatRenderBenchmarkPresetName)}
        >
          {PRESET_NAMES.map((preset) => (
            <option key={preset} value={preset}>{preset}</option>
          ))}
        </select>
        <label>
          Pages
          <input
            type="number"
            min={1}
            max={16}
            value={config.pageCount}
            onChange={(event) => updateConfig({ pageCount: Number(event.currentTarget.value) })}
          />
        </label>
        <label>
          Turns
          <input
            type="number"
            min={1}
            max={180}
            value={config.turnsPerPage}
            onChange={(event) => updateConfig({ turnsPerPage: Number(event.currentTarget.value) })}
          />
        </label>
        <label>
          Stream Hz
          <input
            type="number"
            min={1}
            max={60}
            value={config.streamHz}
            onChange={(event) => updateConfig({ streamHz: Number(event.currentTarget.value) })}
          />
        </label>
        <label>
          Hidden tail
          <input
            type="number"
            min={0}
            max={64}
            value={config.hiddenTailTurnCount}
            onChange={(event) => updateConfig({ hiddenTailTurnCount: Number(event.currentTarget.value) })}
          />
        </label>
        <label className="benchmark-checkbox">
          <input
            type="checkbox"
            checked={config.renderHiddenPages}
            onChange={(event) => updateConfig({ renderHiddenPages: event.currentTarget.checked })}
          />
          Render hidden
        </label>
        <label className="benchmark-checkbox">
          <input
            type="checkbox"
            checked={config.suspendHiddenAgentContent}
            onChange={(event) => updateConfig({ suspendHiddenAgentContent: event.currentTarget.checked })}
          />
          Suspend hidden bodies
        </label>
      </div>
      <div className="benchmark-toolbar-actions">
        <BenchmarkControlButton onClick={() => setRunning((current) => !current)}>
          {running ? <Pause className="size-4" /> : <Play className="size-4" />}
        </BenchmarkControlButton>
        <BenchmarkControlButton onClick={reset}>
          <RotateCcw className="size-4" />
        </BenchmarkControlButton>
      </div>
      <div className="benchmark-metrics">
        <MetricValue label="P95 commit" value={`${summary.actualDurationP95}ms`} />
        <MetricValue label="Max commit" value={`${summary.actualDurationMax}ms`} />
        <MetricValue label="Long tasks" value={summary.longTaskCount} />
        <MetricValue label="Frame P95" value={`${summary.frameDeltaP95}ms`} />
        <MetricValue label="Samples" value={summary.sampleCount} />
      </div>
    </div>
  )

  return (
    <ChatSurfaceCore
      controller={{
        className: 'internal-chat-surface chat-render-benchmark-surface',
        style,
        presentation: 'fullscreen',
        bottomDockHeight: 0,
        bottomDockResizing: false,
        bottomDockOpen: false,
        bottomDock: null,
        compactInputGap: false,
        messagesContent,
        permissionBanner: null,
        authFallbackBanner: null,
        errorBanner: null,
        inputShellRef,
        isDragOver: false,
        dragHandlers: undefined,
        fileInput: null,
        fadeOutContent: false,
        inputContent,
        toolHost: {
          isStreaming: running,
          workspacePath: '/tmp/radius-chat-render-benchmark',
        },
      }}
    />
  )
}
