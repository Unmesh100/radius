import * as React from 'react'
import clsx from 'clsx'
import { BookOpenText, Check, ChevronRight, Copy, Globe, Layers, ListTree, PencilLine, Search, SquareTerminal } from 'lucide-react'
import { Claude } from '@lobehub/icons'
import type {
  AgentEventItem,
  InterleavedExploreItem,
  InterleavedItem,
  ToolItem,
} from '@inspector/chat-core'
import { ChatPathIcon } from '../components/ChatPathIcon'
import { CappedPre } from '../tools/CappedPre'
import { CommandOutputArchive } from '../tools/CommandOutputArchive'
import {
  fileFromShellReadCommand,
  isShellSedCommand,
  isMcpTool,
  isQuestionItem,
  isSkillItem,
  isSubagentItem,
  meaningfulToolLabel,
  searchQueryFromShellCommand,
  shellArgCommand,
  shellArgPath,
  shellCommandKind,
  stripToolLabelPrefix,
  withTurnFilePatchSnapshot,
} from '@inspector/chat-core'
import {
  buildBrowserHarnessPayloadView as browserHarnessPayloadView,
  getBrowserHarnessDetailLabel,
  getBrowserHarnessPresentationToolName,
  getBrowserHarnessTargetFromPayload,
  getBrowserHarnessTargetLabel,
  getBrowserHarnessTranscriptTitle,
  isComputerUseToolItem,
  stringifyBrowserHarnessJson,
  type BrowserToolTargetInfo,
} from '@inspector/chat-core/agent/browser-harness'

import { getSearchDetailLabel } from './exploreEventModel'
import { describeFileChange } from './fileChangeModel'
import { RollingDiffStats } from '../components/RollingDiffStats'
import { shimmerTextStyles } from '../styles/shimmerStyles'
import { formatDurationShort, getThoughtTitle } from '../helpers/streamingTextUtils'
import { commandOutputToString, fileContentFromToolContent, getFileName, mergeToolResultDetails, toolContentToString } from '../helpers/toolViewUtils'
import { isMemoryFilePath, isMemoryReadShellCommand } from '../helpers/memoryDisplay'
import { useToolHostContext } from '../tools/ToolHostContext'
import { BrowserActivityIcon } from './BrowserActivityIcon'
import { MeasuredDisclosure } from '../components/MeasuredDisclosure'
import { ChatVirtualRowGeometryContext } from '../contexts/ChatVirtualRowGeometryContext'

const FILE_LINK_CLASS_NAME = 'inline-flex min-w-0 items-center gap-0.5 truncate text-left text-[#339CFF] decoration-[#339CFF] underline-offset-2 hover:underline focus-visible:underline'

function isToolVisible(tool: ToolItem): boolean {
  // Claude's ToolSearch only materializes deferred tool definitions. It is
  // provider bookkeeping, not user-visible work, and has no shell command or
  // meaningful output to display. Keep this guard for persisted older events.
  if (tool.toolName?.toLowerCase() === 'toolsearch') return false
  if (tool.status === 'started' || tool.status === 'streaming') {
    const toolName = tool.toolName?.toLowerCase() ?? ''
    if (tool.tool?.protocol === 'mcp' || isMcpTool(tool.toolName)) return true
    if (getBrowserHarnessPresentationToolName(tool)) return true
    // Older Claude streams can include a start event before the path arrives.
    if (tool.toolName === 'Write' || tool.toolName === 'Edit') return Boolean(pathFromTool(tool))
    if (tool.tool?.kind === 'edit' || tool.tool?.kind === 'write' || /(?:edit|write|patch|filechange)/.test(toolName)) return true
    const payload = tool.payload as Record<string, unknown> | undefined
    const args = payload?.args as Record<string, unknown> | undefined
    // WebFetch has no shell command and may produce no incremental output.
    // Its URL is already enough to render the real fetching target.
    if (toolName === 'webfetch' && typeof args?.url === 'string' && args.url.trim()) return true
    const command = args?.command || (args as { cmd?: unknown })?.cmd || ''
    const streamingOutput = (payload as { streamingOutput?: unknown })?.streamingOutput || ''
    if (!command && !streamingOutput) return false
  }
  return true
}

function extractTaskDescription(items: InterleavedItem[]): string | null {
  const taskTool = items.find(
    (item): item is ToolItem => item.kind === 'tool' && isSubagentItem(item.tool, item.toolName),
  )
  if (!taskTool) return null
  const payload = taskTool.payload as Record<string, unknown> | undefined
  const args = payload?.args as Record<string, unknown> | undefined
  const description = (args?.description as string) || null
  if (!description) return null
  const cleaned = description.replace(/^explor(e|ing|ed)\s*/i, '').trim()
  return cleaned || null
}

type WorkVerb = 'created' | 'edited' | 'deleted' | 'explored' | 'searched' | 'listed' | 'ran' | 'called' | 'fetched' | 'used' | 'asked'

type WorkSummaryCounts = {
  created: number
  edited: number
  deleted: number
  exploredFiles: number
  lists: number
  searches: number
  commands: number
  fetched: number
  browser: number
  mcp: number
  skills: number
  questions: number
  hooks: number
  other: number
  runningCreated: number
  runningEdited: number
  runningDeleted: number
  runningExploredFiles: number
  runningLists: number
  runningSearches: number
  runningCommands: number
  runningFetched: number
  runningBrowser: number
  runningMcp: number
  runningSkills: number
  runningQuestions: number
  runningHooks: number
  runningOther: number
}

type WorkDetail = {
  key: string
  verb: WorkVerb
  label: string
  filePath?: string
  fileName?: string
  workspacePath?: string
  isMemoryRead?: boolean
  stoppedFileChange?: boolean
  /** A Claude Code hook: counted as a hook, not as a command. */
  isHook?: boolean
  /** A tool call named after its tool: its row still opens to what the tool answered. */
  opensOutput?: boolean
  /** What the row opens to when that is not a shell command and its output. */
  panel?: { title: string; text: string; status: string }
  /**
   * Words that open the row in place of the verb's own: while the call is live,
   * and once it is not ("Moving" and "Could not move" for a refused move).
   */
  prefix?: { active: string; settled: string }
  plus?: number
  minus?: number
  isRunning?: boolean
  tool?: ToolItem
}

type WorkModel = {
  tools: ToolItem[]
  counts: WorkSummaryCounts
  details: WorkDetail[]
}

type InterleavedToolRenderOptions = {
  nestedInSharedHeading?: boolean
}

type InterleavedToolRenderer = (
  item: ToolItem,
  isStreaming: boolean,
  options?: InterleavedToolRenderOptions,
) => React.ReactNode

const EMPTY_COUNTS: WorkSummaryCounts = {
  created: 0,
  edited: 0,
  deleted: 0,
  exploredFiles: 0,
  lists: 0,
  searches: 0,
  commands: 0,
  fetched: 0,
  browser: 0,
  mcp: 0,
  skills: 0,
  questions: 0,
  hooks: 0,
  other: 0,
  runningCreated: 0,
  runningEdited: 0,
  runningDeleted: 0,
  runningExploredFiles: 0,
  runningLists: 0,
  runningSearches: 0,
  runningCommands: 0,
  runningFetched: 0,
  runningBrowser: 0,
  runningMcp: 0,
  runningSkills: 0,
  runningQuestions: 0,
  runningHooks: 0,
  runningOther: 0,
}

function plural(count: number, singular: string, pluralValue = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralValue}`
}

function sentenceVerb(verb: WorkVerb, active: boolean): string {
  switch (verb) {
    case 'created':
      return active ? 'Creating' : 'Created'
    case 'edited':
      return active ? 'Editing' : 'Edited'
    case 'deleted':
      return active ? 'Deleting' : 'Deleted'
    case 'explored':
      return active ? 'Exploring' : 'Explored'
    case 'searched':
      return active ? 'Searching' : 'Searched'
    case 'listed':
      return active ? 'Listing' : 'Listed'
    case 'ran':
      return active ? 'Running' : 'Ran'
    case 'called':
      return active ? 'Calling' : 'Called'
    case 'fetched':
      return active ? 'Fetching' : 'Fetched'
    case 'used':
      return active ? 'Using' : 'Used'
    case 'asked':
      return active ? 'Asking' : 'Asked'
  }
}

function lowerVerb(verb: WorkVerb, active: boolean): string {
  const value = sentenceVerb(verb, active)
  return value.charAt(0).toLowerCase() + value.slice(1)
}

function extractPayload(item: ToolItem): {
  args: Record<string, unknown>
  success: Record<string, unknown>
  error: Record<string, unknown>
  projectPath?: string
  streamingOutput?: string
} {
  const payload = item.payload && typeof item.payload === 'object'
    ? item.payload as Record<string, unknown>
    : {}
  const result = payload.result && typeof payload.result === 'object'
    ? payload.result as Record<string, unknown>
    : {}
  const mergedSuccess = mergeToolResultDetails(result.success)
  const success = mergedSuccess && typeof mergedSuccess === 'object'
    ? mergedSuccess as Record<string, unknown>
    : {}
  const rawError = result.error ?? payload.error
  const error = rawError && typeof rawError === 'object'
    ? rawError as Record<string, unknown>
    : {}
  const args = payload.args && typeof payload.args === 'object'
    ? payload.args as Record<string, unknown>
    : {}

  return {
    args,
    success,
    error,
    projectPath: typeof payload.projectPath === 'string' && payload.projectPath.trim()
      ? payload.projectPath.trim()
      : undefined,
    streamingOutput: typeof payload.streamingOutput === 'string' ? payload.streamingOutput : undefined,
  }
}

function commandFromTool(item: ToolItem): string {
  const { args, success, error } = extractPayload(item)
  return shellArgCommand(success) || shellArgCommand(error) || shellArgCommand(args) || item.tool?.command || ''
}

function pathFromTool(item: ToolItem): string {
  const { args, success } = extractPayload(item)
  return shellArgPath(success) || shellArgPath(args) || ''
}

function webFetchTargetLabel(item: ToolItem, fallbackLabel: string): string {
  const { args, success } = extractPayload(item)
  const rawUrl = [success.final_url, success.finalUrl, success.url, args.url]
    .find((value): value is string => typeof value === 'string' && value.trim().length > 0)
    ?.trim()

  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl)
      const pathname = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/$/, '')
      return `${parsed.hostname}${pathname}`
    } catch {
      return rawUrl
    }
  }

  return stripToolLabelPrefix(fallbackLabel, /^(?:fetching|fetched)\s+/i) || 'page'
}

function fileChangeDetail(item: ToolItem): WorkDetail {
  const { args, projectPath, success, streamingOutput, error } = extractPayload(item)
  const change = describeFileChange({ args, projectPath, success, streamingOutput })
  const running = item.status === 'started' || item.status === 'streaming'
  const write = item.toolName === 'Write'
  if (write || item.toolName === 'Edit') {
    const stopped = item.status === 'cancelled' || item.status === 'skipped'
    const failed = Object.keys(error).length > 0
    if (stopped || failed) {
      const named = Boolean(shellArgPath(args) || shellArgPath(success))
      const prefix = stopped ? 'Stopped' : 'Failed'
      const operation = write ? 'file write' : 'edit'
      return {
        key: item.key, verb: 'called', tool: item, stoppedFileChange: true,
        label: named ? operation + ' for ' + change.fileName : operation,
        prefix: { active: prefix, settled: prefix },
      }
    }
  }

  return {
    key: item.key,
    verb: change.verb,
    ...(running && write ? { prefix: { active: 'Writing', settled: 'Wrote' } } : {}),
    ...(!change.isMultiFile ? { filePath: change.path } : {}),
    fileName: change.fileName,
    ...(projectPath ? { workspacePath: projectPath } : {}),
    label: change.fileName,
    plus: change.plus,
    minus: change.minus,
    tool: item,
  }
}

function fileChangeSummaryDetail(detail: WorkDetail): WorkDetail {
  if (!detail.tool || !isFileChangeDetail(detail)) return detail
  const summaryTool = withTurnFilePatchSnapshot(detail.tool)
  return summaryTool === detail.tool
    ? detail
    : { ...detail, ...fileChangeDetail(summaryTool), verb: detail.verb }
}

/** The tool a session moves itself between Macs with, as Claude Code and as Codex name it, and how the model names this Mac. */
const WORKSPACE_MOVE_TOOLS: ReadonlySet<string> = new Set(['mcp__radius_workspace__switch_workspace', 'switch_workspace'])
const WORKSPACE_MOVE_LOCAL = 'local'

function isHookItem(item: ToolItem): boolean {
  return item.toolName === 'Hook'
}

/**
 * A hook's label without its leading verb, since the row supplies one:
 * "Ran Stop hook: notify" is shown as "Ran" + "Stop hook: notify".
 */
function hookTitle(item: ToolItem): string {
  const label = (item.label || '').trim()
  const stopped = /^Hook (failed|cancelled): (.+)$/u.exec(label)
  if (stopped) return `hook: ${stopped[2]} (${stopped[1]})`
  return label
    .replace(/^(?:Running|Ran)\s+/u, '')
    // Rows saved before hooks were named once: "SessionStart hook: SessionStart:startup".
    .replace(/^(\S+) hook: \1:(?=.)/u, '$1 hook: ') || 'hook'
}

/**
 * A session move reads as what happened to it, not as a tool call. The call
 * itself only schedules the move; the harness then reports into the same row
 * while the session is on its way ("Moving") and once it has landed ("Moved"),
 * and the row opens to where it went from and to.
 */
function workspaceMoveDetail(item: ToolItem): WorkDetail | null {
  if (!item.toolName || !WORKSPACE_MOVE_TOOLS.has(item.toolName)) return null
  const { args, success, error } = extractPayload(item)
  // Codex reports a refused call's answer as the error itself, not as an object holding it.
  const payload = item.payload && typeof item.payload === 'object' ? item.payload as { result?: { error?: unknown; progress?: { stage?: unknown } } } : {}
  const errorText = typeof payload.result?.error === 'string' ? payload.result.error.trim() : ''
  const machine = typeof args.machine === 'string' ? args.machine.trim() : ''
  const rawPath = typeof args.path === 'string' ? args.path.trim() : ''
  const running = item.status === 'started' || item.status === 'streaming'
  const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
  const move = success.move && typeof success.move === 'object' ? success.move as Record<string, unknown> : {}
  const refusal = text(error.message) || errorText
  const stage = text(payload.result?.progress?.stage)
  const folderName = (value: string): string => {
    const trimmed = value.replace(/\/+$/u, '')
    if (!trimmed) return value
    const segments = trimmed.split('/')
    return segments[segments.length - 1] || trimmed
  }
  const cleanMachine = machine.replace(/\s+\([0-9a-f]{4}\)$/iu, '')
  const targetLabel = !machine
    ? 'to another Mac'
    : machine === WORKSPACE_MOVE_LOCAL
      ? (rawPath ? `to ${folderName(rawPath)}` : 'to this Mac')
      : `to ${cleanMachine}`
  const base = {
    key: item.key,
    verb: 'called' as const,
    label: running && stage ? `${targetLabel} · ${stage}` : targetLabel,
    tool: item,
  }
  // Live again after its own answer: the move itself is happening now.
  if (running) return { ...base, prefix: { active: 'Moving', settled: 'Did not move' } }
  if (Object.keys(error).length > 0 || errorText) {
    return {
      ...base,
      prefix: { active: 'Could not move', settled: 'Could not move' },
      ...(refusal ? { opensOutput: true, panel: { title: 'Move', text: refusal, status: 'Failed' } } : {}),
    }
  }
  if (move.state === 'moved') {
    const details = text(success.text)
    return {
      ...base,
      prefix: { active: 'Moved', settled: 'Moved' },
      ...(details ? { opensOutput: true, panel: { title: 'Move', text: details, status: 'Done' } } : {}),
    }
  }
  // Only the tool's own answer says a move was scheduled. A call that ended
  // without one (the turn was stopped while the other Mac was being checked)
  // scheduled nothing, whatever status the call was left with.
  return Object.keys(success).length > 0
    ? { ...base, prefix: { active: 'Moving', settled: 'Started move' } }
    : { ...base, prefix: { active: 'Moving', settled: 'Did not move' } }
}

function classifyTool(item: ToolItem): WorkDetail {
  const browserToolName = getBrowserHarnessPresentationToolName(item)
  const label = item.label || item.toolName || 'tool'
  const toolName = (item.toolName || '').toLowerCase()
  const metadata = item.tool
  const command = commandFromTool(item)
  const path = pathFromTool(item)
  const commandAction = metadata?.commandAction

  // A blocking user question (Claude Code AskUserQuestion): its own verb
  // so the row reads "Asking/Asked a question" with the Claude mark
  // instead of a terminal command row.
  if (isQuestionItem(metadata, item.toolName)) {
    return { key: item.key, verb: 'asked', label: 'a question', tool: item }
  }

  if (browserToolName) {
    return {
      key: item.key,
      verb: 'called',
      label: getBrowserHarnessDetailLabel(browserToolName, meaningfulToolLabel(label) || 'browser harness'),
      tool: item,
    }
  }

  const workspaceMove = workspaceMoveDetail(item)
  if (workspaceMove) return workspaceMove

  if (isHookItem(item)) {
    return { key: item.key, verb: 'ran', label: hookTitle(item), isHook: true, tool: item }
  }

  if (metadata?.kind === 'edit' || metadata?.kind === 'write' || /(?:edit|write|patch|applypatch)/.test(toolName)) {
    return fileChangeDetail(item)
  }

  if (metadata?.protocol === 'mcp' || isMcpTool(item.toolName)) {
    const mcpName = metadata?.mcp?.toolName ?? label
    const serverName = metadata?.mcp?.serverId
    return { key: item.key, verb: 'called', label: serverName ? `${mcpName}:${serverName}` : mcpName, tool: item }
  }

  if (metadata?.protocol === 'web' || toolName === 'webfetch') {
    const isFetch = metadata?.kind === 'browser' || toolName === 'webfetch'
    return {
      key: item.key,
      verb: isFetch ? 'fetched' : 'searched',
      label: isFetch ? webFetchTargetLabel(item, label) : getSearchDetailLabel(item, label, 'web'),
      tool: item,
    }
  }

  if ((path && isMemoryFilePath(path)) || (!commandAction && command && isMemoryReadShellCommand(command))) {
    return {
      key: item.key,
      verb: 'explored',
      label: 'memory',
      isMemoryRead: true,
      tool: item,
    }
  }

  if (!commandAction && command && isShellSedCommand(command)) {
    return { key: item.key, verb: 'ran', label: command, tool: item }
  }

  const kind = commandAction
    ? metadata?.kind
    : metadata?.kind === 'read' || metadata?.kind === 'ls' || metadata?.kind === 'grep' || metadata?.kind === 'search'
    ? metadata.kind
    : command
      ? shellCommandKind(command)
      : metadata?.kind

  if (kind === 'read') {
    const file = path
      || (commandAction ? '' : fileFromShellReadCommand(command))
      || stripToolLabelPrefix(label, /^read(?:ing)?\s+/i)
    if (isMemoryFilePath(file)) {
      return {
        key: item.key,
        verb: 'explored',
        label: 'memory',
        isMemoryRead: true,
        tool: item,
      }
    }
    if (file) return { key: item.key, verb: 'explored', label: getFileName(file) || file, filePath: file, tool: item }
    if (command) return { key: item.key, verb: 'ran', label: command, tool: item }
    return { key: item.key, verb: 'explored', label: 'file', tool: item }
  }

  if (kind === 'ls') {
    return { key: item.key, verb: 'listed', label: 'files', tool: item }
  }

  if (kind === 'grep' || kind === 'search') {
    const query = commandAction ? commandAction.query ?? '' : searchQueryFromShellCommand(command)
    return {
      key: item.key,
      verb: 'searched',
      label: query ? `for ${query}` : getSearchDetailLabel(item, label, 'workspace'),
      tool: item,
    }
  }

  if (isSkillItem(metadata, item.toolName)) {
    return { key: item.key, verb: 'used', label, tool: item }
  }

  // A tool with no command and no label of its own is a tool call, named after the tool: not "Ran command".
  // A call that arrived with no label is given its tool name as one, which says no more than the name does.
  const unnamed = !command && (
    !meaningfulToolLabel(label)
    || /^ran tool$/iu.test(label.trim())
    || label.trim() === item.toolName
  )
  if (unnamed && item.toolName && metadata?.kind !== 'terminal') {
    return { key: item.key, verb: 'called', label: item.toolName, opensOutput: true, tool: item }
  }

  return { key: item.key, verb: 'ran', label: command || meaningfulToolLabel(label) || 'command', tool: item }
}

function isBrowserHarnessDetail(detail: WorkDetail): boolean {
  return Boolean(detail.tool && getBrowserHarnessPresentationToolName(detail.tool))
}

function isComputerUseDetail(detail: WorkDetail | undefined): boolean {
  return Boolean(detail?.tool && isComputerUseToolItem(detail.tool))
}

function browserTargetIdentity(target: BrowserToolTargetInfo): string | undefined {
  const tabId = target.tabId?.trim()
  if (tabId) return `tab:${tabId}`
  if (target.browserTabId != null) return `browser-tab:${target.browserTabId}`
  if (target.targetId) return `target:${target.targetId}`
  if (target.webContentsId != null) return `web-contents:${target.webContentsId}`
  if (target.id != null) return `id:${target.id}`
  if (target.url) return `url:${target.url}`
  return undefined
}

function uniqueBrowserActivityTarget(model: WorkModel): BrowserToolTargetInfo | undefined {
  const targets = model.details.flatMap((detail) => {
    if (!isBrowserHarnessDetail(detail) || !detail.tool) return []
    const target = getBrowserHarnessTargetFromPayload(getBrowserHarnessPresentationToolName(detail.tool), detail.tool.payload)
    return target ? [target] : []
  })
  if (targets.length === 0) return undefined
  if (targets.length === 1) return targets[0]

  const targetsByIdentity = new Map<string, BrowserToolTargetInfo>()
  for (const target of targets) {
    const identity = browserTargetIdentity(target)
    if (!identity) return undefined
    targetsByIdentity.set(identity, {
      ...targetsByIdentity.get(identity),
      ...target,
    })
  }

  if (targetsByIdentity.size !== 1) return undefined
  return targetsByIdentity.values().next().value
}

function buildWorkModel(items: InterleavedItem[]): WorkModel {
  const tools = items.filter((item): item is ToolItem => item.kind === 'tool' && isToolVisible(item))
  const details: WorkDetail[] = []
  const counts: WorkSummaryCounts = { ...EMPTY_COUNTS }

  for (const tool of tools) {
    if (isSubagentItem(tool.tool, tool.toolName)) continue
    const detail: WorkDetail = {
      ...classifyTool(tool),
      isRunning: tool.status === 'started' || tool.status === 'streaming',
    }
    details.push(detail)
    const isRunning = detail.isRunning === true
    if (isBrowserHarnessDetail(detail)) isRunning ? counts.runningBrowser += 1 : counts.browser += 1
    else if (detail.isHook) isRunning ? counts.runningHooks += 1 : counts.hooks += 1
    else if (detail.verb === 'created') isRunning ? counts.runningCreated += 1 : counts.created += 1
    else if (detail.verb === 'edited') isRunning ? counts.runningEdited += 1 : counts.edited += 1
    else if (detail.verb === 'deleted') isRunning ? counts.runningDeleted += 1 : counts.deleted += 1
    else if (detail.verb === 'explored') isRunning ? counts.runningExploredFiles += 1 : counts.exploredFiles += 1
    else if (detail.verb === 'listed') isRunning ? counts.runningLists += 1 : counts.lists += 1
    else if (detail.verb === 'searched') isRunning ? counts.runningSearches += 1 : counts.searches += 1
    else if (detail.verb === 'ran') isRunning ? counts.runningCommands += 1 : counts.commands += 1
    else if (detail.verb === 'fetched') isRunning ? counts.runningFetched += 1 : counts.fetched += 1
    else if (detail.verb === 'called') isRunning ? counts.runningMcp += 1 : counts.mcp += 1
    else if (detail.verb === 'used') isRunning ? counts.runningSkills += 1 : counts.skills += 1
    else if (detail.verb === 'asked') isRunning ? counts.runningQuestions += 1 : counts.questions += 1
    else isRunning ? counts.runningOther += 1 : counts.other += 1
  }

  return { tools, counts, details }
}

function pushSummaryPart(parts: string[], verb: WorkVerb, count: number, noun: string, pluralValue?: string, active = false) {
  if (count <= 0) return
  const prefix = parts.length === 0 ? sentenceVerb(verb, active) : lowerVerb(verb, active)
  parts.push(`${prefix} ${plural(count, noun, pluralValue)}`)
}

function pushBrowserSummaryPart(parts: string[], details: WorkDetail[], active = false) {
  const count = details.length
  if (count <= 0) return
  const isComputerUse = details.every(isComputerUseDetail)
  if (count === 1 && details[0]?.tool) {
    const tool = details[0].tool
    parts.push(getBrowserHarnessTranscriptTitle(
      getBrowserHarnessPresentationToolName(tool),
      active ? 'started' : tool.status,
      tool.payload,
    ))
    return
  }
  const targets = uniqueNonEmpty(details.map((detail) => (
    detail.tool ? getBrowserHarnessTargetLabel(getBrowserHarnessPresentationToolName(detail.tool), detail.tool.payload) : ''
  )))
  if (targets.length === 1) {
    const prefix = parts.length === 0
      ? active ? 'Interacting' : 'Interacted'
      : active ? 'interacting' : 'interacted'
    parts.push(`${prefix} with ${targets[0]}`)
    return
  }
  if (targets.length > 1) {
    const prefix = parts.length === 0
      ? active ? 'Interacting' : 'Interacted'
      : active ? 'interacting' : 'interacted'
    parts.push(`${prefix} with ${plural(targets.length, isComputerUse ? 'app' : 'site')}`)
    return
  }
  const prefix = parts.length === 0 ? sentenceVerb('used', active) : lowerVerb('used', active)
  parts.push(`${prefix} the ${isComputerUse ? 'computer' : 'browser'}`)
}

function uniqueNonEmpty(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))]
}

function generateWorkSummary(model: WorkModel): string {
  const { counts } = model
  if (model.details.length === 1 && model.details[0].stoppedFileChange) {
    return detailTitle(model.details[0], false)
  }
  if (model.details.length > 0 && model.details.every((detail) => detail.isMemoryRead)) {
    return model.details.some((detail) => detail.isRunning) ? 'Reading memory' : 'Read memory'
  }

  const parts: string[] = []
  pushSummaryPart(parts, 'created', counts.created, 'file')
  pushSummaryPart(parts, 'created', counts.runningCreated, 'file', undefined, true)
  pushSummaryPart(parts, 'edited', counts.edited, 'file')
  pushSummaryPart(parts, 'edited', counts.runningEdited, 'file', undefined, true)
  pushSummaryPart(parts, 'deleted', counts.deleted, 'file')
  pushSummaryPart(parts, 'deleted', counts.runningDeleted, 'file', undefined, true)

  const explored: string[] = []
  if (counts.exploredFiles > 0) explored.push(plural(counts.exploredFiles, 'file'))
  if (counts.searches > 0) explored.push(plural(counts.searches, 'search', 'searches'))
  if (counts.lists > 0) explored.push(plural(counts.lists, 'list'))
  const hasOnlyListExploration =
    counts.exploredFiles === 0 &&
    counts.searches === 0 &&
    counts.runningExploredFiles === 0 &&
    counts.runningSearches === 0 &&
    counts.lists + counts.runningLists > 0

  if (hasOnlyListExploration) {
    parts.push(parts.length === 0
      ? counts.runningLists > 0 ? 'Listing files' : 'Listed files'
      : counts.runningLists > 0 ? 'listing files' : 'listed files')
  } else if (explored.length > 0) {
    const prefix = parts.length === 0 ? sentenceVerb('explored', false) : lowerVerb('explored', false)
    parts.push(`${prefix} ${explored.join(', ')}`)
  }

  if (!hasOnlyListExploration) {
    const runningExplored: string[] = []
    if (counts.runningExploredFiles > 0) runningExplored.push(plural(counts.runningExploredFiles, 'file'))
    if (counts.runningSearches > 0) runningExplored.push(plural(counts.runningSearches, 'search', 'searches'))
    if (counts.runningLists > 0) runningExplored.push(plural(counts.runningLists, 'list'))
    if (runningExplored.length > 0) {
      const prefix = parts.length === 0 ? sentenceVerb('explored', true) : lowerVerb('explored', true)
      parts.push(`${prefix} ${runningExplored.join(', ')}`)
    }
  }

  pushSummaryPart(parts, 'ran', counts.commands, 'command')
  pushSummaryPart(parts, 'ran', counts.runningCommands, 'command', undefined, true)
  pushSummaryPart(parts, 'ran', counts.hooks, 'hook')
  pushSummaryPart(parts, 'ran', counts.runningHooks, 'hook', undefined, true)
  pushSummaryPart(parts, 'asked', counts.questions, 'question')
  pushSummaryPart(parts, 'asked', counts.runningQuestions, 'question', undefined, true)
  pushSummaryPart(parts, 'fetched', counts.fetched, 'page')
  pushSummaryPart(parts, 'fetched', counts.runningFetched, 'page', undefined, true)
  const browserDetails = model.details.filter(isBrowserHarnessDetail)
  pushBrowserSummaryPart(parts, browserDetails.filter((detail) => !detail.isRunning))
  pushBrowserSummaryPart(parts, browserDetails.filter((detail) => detail.isRunning), true)
  pushSummaryPart(parts, 'called', counts.mcp, 'tool')
  pushSummaryPart(parts, 'called', counts.runningMcp, 'tool', undefined, true)
  pushSummaryPart(parts, 'used', counts.skills, 'skill')
  pushSummaryPart(parts, 'used', counts.runningSkills, 'skill', undefined, true)
  pushSummaryPart(parts, 'used', counts.other, 'action')
  pushSummaryPart(parts, 'used', counts.runningOther, 'action', undefined, true)
  return parts.join(', ')
}

function detailPrefix(detail: Pick<WorkDetail, 'verb' | 'prefix'>, active: boolean): string {
  if (detail.prefix) return active ? detail.prefix.active : detail.prefix.settled
  if (detail.verb === 'explored') return active ? 'Reading' : 'Read'
  return sentenceVerb(detail.verb, active)
}

function detailTitle(detail: WorkDetail, active: boolean): string {
  const browserToolName = detail.tool ? getBrowserHarnessPresentationToolName(detail.tool) : undefined
  if (detail.tool && browserToolName) {
    return getBrowserHarnessTranscriptTitle(browserToolName, active ? 'started' : detail.tool.status, detail.tool.payload)
  }

  const label = detail.fileName ?? detail.label
  const deltas = [
    typeof detail.plus === 'number' ? `+${detail.plus}` : null,
    typeof detail.minus === 'number' ? `-${detail.minus}` : null,
  ].filter(Boolean)
  return [detailPrefix(detail, active), label, ...deltas].filter(Boolean).join(' ')
}

function expandedFileChangeTitle(detail: WorkDetail, active = false): string {
  return detailTitle(detail, active)
}

function isFileChangeDetail(detail: WorkDetail | undefined): detail is WorkDetail & { fileName: string } {
  return Boolean(
    detail?.fileName &&
    (detail.verb === 'created' || detail.verb === 'edited' || detail.verb === 'deleted'),
  )
}

function fileChangeDetailHasPanel(detail: WorkDetail): boolean {
  if (!detail.tool) return false

  const { success, streamingOutput } = extractPayload(detail.tool)
  const files = Array.isArray(success.files)
    ? success.files.filter((file): file is Record<string, unknown> => Boolean(file) && typeof file === 'object')
    : []

  if (files.some((file) =>
    Boolean(
      toolContentToString(file.diffString) ||
      toolContentToString(file.diff) ||
      toolContentToString(file.beforeFullFileContent) ||
      toolContentToString(file.afterFullFileContent) ||
      fileContentFromToolContent(file.content),
    ),
  )) {
    return true
  }

  return Boolean(
    fileContentFromToolContent(streamingOutput) ||
    toolContentToString(success.diffString) ||
    toolContentToString(success.diff) ||
    toolContentToString(success.beforeFullFileContent) ||
    toolContentToString(success.afterFullFileContent) ||
    fileContentFromToolContent(success.content),
  )
}

function shouldRenderFileChangeDisclosure(detail: WorkDetail): detail is WorkDetail & { fileName: string } {
  return isFileChangeDetail(detail) && fileChangeDetailHasPanel(detail)
}

function normalizeDisplayText(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase()
}

function hasOnlyRedundantSingleDetail(model: WorkModel, title: string, active: boolean): boolean {
  if (model.details.length !== 1) return false

  const detail = model.details[0]
  if (!detail || detail.verb === 'ran') return false
  if (detail.isMemoryRead) return false
  if (isFileChangeDetail(detail)) {
    return !shouldRenderFileChangeDisclosure(detail) &&
      normalizeDisplayText(detailTitle(detail, active)) === normalizeDisplayText(title)
  }
  if (isBrowserHarnessDetail(detail)) return false
  if (shouldRenderCommandShellDisclosure(detail)) return false
  if (typeof detail.plus === 'number' || typeof detail.minus === 'number') return false

  return normalizeDisplayText(detailTitle(detail, active)) === normalizeDisplayText(title)
}

function isDetailActive(detail: WorkDetail, isActiveBatch: boolean, isLatestDetail: boolean): boolean {
  if (isFileChangeDetail(detail)) return detail.isRunning === true
  return detail.isRunning === true || (isActiveBatch && isLatestDetail)
}

function isDisclosureKey(event: React.KeyboardEvent): boolean {
  return event.key === 'Enter' || event.key === ' '
}

type FileNameLinkMode = 'button' | 'target'

function FileNameLink({
  detail,
  mode = 'button',
}: {
  detail: WorkDetail & { fileName: string }
  mode?: FileNameLinkMode
}) {
  const { openInEditor, workspacePath: hostWorkspacePath } = useToolHostContext()
  const filePath = detail.filePath?.trim()
  const workspacePath = detail.workspacePath ?? hostWorkspacePath

  const content = (
    <>
      <ChatPathIcon path={filePath ?? detail.fileName} className="size-3.5" />
      <span className="truncate">{detail.fileName}</span>
    </>
  )

  if (filePath && openInEditor && mode === 'target') {
    return (
      <span
        data-interleaved-file-link=""
        data-file-path={filePath}
        className={`${FILE_LINK_CLASS_NAME} cursor-pointer`}
        title={`Open ${filePath}`}
      >
        {content}
      </span>
    )
  }

  if (filePath && openInEditor) {
    return (
      <button
        type="button"
        data-interleaved-file-link=""
        data-file-path={filePath}
        className={`${FILE_LINK_CLASS_NAME} cursor-pointer`}
        title={`Open ${filePath}`}
        onClick={(event) => {
          event.stopPropagation()
          void openInEditor(filePath, { workspacePath })
        }}
        onKeyDown={(event) => event.stopPropagation()}
      >
        {content}
      </button>
    )
  }

  return <span data-interleaved-file-link="" className={FILE_LINK_CLASS_NAME}>{content}</span>
}

function filePathFromEventTarget(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null
  const link = target.closest<HTMLElement>('[data-interleaved-file-link]')
  return link?.dataset.filePath?.trim() || null
}

function WorkDetailContent({
  detail,
  active,
  fileNameMode = 'button',
}: {
  detail: WorkDetail
  active: boolean
  fileNameMode?: FileNameLinkMode
}) {
  const prefix = detailPrefix(detail, active)

  if (detail.fileName) {
    return (
      <>
        <span className="shrink-0 text-(--browser-chrome-icon)">{prefix}</span>
        <FileNameLink detail={detail as WorkDetail & { fileName: string }} mode={fileNameMode} />
        {typeof detail.plus === 'number' ? (
          <span className="shrink-0 text-emerald-600 tabular-nums dark:text-emerald-400">+{detail.plus}</span>
        ) : null}
        {typeof detail.minus === 'number' ? (
          <span className="shrink-0 text-red-500 tabular-nums dark:text-red-400">-{detail.minus}</span>
        ) : null}
      </>
    )
  }

  return (
    <>
      <span className="shrink-0 text-(--browser-chrome-icon)">{prefix}</span>
      <span className="flex min-w-0 items-center gap-0.5">
        {detail.filePath ? <ChatPathIcon path={detail.filePath} className="size-3.5" /> : null}
        <span className="truncate text-(--browser-chrome-icon)" title={detail.label}>{detail.label}</span>
      </span>
    </>
  )
}

function WorkDetailRow({
  detail,
  renderTool,
}: {
  detail: WorkDetail
  renderTool?: InterleavedToolRenderer
}) {
  const active = detail.isRunning === true

  if (detail.isMemoryRead && detail.tool) {
    return (
      <MemoryReadDisclosure
        detail={detail}
        active={active}
      />
    )
  }

  if (detail.fileName && detail.tool && renderTool && shouldRenderFileChangeDisclosure(detail)) {
    return (
      <FileChangeDisclosure
        detail={detail}
        active={active}
        renderTool={renderTool}
      />
    )
  }

  if (isBrowserHarnessDetail(detail)) {
    return (
      <BrowserHarnessDisclosure
        detail={detail}
        active={active}
      />
    )
  }

  if (shouldRenderCommandShellDisclosure(detail)) {
    return (
      <CommandShellDisclosure
        detail={detail}
        active={active}
      />
    )
  }

  return (
    <div
      data-streaming-style-part="interleaved-detail-row"
      className="flex min-w-0 items-center gap-1.5 overflow-hidden text-sm leading-6 text-(--browser-chrome-icon)"
    >
      <WorkDetailContent detail={detail} active={active} />
    </div>
  )
}

function memoryReadContentFromTool(item: ToolItem): string {
  const { success, error, streamingOutput } = extractPayload(item)
  const stdout = commandOutputToString(success.stdout ?? error.stdout)
  const stderr = commandOutputToString(success.stderr ?? error.stderr)
  const candidates = [
    streamingOutput ||
    fileContentFromToolContent(success.content) ||
    toolContentToString(success.output) ||
    toolContentToString(success.text) ||
    toolContentToString(success.message),
    fileContentFromToolContent(error.content),
    toolContentToString(error.output),
    toolContentToString(error.text),
    toolContentToString(error.message),
    stdout,
    stderr,
  ]
  return candidates.find((candidate) => candidate.trim().length > 0) ?? ''
}

function shouldRenderCommandShellDisclosure(detail: WorkDetail): boolean {
  if (!detail.tool || detail.isMemoryRead) return false
  if (detail.verb === 'ran' || detail.opensOutput) return true
  if (detail.verb === 'explored' || detail.verb === 'listed' || detail.verb === 'searched') {
    return Boolean(commandFromTool(detail.tool))
  }
  return false
}

function getDirectCommandShellDetail(model: WorkModel): WorkDetail | null {
  if (model.details.length !== 1) return null
  const detail = model.details[0]
  return detail && shouldRenderCommandShellDisclosure(detail) ? detail : null
}

function getDirectFileChangeDetail(model: WorkModel): (WorkDetail & { fileName: string }) | null {
  if (model.details.length !== 1) return null
  const detail = model.details[0]
  return detail && shouldRenderFileChangeDisclosure(detail) ? detail : null
}

function shouldAutoShowInterleavedContent(_options: {
  isActive: boolean
  compactActiveFileChange: boolean
  hasDirectCommandShellDetail: boolean
}): boolean {
  // Codex-style default: tool/explore activity collapses to a header
  // ("Reading memory", "Ran …") and the sub-event detail stays hidden until the
  // user expands it — rather than auto-streaming the detail open while active.
  return false
}

function FileChangePanel({
  detail,
  active,
  renderTool,
  flush = false,
}: {
  detail: WorkDetail
  active: boolean
  renderTool: InterleavedToolRenderer
  flush?: boolean
}) {
  const renderedTool = detail.tool
    ? renderTool(detail.tool, active, { nestedInSharedHeading: true })
    : null

  if (!renderedTool) return null

  return (
    <div
      data-streaming-style-part="interleaved-file-change-card"
      className={clsx(!flush && 'mt-1')}
    >
      {renderedTool}
    </div>
  )
}

function FileChangeDisclosure({
  detail,
  active,
  renderTool,
}: {
  detail: WorkDetail
  active: boolean
  renderTool: InterleavedToolRenderer
}) {
  const [open, setOpen] = React.useState(false)
  const virtualRowGeometry = React.useContext(ChatVirtualRowGeometryContext)
  const { openInEditor, workspacePath: hostWorkspacePath } = useToolHostContext()
  const workspacePath = detail.workspacePath ?? hostWorkspacePath
  const expandedTitle = expandedFileChangeTitle(detail, active)
  const openDisclosure = React.useCallback(() => {
    virtualRowGeometry?.beginDisclosureTransition()
    setOpen(true)
  }, [virtualRowGeometry])
  const toggleDisclosure = React.useCallback(() => {
    virtualRowGeometry?.beginDisclosureTransition()
    setOpen((prev) => !prev)
  }, [virtualRowGeometry])
  const handleCollapsedClick = React.useCallback((event: React.MouseEvent) => {
    const filePath = filePathFromEventTarget(event.target)
    if (filePath && openInEditor) {
      event.preventDefault()
      event.stopPropagation()
      void openInEditor(filePath, { workspacePath })
      return
    }

    openDisclosure()
  }, [openDisclosure, openInEditor, workspacePath])
  const handleDisclosureKeyDown = React.useCallback((event: React.KeyboardEvent) => {
    if (!isDisclosureKey(event)) return
    event.preventDefault()
    openDisclosure()
  }, [openDisclosure])

  if (!open) {
    return (
      <button
        type="button"
        data-streaming-style-part="interleaved-file-change-title"
        aria-expanded={false}
        className="group/file-change-row flex w-full min-w-0 cursor-pointer cursor-interaction items-center gap-1.5 overflow-hidden text-left text-sm leading-6 text-(--browser-chrome-icon) transition-colors hover:text-(--chat-message-text) focus-visible:outline-none"
        onClick={handleCollapsedClick}
        onKeyDown={handleDisclosureKeyDown}
      >
        <WorkDetailContent detail={detail} active={active} fileNameMode="target" />
        <ChevronRight
          className="size-3.5 shrink-0 text-current opacity-0 transition-opacity group-hover/file-change-row:opacity-70"
          strokeWidth={1.8}
        />
      </button>
    )
  }

  return (
    <div data-streaming-style-part="interleaved-file-change-row" className="min-w-0">
      <button
        type="button"
        data-streaming-style-part="interleaved-file-change-title"
        aria-expanded={open}
        className="group/file-change-row flex w-full min-w-0 cursor-pointer cursor-interaction items-center gap-1.5 overflow-hidden text-left text-sm leading-6 text-(--browser-chrome-icon) transition-colors hover:text-(--chat-message-text) focus-visible:outline-none"
        onClick={toggleDisclosure}
      >
        <span
          className="flex min-w-0 items-center gap-1.5 overflow-hidden"
          style={active ? shimmerTextStyles : undefined}
          title={expandedTitle}
        >
          <WorkDetailContent detail={detail} active={active} fileNameMode="target" />
        </span>
        <ChevronRight
          className={`size-3.5 shrink-0 text-current opacity-70 transition-transform ${open ? 'rotate-90' : ''}`}
          strokeWidth={1.8}
        />
      </button>

      {open ? (
        <FileChangePanel detail={detail} active={active} renderTool={renderTool} />
      ) : null}
    </div>
  )
}

function BrowserHarnessDisclosure({ detail, active }: { detail: WorkDetail; active: boolean }) {
  const [open, setOpen] = React.useState(false)
  const [copied, setCopied] = React.useState(false)
  const virtualRowGeometry = React.useContext(ChatVirtualRowGeometryContext)
  const tool = detail.tool
  const browserToolName = tool ? getBrowserHarnessPresentationToolName(tool) : undefined
  const payload = React.useMemo(
    () => tool ? browserHarnessPayloadView(tool) : {
      toolName: 'browser_harness',
      code: undefined,
      visibleJson: stringifyBrowserHarnessJson({ label: detail.label }),
      copyText: stringifyBrowserHarnessJson({ label: detail.label }),
      hasError: false,
      summary: [],
    },
    [detail.label, tool],
  )
  const title = tool ? getBrowserHarnessTranscriptTitle(browserToolName, tool.status, tool.payload) : detailTitle(detail, active)
  const target = tool ? getBrowserHarnessTargetFromPayload(browserToolName, tool.payload) : undefined
  const statusText = active
    ? 'Running'
    : payload.hasError
      ? 'Failed'
      : tool?.status === 'skipped'
        ? 'Skipped'
        : 'Success'

  const copyPayload = React.useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    void navigator.clipboard?.writeText(payload.copyText).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1200)
    }).catch(() => {})
  }, [payload.copyText])

  return (
    <div data-streaming-style-part="interleaved-browser-harness-row" className="min-w-0">
      <button
        type="button"
        data-streaming-style-part="interleaved-browser-harness-title"
        aria-expanded={open}
        className="group/browser-harness-row flex w-full min-w-0 cursor-pointer cursor-interaction items-center gap-1 overflow-hidden text-left text-sm leading-6 text-(--browser-chrome-icon) transition-colors hover:text-(--chat-message-text) focus-visible:outline-none"
        onClick={() => {
          virtualRowGeometry?.beginDisclosureTransition()
          setOpen((prev) => !prev)
        }}
      >
        <BrowserActivityIcon target={target} className="size-3.5 shrink-0 text-current opacity-75" computerUse={isComputerUseDetail(detail)} />
        <span
          className="min-w-0 truncate"
          style={active ? shimmerTextStyles : undefined}
          title={title}
        >
          {title}
        </span>
        <ChevronRight
          className={`size-3.5 shrink-0 text-current opacity-70 transition-transform ${open ? 'rotate-90' : ''}`}
          strokeWidth={1.8}
        />
      </button>

      {open && (
        <div
          data-streaming-style-part="interleaved-browser-harness-payload"
          className="relative mt-1 overflow-hidden rounded-lg bg-neutral-100 px-3 pb-8 pt-2 text-neutral-600 dark:bg-neutral-800/80 dark:text-neutral-300"
        >
          <div className="mb-3 flex items-center justify-between gap-2 text-sm leading-5">
            <span>{payload.toolName}</span>
            <button
              type="button"
              aria-label="Copy browser harness payload"
              className="inline-flex size-6 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-black/5 hover:text-neutral-800 focus-visible:outline-none dark:text-neutral-400 dark:hover:bg-white/10 dark:hover:text-neutral-100"
              onClick={copyPayload}
            >
              {copied ? <Check className="size-3.5" strokeWidth={1.8} /> : <Copy className="size-3.5" strokeWidth={1.8} />}
            </button>
          </div>

          {payload.code ? (
            <div className="mb-3">
              <div className="mb-1 text-xs uppercase text-neutral-500 dark:text-neutral-400">JavaScript</div>
              <pre className="m-0 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md bg-white/70 p-2 font-mono text-[13px] leading-5 text-neutral-900 dark:bg-black/20 dark:text-neutral-100">{payload.code}</pre>
            </div>
          ) : null}

          {payload.summary.length > 0 ? (
            <div className="mb-3 space-y-1 text-sm leading-5">
              {payload.summary.map((line) => (
                <div key={line} className="truncate text-neutral-600 dark:text-neutral-300" title={line}>
                  {line}
                </div>
              ))}
            </div>
          ) : null}

          <div className="mb-1 text-xs uppercase text-neutral-500 dark:text-neutral-400">Payload</div>
          <CappedPre
            text={payload.visibleJson}
            className="m-0 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md bg-white/70 p-2 font-mono text-[13px] leading-5 text-neutral-900 dark:bg-black/20 dark:text-neutral-100"
          />
          <div
            data-streaming-style-part="interleaved-browser-harness-status"
            className="absolute bottom-2 right-3 text-sm leading-5 text-neutral-500 dark:text-neutral-400"
          >
            {statusText}
          </div>
        </div>
      )}
    </div>
  )
}

function MemoryReadDisclosure({ detail, active }: { detail: WorkDetail; active: boolean }) {
  const [open, setOpen] = React.useState(false)
  const virtualRowGeometry = React.useContext(ChatVirtualRowGeometryContext)
  const content = React.useMemo(
    () => detail.tool ? memoryReadContentFromTool(detail.tool) : '',
    [detail.tool],
  )

  return (
    <div data-streaming-style-part="interleaved-memory-row" className="min-w-0">
      <button
        type="button"
        data-streaming-style-part="interleaved-memory-title"
        aria-expanded={open}
        className="group/memory-row flex w-full min-w-0 cursor-pointer cursor-interaction items-center gap-1 overflow-hidden text-left text-sm leading-6 text-(--browser-chrome-icon) transition-colors hover:text-(--chat-message-text) focus-visible:outline-none"
        onClick={() => {
          virtualRowGeometry?.beginDisclosureTransition()
          setOpen((prev) => !prev)
        }}
      >
        <span
          className="min-w-0 truncate"
          style={active ? shimmerTextStyles : undefined}
          title="Read memory"
        >
          Read memory
        </span>
        <ChevronRight
          className={`size-3.5 shrink-0 text-current opacity-70 transition-transform ${open ? 'rotate-90' : ''}`}
          strokeWidth={1.8}
        />
      </button>

      {open && (
        <div
          data-streaming-style-part="interleaved-memory-content"
          className="mt-1 overflow-hidden rounded-lg bg-neutral-100 px-3 py-2 text-neutral-600 dark:bg-neutral-800/80 dark:text-neutral-300"
        >
          <pre className="m-0 max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-[13px] leading-5 text-neutral-900 dark:text-neutral-100">{content || 'No content'}</pre>
        </div>
      )}
    </div>
  )
}

/**
 * The Claude mark (same glyph as subagent rows) sized like the lucide
 * activity icons; the interleaved row passes lucide-only props such as
 * strokeWidth, which the mark ignores.
 */
function AskedQuestionIcon({ className }: { className?: string; strokeWidth?: number }) {
  return <Claude size={14} className={className} />
}

/** A hook, drawn like the lucide activity icons beside it (the lucide release Radius bundles has none). */
function HookIcon({ className, strokeWidth = 2 }: { className?: string; strokeWidth?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      data-activity-icon="hook"
    >
      <circle cx="16" cy="4" r="2" />
      <path d="M16 6v9a5 5 0 0 1-10 0v-3l3 3" />
    </svg>
  )
}

function activityIconForDetail(detail: WorkDetail) {
  if (detail.isMemoryRead) return BookOpenText
  if (detail.isHook) return HookIcon
  if (isBrowserHarnessDetail(detail)) return Globe
  if (detail.verb === 'asked') return AskedQuestionIcon
  if (detail.tool?.tool?.protocol === 'mcp' || isMcpTool(detail.tool?.toolName)) return Layers
  if (detail.verb === 'created' || detail.verb === 'edited' || detail.verb === 'deleted') return PencilLine
  if (detail.verb === 'fetched') return Globe
  if (detail.verb === 'searched') return detail.tool?.tool?.protocol === 'web' ? Globe : Search
  return SquareTerminal
}

function hasOnlyMemoryReads(model: WorkModel): boolean {
  return model.details.length > 0 && model.details.every((detail) => detail.isMemoryRead)
}

function activityIconForWorkModel(model: WorkModel, latestDetail: WorkDetail | undefined, isActive: boolean) {
  if (isActive && latestDetail) return activityIconForDetail(latestDetail)
  if (hasOnlyMemoryReads(model)) return BookOpenText

  const hasFileChanges = model.counts.created + model.counts.edited + model.counts.deleted > 0
  const hasRunningFileChanges = model.counts.runningCreated + model.counts.runningEdited + model.counts.runningDeleted > 0
  if (hasFileChanges || hasRunningFileChanges) return PencilLine

  const hasFetches = model.counts.fetched + model.counts.runningFetched > 0
  if (hasFetches) return Globe

  const hasSearches = model.counts.searches + model.counts.runningSearches > 0
  if (hasSearches) {
    const hasWebSearches = model.details.some((detail) => detail.verb === 'searched' && detail.tool?.tool?.protocol === 'web')
    return hasWebSearches ? Globe : Search
  }

  const hasLists = model.counts.lists + model.counts.runningLists > 0
  if (hasLists) return ListTree

  // Hooks lead the summary ("Ran 4 hooks, called 1 tool") unless the model also ran commands of its own.
  const hasHooks = model.counts.hooks + model.counts.runningHooks > 0
  const hasCommands = model.counts.commands + model.counts.runningCommands > 0
  if (hasHooks && !hasCommands) return HookIcon

  const hasMcpCalls = model.counts.mcp + model.counts.runningMcp > 0
  if (hasMcpCalls) return Layers

  const hasQuestions = model.counts.questions + model.counts.runningQuestions > 0
  if (hasQuestions) return AskedQuestionIcon

  return SquareTerminal
}

function commandOutputFromTool(item: ToolItem): {
  command: string
  output: string
  exitCode?: number
  hasError: boolean
} {
  const { args, success, error, streamingOutput } = extractPayload(item)
  const command = commandFromTool(item)
    || (isHookItem(item) ? hookTitle(item) : meaningfulToolLabel(String(args.command ?? args.cmd ?? item.label ?? '')))
    // A tool that is not a shell has no command to show: its panel is headed by its name.
    || (item.tool?.kind !== 'terminal' ? item.toolName : '')
    || 'command'
  const stdout = commandOutputToString(success.stdout ?? error.stdout)
  const stderr = commandOutputToString(success.stderr ?? error.stderr)
  const content = commandOutputToString(success.content ?? error.content ?? success.text ?? error.message)
  const output = stdout || stderr || content || commandOutputToString(streamingOutput)
  const successExitCode = typeof success.exitCode === 'number' ? success.exitCode : undefined
  const errorExitCode = typeof error.exitCode === 'number' ? error.exitCode : undefined
  const exitCode = successExitCode ?? errorExitCode

  return {
    command,
    output,
    exitCode,
    hasError: Boolean(Object.keys(error).length) || (typeof exitCode === 'number' && exitCode !== 0),
  }
}

function CommandShellDisclosure({ detail, active }: { detail: WorkDetail; active: boolean }) {
  const [open, setOpen] = React.useState(false)
  const virtualRowGeometry = React.useContext(ChatVirtualRowGeometryContext)
  const tool = detail.tool
  const commandInfo = React.useMemo(
    () => tool ? commandOutputFromTool(tool) : { command: detail.label, output: '', exitCode: undefined, hasError: false },
    [detail.label, tool],
  )
  const verb = detailPrefix(detail, active)
  const title = detail.verb === 'ran'
    ? `${verb} ${commandInfo.command || detail.label}`.trim()
    : detailTitle(detail, active)

  return (
    <div data-streaming-style-part="interleaved-command-row" className="min-w-0">
      <button
        type="button"
        data-streaming-style-part="interleaved-command-title"
        aria-expanded={open}
        className="group/command-row flex w-full min-w-0 cursor-pointer cursor-interaction items-center gap-1 overflow-hidden text-left text-sm leading-6 text-(--browser-chrome-icon) transition-colors hover:text-(--chat-message-text) focus-visible:outline-none"
        onClick={() => {
          virtualRowGeometry?.beginDisclosureTransition()
          setOpen((prev) => !prev)
        }}
      >
        <span
          className="min-w-0 truncate"
          style={active ? shimmerTextStyles : undefined}
          title={title}
        >
          {title}
        </span>
        <ChevronRight
          className={`size-3.5 shrink-0 text-current opacity-70 transition-transform ${open ? 'rotate-90' : ''}`}
          strokeWidth={1.8}
        />
      </button>

      {open && (
        <CommandShellPanel detail={detail} active={active} commandInfo={commandInfo} />
      )}
    </div>
  )
}

function CommandShellPanel({
  detail,
  active,
  commandInfo: providedCommandInfo,
  flush = false,
}: {
  detail: WorkDetail
  active: boolean
  commandInfo?: ReturnType<typeof commandOutputFromTool>
  flush?: boolean
}) {
  const [copied, setCopied] = React.useState(false)
  const tool = detail.tool
  const commandInfo = React.useMemo(
    () => providedCommandInfo ?? (tool ? commandOutputFromTool(tool) : { command: detail.label, output: '', exitCode: undefined, hasError: false }),
    [detail.label, providedCommandInfo, tool],
  )
  const panel = detail.panel
  const shellOutput = commandInfo.output.trim() ? commandInfo.output : 'No output'
  const shellText = panel ? panel.text : `$ ${commandInfo.command || detail.label}\n\n${shellOutput}`
  const copyText = panel ? panel.text : [`$ ${commandInfo.command || detail.label}`, commandInfo.output].filter(Boolean).join('\n')
  const statusText = panel
    ? panel.status
    : active
      ? 'Running'
      : typeof commandInfo.exitCode === 'number'
        ? commandInfo.exitCode === 0 ? 'Success' : `Exit code ${commandInfo.exitCode}`
        : commandInfo.hasError ? 'Failed' : 'Success'

  const copyCommandOutput = React.useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    void navigator.clipboard?.writeText(copyText).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1200)
    }).catch(() => {})
  }, [copyText])

  return (
    <div
      data-streaming-style-part="interleaved-command-shell"
      className={clsx(
        'relative overflow-hidden rounded-lg bg-neutral-100 px-3 pb-8 pt-2 text-neutral-600 dark:bg-neutral-800/80 dark:text-neutral-300',
        !flush && 'mt-1',
      )}
    >
      <div className="mb-3 flex items-center justify-between gap-2 text-sm leading-5">
        <span>{panel ? panel.title : 'Shell'}</span>
        <button
          type="button"
          aria-label="Copy command output"
          className="inline-flex size-6 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-black/5 hover:text-neutral-800 focus-visible:outline-none dark:text-neutral-400 dark:hover:bg-white/10 dark:hover:text-neutral-100"
          onClick={copyCommandOutput}
        >
          {copied ? <Check className="size-3.5" strokeWidth={1.8} /> : <Copy className="size-3.5" strokeWidth={1.8} />}
        </button>
      </div>
      <pre className="m-0 whitespace-pre-wrap break-words font-mono text-[13px] leading-5 text-neutral-900 dark:text-neutral-100">{shellText}</pre>
      {tool && <CommandOutputArchive payload={tool.payload} />}
      <div
        data-streaming-style-part="interleaved-command-status"
        className="absolute bottom-2 right-3 text-sm leading-5 text-neutral-500 dark:text-neutral-400"
      >
        {statusText}
      </div>
    </div>
  )
}

export interface SharedInterleavedExploreViewProps {
  item: InterleavedExploreItem
  isStreaming: boolean
  renderTool?: InterleavedToolRenderer
}

export function SharedInterleavedExploreView({
  item,
  isStreaming,
  renderTool,
}: SharedInterleavedExploreViewProps) {
  const { items, isActive: itemIsActive, startedAtMs, completedAtMs } = item
  const isActive = itemIsActive && isStreaming
  const [userOpenOverride, setUserOpenOverride] = React.useState<boolean | null>(null)
  const { openInEditor, workspacePath: hostWorkspacePath, preloadBrowserActivityIcons } = useToolHostContext()
  const virtualRowGeometry = React.useContext(ChatVirtualRowGeometryContext)

  const prevActiveRef = React.useRef(false)
  React.useEffect(() => {
    if (isActive && !prevActiveRef.current) setUserOpenOverride(null)
    prevActiveRef.current = isActive
  }, [isActive])

  const hasTools = React.useMemo(() => items.some((i) => i.kind === 'tool'), [items])
  const hasNonEmptyThinking = React.useMemo(
    () => items.some((i) => i.kind === 'thinking-segment' && i.text && i.text.trim() !== ''),
    [items],
  )
  const workModel = React.useMemo(() => buildWorkModel(items), [items])
  React.useEffect(() => {
    if (!preloadBrowserActivityIcons) return
    const targets = workModel.details.flatMap((detail) => {
      if (!detail.tool || !isBrowserHarnessDetail(detail)) return []
      const target = getBrowserHarnessTargetFromPayload(getBrowserHarnessPresentationToolName(detail.tool), detail.tool.payload)
      return target ? [target] : []
    })
    if (targets.length > 0) preloadBrowserActivityIcons(targets)
  }, [preloadBrowserActivityIcons, workModel])
  const taskDescription = React.useMemo(() => extractTaskDescription(items), [items])
  const toolSummary = React.useMemo(() => generateWorkSummary(workModel), [workModel])

  const summary = React.useMemo(() => {
    return toolSummary || taskDescription || ''
  }, [taskDescription, toolSummary])
  const latestDetail = workModel.details.length > 0
    ? fileChangeSummaryDetail(workModel.details[workModel.details.length - 1])
    : undefined
  const workspacePath = latestDetail?.workspacePath ?? hostWorkspacePath
  const singleFileChangeDetail = workModel.details.length === 1 && isFileChangeDetail(latestDetail)
    ? latestDetail
    : null
  const fallbackSummaryFilePath = singleFileChangeDetail?.filePath?.trim()

  const durationText = React.useMemo(() => {
    if (hasTools || isActive) return null
    if (startedAtMs && completedAtMs) {
      const durationMs = completedAtMs - startedAtMs
      if (durationMs < 1000) return null
      return `for ${formatDurationShort(durationMs)}`
    }
    return null
  }, [hasTools, isActive, startedAtMs, completedAtMs])

  const titlePrefix = React.useMemo(() => {
    if (hasTools && singleFileChangeDetail) {
      return detailTitle(
        singleFileChangeDetail,
        isDetailActive(singleFileChangeDetail, isActive, true),
      )
    }
    if (hasTools && isActive && latestDetail) {
      if (latestDetail.verb === 'created') return summary
      return detailTitle(latestDetail, isDetailActive(latestDetail, isActive, true))
    }
    if (hasTools) return summary
    if (isActive) return 'Thinking'
    if (startedAtMs && completedAtMs) return getThoughtTitle(completedAtMs - startedAtMs, summary)
    return 'Thought'
  }, [hasTools, singleFileChangeDetail, isActive, latestDetail, startedAtMs, completedAtMs, summary])

  const compactActiveFileChange = isActive && isFileChangeDetail(latestDetail)
  const ActivityIcon = activityIconForWorkModel(workModel, latestDetail, isActive)
  const isBrowserActivity = Boolean(latestDetail && isBrowserHarnessDetail(latestDetail))
  const browserActivityTarget = isBrowserActivity
    ? isComputerUseDetail(latestDetail) && latestDetail?.tool
      ? getBrowserHarnessTargetFromPayload(getBrowserHarnessPresentationToolName(latestDetail.tool), latestDetail.tool.payload)
      : uniqueBrowserActivityTarget(workModel)
    : undefined
  const hasDetailRows = workModel.details.length > 0
  const directCommandShellDetail = getDirectCommandShellDetail(workModel)
  const directFileChangeDetail = getDirectFileChangeDetail(workModel)
  const isExpandable = hasDetailRows && !hasOnlyRedundantSingleDetail(workModel, titlePrefix, isActive)
  const defaultShowContent = shouldAutoShowInterleavedContent({
    isActive,
    compactActiveFileChange,
    hasDirectCommandShellDetail: Boolean(directCommandShellDetail),
  })
  const showContent = isExpandable && (userOpenOverride ?? defaultShowContent)
  const toggleSummary = React.useCallback(() => {
    if (!isExpandable) return
    virtualRowGeometry?.beginDisclosureTransition()
    setUserOpenOverride((currentOverride) => !(currentOverride ?? defaultShowContent))
  }, [defaultShowContent, isExpandable, virtualRowGeometry])
  const handleSummaryClick = React.useCallback((event: React.MouseEvent) => {
    const filePath = filePathFromEventTarget(event.target) || (!isExpandable ? fallbackSummaryFilePath : null)
    if (filePath && openInEditor) {
      event.preventDefault()
      event.stopPropagation()
      void openInEditor(filePath, { workspacePath })
      return
    }

    toggleSummary()
  }, [fallbackSummaryFilePath, isExpandable, openInEditor, toggleSummary, workspacePath])
  const handleSummaryKeyDown = React.useCallback((event: React.KeyboardEvent) => {
    if (!isDisclosureKey(event)) return
    event.preventDefault()
    toggleSummary()
  }, [toggleSummary])

  if (!items.length || (!hasTools && !hasNonEmptyThinking)) return null

  // Reasoning is surfaced ONLY as a generic "Thinking" shimmer while active;
  // the actual reasoning text is never rendered, and the line vanishes once
  // the reasoning completes (no persisted "Thought" trace).
  const thinkingShimmer = (
    <div
      data-streaming-style-part="interleaved-thinking-inline"
      className="inline-flex max-w-full items-center gap-1 text-left text-[15px] leading-6 text-neutral-500 dark:text-neutral-500"
    >
      <span data-streaming-style-part="thinking-shimmer" className="shimmer-text min-w-0 select-none truncate font-normal">
        Thinking
      </span>
    </div>
  )

  // A group whose tools are all still invisible (started, args not yet
  // streamed, nothing classified) has no title and no detail rows — render
  // nothing instead of a bare activity icon flashing beside empty text. The
  // header pops in the moment classification lands; live reasoning in the
  // same group keeps the Thinking shimmer up so the transcript isn't blank
  // while work is happening.
  if (hasTools && !titlePrefix.trim() && !hasDetailRows) {
    return isActive && hasNonEmptyThinking ? thinkingShimmer : null
  }

  if (!hasTools && hasNonEmptyThinking) {
    if (!isActive) return null
    return thinkingShimmer
  }

  const inlineFileChangeTitle = singleFileChangeDetail && !directFileChangeDetail
    ? singleFileChangeDetail
    : compactActiveFileChange
      ? latestDetail
      : null
  const collapsedFileChangeTitleDetail = inlineFileChangeTitle ?? directFileChangeDetail
  const fileChangeTitleDetail = collapsedFileChangeTitleDetail
    ? fileChangeSummaryDetail(collapsedFileChangeTitleDetail)
    : undefined
  const summaryIsInteractive = isExpandable || Boolean(fallbackSummaryFilePath && openInEditor)
  const summaryClassName = clsx(
    'group/collapsed-tool-activity group/summary inline-flex w-fit max-w-full items-center gap-1 self-start text-left leading-5 text-neutral-500 transition-colors focus-visible:outline-none dark:text-neutral-500',
    summaryIsInteractive
      ? 'cursor-pointer cursor-interaction hover:text-neutral-700 dark:hover:text-neutral-200'
      : 'cursor-default',
  )
  const fileChangeTitleIsRunning = fileChangeTitleDetail
    ? isDetailActive(fileChangeTitleDetail, isActive, true)
    : false
  const displayedTitlePrefix = titlePrefix
  const summaryTitleContent = isFileChangeDetail(fileChangeTitleDetail) ? (
    <>
      <span className="shrink-0 text-current">{detailPrefix(fileChangeTitleDetail, fileChangeTitleIsRunning)}</span>
      <FileNameLink detail={fileChangeTitleDetail} mode="target" />
      {typeof fileChangeTitleDetail.plus === 'number' || typeof fileChangeTitleDetail.minus === 'number' ? (
        <RollingDiffStats
          linesAdded={fileChangeTitleDetail.plus ?? 0}
          linesRemoved={fileChangeTitleDetail.minus ?? 0}
        />
      ) : null}
    </>
  ) : (
    <span data-streaming-style-part="interleaved-title" className="min-w-0 truncate font-normal text-current">{displayedTitlePrefix}</span>
  )
  const summaryContent = (
    <>
      {isBrowserActivity ? (
        <BrowserActivityIcon target={browserActivityTarget} className="size-3.5 shrink-0 text-current opacity-75" computerUse={isComputerUseDetail(latestDetail)} />
      ) : (
        <ActivityIcon className="size-3.5 shrink-0 text-current opacity-75" strokeWidth={1.8} />
      )}
      <span
        data-streaming-style-part="interleaved-header"
        className="flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden text-sm leading-5"
        style={isActive && (!fileChangeTitleDetail || fileChangeTitleIsRunning) ? shimmerTextStyles : undefined}
        title={[displayedTitlePrefix, durationText].filter(Boolean).join(' ')}
      >
        {summaryTitleContent}
        {durationText && <span data-streaming-style-part="interleaved-duration" className="ml-1.5 font-normal text-current">{durationText}</span>}
      </span>
      {isExpandable ? (
        <ChevronRight data-streaming-style-part="interleaved-chevron" className={`size-3.5 shrink-0 text-current opacity-0 transition group-hover/summary:opacity-100 ${showContent ? 'rotate-90 opacity-60' : ''}`} strokeWidth={1.8} />
      ) : null}
    </>
  )

  return (
    <div data-streaming-style-part="interleaved-root" className="text-sm">
      {summaryIsInteractive ? (
        <button
          type="button"
          data-streaming-style-part="interleaved-button"
          aria-expanded={isExpandable ? showContent : undefined}
          className={summaryClassName}
          onClick={handleSummaryClick}
          onKeyDown={isExpandable ? handleSummaryKeyDown : undefined}
        >
          {summaryContent}
        </button>
      ) : (
        <div
          data-streaming-style-part="interleaved-button"
          className={summaryClassName}
        >
          {summaryContent}
        </div>
      )}

      <MeasuredDisclosure open={showContent}>
        <div data-streaming-style-part="interleaved-body-wrapper" className="mt-1">
          <div className="space-y-1">
            {directCommandShellDetail ? (
              <CommandShellPanel
                detail={directCommandShellDetail}
                active={directCommandShellDetail.isRunning === true}
                flush
              />
            ) : directFileChangeDetail && renderTool ? (
              <FileChangePanel
                detail={directFileChangeDetail}
                active={directFileChangeDetail.isRunning === true}
                renderTool={renderTool}
                flush
              />
            ) : hasDetailRows ? workModel.details.map((detail) => (
              <WorkDetailRow
                key={detail.key}
                detail={detail}
                renderTool={renderTool}
              />
            )) : null}
          </div>
        </div>
      </MeasuredDisclosure>
    </div>
  )
}

export type SharedStreamingRenderableAgentItem = Extract<
  AgentEventItem,
  { kind: 'thinking' | 'interleaved-explore' }
>

export const __sharedInterleavedExploreViewTest = {
  buildWorkModel,
  browserHarnessPayloadView,
  commandOutputFromTool,
  fileLinkClassName: FILE_LINK_CLASS_NAME,
  activityIconForDetail,
  activityIconForWorkModel,
  generateWorkSummary,
  detailTitle,
  expandedFileChangeTitle,
  getDirectCommandShellDetail,
  getDirectFileChangeDetail,
  hasOnlyRedundantSingleDetail,
  memoryReadContentFromTool,
  shouldRenderFileChangeDisclosure,
  shouldRenderCommandShellDisclosure,
  shouldAutoShowInterleavedContent,
}
