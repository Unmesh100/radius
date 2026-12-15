import type {
  AgentEvent,
  AgentMemoryCitation,
  AgentToolCallEvent,
  ToolKind,
  ToolMetadata,
} from '@inspector/chat-core'
import * as browserHarnessModule from '@inspector/chat-core/agent/browser-harness'
import { unwrapModuleNamespace } from '../module-interop.ts'
import * as shellCommandSummary from '@inspector/chat-core/agent/shell-command-summary'
import type { BrowserShellChatMode } from '@shared/chat/contracts'
import {
  splitMemoryCitationFromText,
} from '@main/lib/pi/pi-memory-citations'
import {
  createProposedPlanStreamState,
  parseProposedPlanDelta,
  parseProposedPlanText,
  type ProposedPlanStreamState,
} from './proposed-plan-parser'
import {
  extractPiMessageTextAtContentIndex,
  getFinalPiAssistantTextBlocks,
  getPiAssistantMessageEventContentIndex,
  getPiMessageBlockKey,
  rememberPiTextContentIndex,
  type PiMessage,
  type PiTextBlockRunState,
} from './pi-message-text-blocks'

type BrowserHarnessModule = typeof import('@inspector/chat-core/agent/browser-harness')
type ShellCommandSummaryModule = typeof import('@inspector/chat-core/agent/shell-command-summary')

const browserHarness = unwrapModuleNamespace(browserHarnessModule) as BrowserHarnessModule
const {
  getBrowserHarnessToolLabel,
  getBrowserHarnessToolInfo,
  isBrowserHarnessToolName,
  redactBrowserHarnessArgs,
} = browserHarness
const shellSummary = unwrapModuleNamespace(shellCommandSummary) as ShellCommandSummaryModule
const {
  shellArgCommand,
  shellArgPath,
  summarizeShellCommand,
} = shellSummary

export type PiRawEvent = Record<string, unknown> & {
  type?: string
  message?: PiMessage
  messages?: PiMessage[]
  assistantMessageEvent?: Record<string, unknown>
  toolCallId?: string
  toolName?: string
  args?: Record<string, unknown>
  result?: unknown
  isError?: boolean
  partialResult?: unknown
}

export type PiEventNormalizationRun = {
  runId: string
  assistantTextByKey: Map<string, string>
  finalAssistantTextByKey?: Map<string, string>
  aborted: boolean
  chatMode?: BrowserShellChatMode
  memoryCitationOpen?: boolean
  memoryCitationPendingText?: string
  proposedPlanByKey?: Map<string, ProposedPlanStreamState>
  compactionCount?: number
  activeCompactionCallId?: string
} & PiTextBlockRunState

export function isPiAuthError(message: string): boolean {
  return /No API key found/i.test(message) ||
    /no credentials are stored/i.test(message) ||
    /Use\s+\/login/i.test(message) ||
    /connect .*subscription/i.test(message) ||
    /authentication token has been invalidated/i.test(message) ||
    /token has been invalidated/i.test(message) ||
    /invalidated oauth token/i.test(message) ||
    /invalid.*oauth.*token/i.test(message) ||
    /oauth.*token.*invalid/i.test(message) ||
    /invalid_grant/i.test(message)
}

function stringifyValue(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function isHostedWebSearchToolName(toolName: string): boolean {
  const lower = toolName.toLowerCase()
  return lower === 'web_search' || lower === 'websearch' || lower === 'codexwebsearch'
}

function providerTransportFailureMessage(message: PiMessage | undefined): string | null {
  if (message?.stopReason !== 'error') return null
  const diagnostic = message.diagnostics?.find((item) => item?.type === 'provider_transport_failure')
  if (!diagnostic) return null
  const transportMessage = diagnostic.error?.message || message.errorMessage || 'provider stream disconnected'
  return `Provider stream disconnected (${transportMessage}). Radius is keeping the Pi run alive and replaying durable session events.`
}

function providerErrorMessage(message: PiMessage | undefined): string | null {
  const transportMessage = providerTransportFailureMessage(message)
  if (transportMessage) return transportMessage
  if (message?.stopReason !== 'error') return null
  const rawMessage = typeof message.errorMessage === 'string' && message.errorMessage.trim()
    ? message.errorMessage.trim()
    : 'Provider request failed before the model returned content.'
  const trimmed = rawMessage.length > 1200 ? `${rawMessage.slice(0, 1200)}...` : rawMessage
  return `Provider request failed: ${trimmed}`
}

function terminalProviderErrorMessage(message: PiMessage | undefined): string | null {
  if (message?.stopReason !== 'error') return null
  const diagnostic = message.diagnostics?.find((item) => item?.type === 'provider_transport_failure')
  const rawMessage = typeof message.errorMessage === 'string' && message.errorMessage.trim()
    ? message.errorMessage.trim()
    : diagnostic?.error?.message || 'Provider request failed before the model returned content.'
  const trimmed = rawMessage.length > 1200 ? `${rawMessage.slice(0, 1200)}...` : rawMessage
  return `Provider request failed: ${trimmed}`
}

function agentEndAssistantMessage(raw: PiRawEvent): PiMessage | undefined {
  if (raw.message?.role === 'assistant') return raw.message
  return raw.messages?.find((message) => message?.role === 'assistant' && message.stopReason === 'error')
}

function stripMemoryCitationDelta(run: PiEventNormalizationRun, delta: string): string {
  const startTag = '<oai-mem-citation>'
  const endTag = '</oai-mem-citation>'
  let input = `${run.memoryCitationPendingText ?? ''}${delta}`
  run.memoryCitationPendingText = undefined
  let output = ''

  while (input.length > 0) {
    if (run.memoryCitationOpen) {
      const endIndex = input.indexOf(endTag)
      if (endIndex < 0) {
        run.memoryCitationPendingText = trailingTagPrefix(input, endTag)
        return output
      }
      run.memoryCitationOpen = false
      input = input.slice(endIndex + endTag.length)
      continue
    }

    const startIndex = input.indexOf(startTag)
    if (startIndex >= 0) {
      output += input.slice(0, startIndex)
      run.memoryCitationOpen = true
      input = input.slice(startIndex + startTag.length)
      continue
    }

    const pendingStart = trailingTagPrefix(input, startTag)
    if (pendingStart) {
      output += input.slice(0, -pendingStart.length)
      run.memoryCitationPendingText = pendingStart
      return output
    }

    output += input
    return output
  }

  return output
}

function trailingTagPrefix(value: string, tag: string): string {
  const max = Math.min(value.length, tag.length - 1)
  for (let length = max; length > 0; length--) {
    const suffix = value.slice(-length)
    if (tag.startsWith(suffix)) return suffix
  }
  return ''
}

function getProposedPlanStreamState(
  run: PiEventNormalizationRun,
  key: string,
): ProposedPlanStreamState {
  run.proposedPlanByKey ??= new Map()
  let state = run.proposedPlanByKey.get(key)
  if (!state) {
    state = createProposedPlanStreamState()
    run.proposedPlanByKey.set(key, state)
  }
  return state
}

function resetProposedPlanStreamState(run: PiEventNormalizationRun, key: string): void {
  run.proposedPlanByKey?.delete(key)
}

function getToolKind(toolName: string): ToolKind {
  if (isBrowserHarnessToolName(toolName)) return 'unknown'
  if (isHostedWebSearchToolName(toolName)) return 'search'
  const lower = toolName.toLowerCase()
  if (lower.includes('grep')) return 'grep'
  if (lower.includes('search') || lower.includes('find')) return 'search'
  if (lower.includes('read') || lower.includes('cat') || lower.includes('view')) return 'read'
  if (lower.includes('write') || lower.includes('create')) return 'write'
  if (lower.includes('edit') || lower.includes('patch') || lower.includes('replace')) return 'edit'
  if (lower.includes('bash') || lower.includes('shell') || lower.includes('exec') || lower.includes('command')) return 'terminal'
  if (lower === 'ls' || lower.includes('list')) return 'ls'
  if (lower.includes('todo') || lower.includes('plan')) return 'todos'
  if (lower.includes('browser') || lower.includes('web')) return 'browser'
  return 'unknown'
}

function getToolLabel(toolName: string, args?: Record<string, unknown>): string {
  if (isBrowserHarnessToolName(toolName)) return getBrowserHarnessToolLabel(toolName)
  if (isHostedWebSearchToolName(toolName)) {
    const query = typeof args?.query === 'string' && args.query.trim() ? args.query.trim() : ''
    return query ? `Searching web for "${query}"` : 'Searching web'
  }
  const kind = getToolKind(toolName)
  const pathValue = shellArgPath(args)
  const command = shellArgCommand(args)

  if (command) return summarizeShellCommand(command)
  if (kind === 'terminal') return 'Running command'
  if (kind === 'read' && pathValue) return `Reading ${pathValue}`
  if (kind === 'write' && pathValue) return `Writing ${pathValue}`
  if (kind === 'edit' && pathValue) return `Editing ${pathValue}`
  if (kind === 'grep' || kind === 'search') return 'Searching'
  if (kind === 'ls') return 'Listing files'
  if (kind === 'todos') return 'Planning'
  return toolName || 'Running tool'
}

function getToolMetadata(toolName: string, args?: Record<string, unknown>, result?: unknown): ToolMetadata {
  if (isBrowserHarnessToolName(toolName)) {
    const browserInfo = getBrowserHarnessToolInfo(toolName, args, result)
    return {
      kind: 'browser',
      protocol: 'native',
      isExploreLike: false,
      ...(browserInfo ? { browser: browserInfo } : {}),
    }
  }
  const kind = getToolKind(toolName)
  const command = shellArgCommand(args)

  return {
    kind,
    protocol: (command || kind === 'terminal') ? 'bash' : kind === 'browser' || kind === 'search' ? 'web' : 'native',
    isExploreLike: kind === 'grep' || kind === 'read' || kind === 'ls' || kind === 'search',
    ...(command ? { command } : {}),
  }
}

function extractToolResultText(value: unknown): string {
  if (!value || typeof value !== 'object') return stringifyValue(value)
  const result = value as { content?: Array<{ type?: string; text?: string }>; details?: unknown }
  if (Array.isArray(result.content)) {
    const text = result.content
      .map((part) => (part.type === 'text' && typeof part.text === 'string' ? part.text : ''))
      .join('\n')
      .trim()
    if (text) return text
  }
  return stringifyValue(result.details ?? value)
}

function normalizeToolResult(
  toolName: string,
  result: unknown,
  isError: boolean | undefined,
): { success?: unknown; error?: unknown } {
  if (result && typeof result === 'object') {
    const value = result as { success?: unknown; error?: unknown }
    if ('success' in value || 'error' in value) return value
    if (isHostedWebSearchToolName(toolName)) {
      const details = (result as { details?: unknown }).details
      if (details && typeof details === 'object') return isError ? { error: details } : { success: details }
    }
  }
  return isError ? { error: result } : { success: result }
}

function redactedBrowserToolArgs(toolName: string, args: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!args || typeof args !== 'object') return args
  return redactBrowserHarnessArgs(toolName, args)
}

function redactPiRawEvent(raw: PiRawEvent): PiRawEvent {
  const toolName = raw.toolName || ''
  const args = redactedBrowserToolArgs(toolName, raw.args)
  if (args === raw.args) return raw
  return { ...raw, args }
}

const PI_COMPACTION_TOOL_METADATA: ToolMetadata = {
  kind: 'compaction',
  protocol: 'native',
  isExploreLike: false,
}

function formatTokenCount(value: number): string {
  if (value >= 1_000_000) return `${Math.round(value / 100_000) / 10}M`
  if (value >= 1_000) return `${Math.round(value / 1_000)}K`
  return String(value)
}

function compactionReason(raw: PiRawEvent): string {
  return typeof raw.reason === 'string' && raw.reason ? raw.reason : 'threshold'
}

function compactionStartLabel(reason: string): string {
  if (reason === 'overflow') return 'Compacting context to recover from the context limit'
  return 'Compacting context'
}

function buildPiCompactionStartEvent(
  raw: PiRawEvent,
  run: PiEventNormalizationRun,
  base: Pick<AgentToolCallEvent, 'runId' | 'timestampMs' | 'raw' | '__adapter'>,
): AgentEvent[] {
  const reason = compactionReason(raw)
  const count = (run.compactionCount ?? 0) + 1
  run.compactionCount = count
  const callId = `pi-compaction-${run.runId}-${count}`
  run.activeCompactionCallId = callId
  return [{
    ...base,
    type: 'tool_call',
    subtype: 'started',
    callId,
    toolName: 'PiCompaction',
    toolLabel: compactionStartLabel(reason),
    args: { reason },
    tool: PI_COMPACTION_TOOL_METADATA,
  }]
}

function buildPiCompactionEndEvent(
  raw: PiRawEvent,
  run: PiEventNormalizationRun,
  base: Pick<AgentToolCallEvent, 'runId' | 'timestampMs' | 'raw' | '__adapter'>,
): AgentEvent[] {
  const reason = compactionReason(raw)
  const callId = run.activeCompactionCallId
    ?? `pi-compaction-${run.runId}-${(run.compactionCount ?? 0) + 1}`
  run.activeCompactionCallId = undefined

  const result = raw.result && typeof raw.result === 'object'
    ? raw.result as { summary?: unknown; tokensBefore?: unknown }
    : undefined
  const aborted = raw.aborted === true
  const errorMessage = typeof raw.errorMessage === 'string' && raw.errorMessage.trim()
    ? raw.errorMessage.trim()
    : undefined

  if (!result || aborted) {
    return [{
      ...base,
      type: 'tool_call',
      subtype: 'cancelled',
      callId,
      toolName: 'PiCompaction',
      toolLabel: aborted ? 'Context compaction stopped' : 'Context compaction failed',
      args: { reason },
      result: {
        error: errorMessage
          ?? (aborted ? 'Compaction was interrupted.' : 'Compaction did not produce a summary.'),
      },
      tool: PI_COMPACTION_TOOL_METADATA,
    }]
  }

  const tokensBefore = typeof result.tokensBefore === 'number' && Number.isFinite(result.tokensBefore) && result.tokensBefore > 0
    ? result.tokensBefore
    : undefined
  const markdown = tokensBefore
    ? `Summarized ~${formatTokenCount(tokensBefore)} tokens of earlier conversation to free up context.`
    : 'Summarized earlier conversation to free up context.'
  return [{
    ...base,
    type: 'tool_call',
    subtype: 'completed',
    callId,
    toolName: 'PiCompaction',
    toolLabel: 'Compacted context',
    args: { reason },
    result: {
      success: {
        markdown,
        title: 'Context compacted',
        ...(tokensBefore !== undefined ? { tokensBefore } : {}),
      },
    },
    tool: PI_COMPACTION_TOOL_METADATA,
  }]
}

function buildPiPlanEvent(
  raw: PiRawEvent,
  run: PiEventNormalizationRun,
  text: string,
  callIdSuffix: string,
  timestampMs: number,
): AgentToolCallEvent[] {
  if (!text.trim()) return []
  return [{
    type: 'tool_call',
    subtype: 'completed',
    runId: run.runId,
    timestampMs,
    callId: `pi-plan-${run.runId}-${callIdSuffix}`,
    toolName: 'CodexPlan',
    toolLabel: 'Plan',
    args: {},
    result: {
      success: {
        markdown: text,
        title: 'Plan',
      },
    },
    raw: { ...raw, __adapter: 'pi' },
    __adapter: 'pi',
  }]
}

function buildPiAssistantEvent(
  raw: PiRawEvent,
  run: PiEventNormalizationRun,
  text: string,
  modelCallId: string,
  timestampMs: number,
  isFinal: boolean,
  options: {
    threadIds?: string[]
    memoryCitation?: AgentMemoryCitation
  } = {},
): AgentEvent[] {
  if (!text) return []
  return [{
    type: 'assistant',
    runId: run.runId,
    timestampMs,
    raw: {
      ...raw,
      __adapter: 'pi',
      ...(options.threadIds?.length ? { __memoryThreadIds: options.threadIds } : {}),
    },
    __adapter: 'pi',
    text,
    modelCallId,
    isFinal,
    ...(options.memoryCitation ? { memoryCitation: options.memoryCitation } : {}),
  }]
}

function appendPiAssistantTextDelta(
  run: PiEventNormalizationRun,
  key: string,
  delta: string,
): string {
  if (!delta) return ''
  const previous = run.assistantTextByKey.get(key) ?? ''
  run.assistantTextByKey.set(key, `${previous}${delta}`)
  return delta
}

function applyPiAssistantTextSnapshot(
  run: PiEventNormalizationRun,
  key: string,
  incoming: string,
): { text: string; isFinal: boolean } | undefined {
  const previous = run.assistantTextByKey.get(key) ?? ''
  if (!previous) {
    run.assistantTextByKey.set(key, incoming)
    return { text: incoming, isFinal: false }
  }
  if (incoming === previous) return undefined
  if (incoming.startsWith(previous)) {
    run.assistantTextByKey.set(key, incoming)
    return { text: incoming.slice(previous.length), isFinal: false }
  }
  if (previous.startsWith(incoming)) return undefined

  run.assistantTextByKey.set(key, incoming)
  // A diverged snapshot is a full replacement, not an appendable delta.
  return { text: incoming, isFinal: true }
}

function normalizePiPlanModeTextDelta(
  raw: PiRawEvent,
  run: PiEventNormalizationRun,
  key: string,
  delta: string,
  timestampMs: number,
): AgentEvent[] {
  const state = getProposedPlanStreamState(run, key)
  const segments = parseProposedPlanDelta(state.parser, delta)
  const events: AgentEvent[] = []

  for (const segment of segments) {
    if (segment.type === 'normal') {
      state.pendingVisibleText += segment.text
      if (!state.emittedVisibleText && !state.pendingVisibleText.trim()) {
        continue
      }
      const visibleDelta = state.pendingVisibleText
      state.pendingVisibleText = ''
      state.emittedVisibleText = true
      events.push(...buildPiAssistantEvent(raw, run, visibleDelta, key, timestampMs, false))
      continue
    }

    if (segment.type === 'plan_start') {
      state.planText = ''
      continue
    }

    if (segment.type === 'plan_delta') {
      state.planText += segment.text
      events.push(...buildPiPlanEvent(raw, run, state.planText, key, timestampMs))
    }
  }

  return events
}

function normalizePiPlanModeTextSnapshot(
  raw: PiRawEvent,
  run: PiEventNormalizationRun,
  key: string,
  text: string,
  timestampMs: number,
): AgentEvent[] {
  const previous = run.assistantTextByKey.get(key) ?? ''
  if (text === previous) return []
  if (previous.startsWith(text)) return []
  run.assistantTextByKey.set(key, text)
  if (text.startsWith(previous)) {
    return normalizePiPlanModeTextDelta(raw, run, key, text.slice(previous.length), timestampMs)
  }

  resetProposedPlanStreamState(run, key)
  return normalizePiPlanModeTextDelta(raw, run, key, text, timestampMs)
}

function normalizePiPlanModeFinalMessage(
  raw: PiRawEvent,
  run: PiEventNormalizationRun,
  key: string,
  text: string,
  timestampMs: number,
  threadIds: string[],
  memoryCitation: AgentMemoryCitation | undefined,
): AgentEvent[] {
  const finalAssistantTextByKey = run.finalAssistantTextByKey ?? new Map<string, string>()
  run.finalAssistantTextByKey = finalAssistantTextByKey
  if (finalAssistantTextByKey.get(key) === text) return []
  finalAssistantTextByKey.set(key, text)

  const { visibleText, planText, sawPlanBlock } = parseProposedPlanText(text)
  run.assistantTextByKey.set(key, text)
  resetProposedPlanStreamState(run, key)

  const events: AgentEvent[] = []
  if (visibleText.trim()) {
    events.push(...buildPiAssistantEvent(raw, run, visibleText, key, timestampMs, true, {
      threadIds,
      memoryCitation,
    }))
  }
  if (sawPlanBlock) {
    events.push(...buildPiPlanEvent(raw, run, planText, key, timestampMs))
    return events
  }

  return events
}

function normalizePiPlanModeFinalAssistantMessage(
  raw: PiRawEvent,
  run: PiEventNormalizationRun,
  message: PiMessage,
  timestampMs: number,
): AgentEvent[] {
  return getFinalPiAssistantTextBlocks(run, message).flatMap(({ key, rawText }) => {
    const { text, threadIds, memoryCitation } = splitMemoryCitationFromText(rawText)
    if (!text) return []
    return normalizePiPlanModeFinalMessage(
      raw,
      run,
      key,
      text,
      timestampMs,
      threadIds,
      memoryCitation,
    )
  })
}

export function normalizePiEvent(raw: PiRawEvent, run: PiEventNormalizationRun): AgentEvent[] {
  const eventRaw = redactPiRawEvent(raw)
  const timestampMs = Date.now()
  const base = {
    runId: run.runId,
    timestampMs,
    raw: { ...eventRaw, __adapter: 'pi' },
    __adapter: 'pi',
  }

  switch (eventRaw.type) {
    case 'message': {
      const message = providerErrorMessage(eventRaw.message)
      if (!message) return []
      return [{
        ...base,
        type: 'system',
        level: 'warning',
        message,
      }]
    }

    case 'agent_start':
      return [{
        ...base,
        type: 'thinking',
        subtype: 'started',
        text: '',
      }]

    case 'message_update': {
      const messageEvent = eventRaw.assistantMessageEvent
      if (messageEvent?.type === 'thinking_delta' && typeof messageEvent.delta === 'string') {
        return [{
          ...base,
          type: 'thinking',
          subtype: 'delta',
          text: messageEvent.delta,
        }]
      }

      if (messageEvent?.type === 'text_delta' && typeof messageEvent.delta === 'string') {
        const delta = stripMemoryCitationDelta(run, messageEvent.delta)
        if (!delta) return []
        const contentIndex = getPiAssistantMessageEventContentIndex(messageEvent)
        rememberPiTextContentIndex(run, eventRaw.message, contentIndex)
        const key = getPiMessageBlockKey(eventRaw.message, contentIndex)
        const textDelta = appendPiAssistantTextDelta(run, key, delta)
        if (run.chatMode === 'plan') {
          return normalizePiPlanModeTextDelta(eventRaw, run, key, textDelta, timestampMs)
        }
        return [{
          ...base,
          type: 'assistant',
          text: textDelta,
          modelCallId: key,
          isFinal: false,
        }]
      }

      if (messageEvent?.type === 'text_start') {
        rememberPiTextContentIndex(run, eventRaw.message, getPiAssistantMessageEventContentIndex(messageEvent))
        return []
      }

      if (messageEvent?.type === 'text_end') {
        const contentIndex = getPiAssistantMessageEventContentIndex(messageEvent)
        rememberPiTextContentIndex(run, eventRaw.message, contentIndex)
        const rawText = typeof messageEvent.content === 'string'
          ? messageEvent.content
          : extractPiMessageTextAtContentIndex(eventRaw.message, contentIndex)
        const { text } = splitMemoryCitationFromText(rawText)
        if (text) run.assistantTextByKey.set(getPiMessageBlockKey(eventRaw.message, contentIndex), text)
        return []
      }

      const contentIndex = getPiAssistantMessageEventContentIndex(messageEvent)
      rememberPiTextContentIndex(run, eventRaw.message, contentIndex)
      const rawText = extractPiMessageTextAtContentIndex(eventRaw.message, contentIndex)
      const { text, threadIds, memoryCitation } = splitMemoryCitationFromText(rawText)
      if (!text) return []
      const key = getPiMessageBlockKey(eventRaw.message, contentIndex)
      if (run.chatMode === 'plan') {
        return normalizePiPlanModeTextSnapshot(eventRaw, run, key, text, timestampMs)
      }
      const textSnapshot = applyPiAssistantTextSnapshot(run, key, text)
      if (!textSnapshot) return []
      return [{
        ...base,
        raw: { ...base.raw, __memoryThreadIds: threadIds },
        type: 'assistant',
        text: textSnapshot.text,
        modelCallId: key,
        isFinal: textSnapshot.isFinal,
        ...(memoryCitation ? { memoryCitation } : {}),
      }]
    }

    case 'message_end': {
      if (eventRaw.message?.role !== 'assistant') return []
      if (run.chatMode === 'plan') {
        return normalizePiPlanModeFinalAssistantMessage(eventRaw, run, eventRaw.message, timestampMs)
      }
      return getFinalPiAssistantTextBlocks(run, eventRaw.message).flatMap(({ key, rawText }) => {
        const { text, threadIds, memoryCitation } = splitMemoryCitationFromText(rawText)
        if (!text) return []
        run.assistantTextByKey.set(key, text)
        return [{
          ...base,
          raw: { ...base.raw, __memoryThreadIds: threadIds },
          type: 'assistant',
          text,
          modelCallId: key,
          isFinal: true,
          ...(memoryCitation ? { memoryCitation } : {}),
        }]
      })
    }

    case 'tool_execution_start': {
      const toolName = eventRaw.toolName || 'tool'
      const callId = eventRaw.toolCallId || `${toolName}-${timestampMs}`
      const args = redactedBrowserToolArgs(toolName, eventRaw.args)
      return [{
        ...base,
        type: 'tool_call',
        subtype: 'started',
        callId,
        toolName,
        toolLabel: getToolLabel(toolName, args),
        args,
        tool: getToolMetadata(toolName, args),
      }]
    }

    case 'tool_execution_update': {
      const toolName = eventRaw.toolName || 'tool'
      const callId = eventRaw.toolCallId || `${toolName}-${timestampMs}`
      const args = redactedBrowserToolArgs(toolName, eventRaw.args)
      return [{
        ...base,
        type: 'tool_call',
        subtype: 'streaming',
        callId,
        toolName,
        toolLabel: getToolLabel(toolName, args),
        args,
        streamingOutput: extractToolResultText(eventRaw.partialResult),
        tool: getToolMetadata(toolName, args),
      }]
    }

    case 'tool_execution_end': {
      const toolName = eventRaw.toolName || 'tool'
      const callId = eventRaw.toolCallId || `${toolName}-${timestampMs}`
      const args = redactedBrowserToolArgs(toolName, eventRaw.args)
      const result = normalizeToolResult(toolName, eventRaw.result, eventRaw.isError)
      return [{
        ...base,
        type: 'tool_call',
        subtype: eventRaw.isError ? 'cancelled' : 'completed',
        callId,
        toolName,
        toolLabel: getToolLabel(toolName, args),
        args,
        result,
        streamingOutput: extractToolResultText(eventRaw.result),
        tool: getToolMetadata(toolName, args, result),
      }]
    }

    case 'compaction_start':
      return buildPiCompactionStartEvent(eventRaw, run, base)

    case 'compaction_end':
      return buildPiCompactionEndEvent(eventRaw, run, base)

    case 'agent_end': {
      const message = terminalProviderErrorMessage(agentEndAssistantMessage(eventRaw))
      if (message) {
        return [
          {
            ...base,
            type: 'error',
            message,
          },
          {
            ...base,
            type: 'result',
            exitCode: 1,
          },
        ]
      }
      const finalAssistantMessage = eventRaw.message?.role === 'assistant' ? eventRaw.message : undefined
      const finalAssistantEvents = finalAssistantMessage && run.chatMode === 'plan'
        ? normalizePiPlanModeFinalAssistantMessage(eventRaw, run, finalAssistantMessage, timestampMs)
        : []
      return [...finalAssistantEvents, {
        ...base,
        type: 'result',
        exitCode: run.aborted ? 130 : 0,
      }]
    }

    default:
      return []
  }
}
