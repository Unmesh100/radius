import { createHash } from 'node:crypto'
import {
  type AgentAssistantEvent,
  type AgentPlanProposal,
  type AgentQuestion,
  type AgentPermissionRequest,
  type ToolKind,
  type ToolMetadata,
} from '@inspector/chat-core'
import * as browserHarnessModule from '@inspector/chat-core/agent/browser-harness'
import type { BrowserToolTargetInfo } from '@inspector/chat-core/agent/browser-harness'
import type { RuntimeAgentCanonicalEventInput } from '@main/lib/agent-runtime/extensions/types.ts'
import type { CodexJsonRpcMessage } from './app-server-client.ts'
import { SWITCH_WORKSPACE_TOOL } from '@main/lib/remote-macs/workspace-tool.ts'

type BrowserHarnessModule = typeof import('@inspector/chat-core/agent/browser-harness')

const { getBrowserHarnessTarget } =
  (Reflect.get(browserHarnessModule, 'default') ?? browserHarnessModule) as BrowserHarnessModule

type CodexFileChangeKind =
  | string
  | {
      type?: string
      content?: string
      unified_diff?: string
      move_path?: string
    }
type CodexFileChange = { path?: string; kind?: CodexFileChangeKind; diff?: string }

type CodexItem = {
  id?: string
  type?: string
  text?: string
  phase?: string | null
  delivery?: string | null
  questions?: unknown
  moderation?: { display?: { mode?: string } | null } | null
  status?: string
  command?: string
  commandActions?: unknown[]
  command_actions?: unknown[]
  cwd?: string
  changes?: CodexFileChange[]
  error?: { message?: string }
  result?: unknown
  aggregated_output?: string
  exit_code?: number
  query?: string
  items?: Array<{ text: string; completed: boolean }>
}

type CodexCommandActionType = 'read' | 'listFiles' | 'search' | 'unknown'
type CodexCommandAction = {
  type: CodexCommandActionType
  command: string
  path?: string
  query?: string
  name?: string
}

/** Native async questions are messages, never permission requests. */
function asyncQuestionsForItem(item: CodexItem): AgentQuestion[] | undefined {
  if (item.delivery !== 'async' || !Array.isArray(item.questions)) return undefined
  const questions: AgentQuestion[] = []
  for (const [index, raw] of item.questions.entries()) {
    if (!raw || typeof raw !== 'object' || typeof raw.title !== 'string' || !raw.title.trim()) return undefined
    if (raw.options != null && (!Array.isArray(raw.options) || raw.options.some((option: unknown) => typeof option !== 'string'))) return undefined
    questions.push({
      question: raw.title,
      answerKey: String(index),
      header: `Question ${index + 1}`,
      options: (raw.options ?? []).map((label: string) => ({ label })),
    })
  }
  return questions.length ? questions : undefined
}

type CodexNotification = CodexJsonRpcMessage & {
  __adapter?: typeof CODEX_BRIDGE_EVENT_SOURCE
  inspector_run_id?: string
}

type CodexMcpToolInfo = { serverId: string; toolName: string }
type CodexMcpToolState = {
  info: CodexMcpToolInfo
  eventToolName: string
  label: string
  args: Record<string, unknown>
  tool: ToolMetadata
}
const DYNAMIC_TOOLS_USING_SELECTED_BROWSER_TARGET = new Set([
  'browser_observe',
  'browser_run',
  'figma_copy_svg',
])

const CODEX_COMPUTER_USE_MCP_SERVERS = new Set([
  'computer-use',
  'cua_repl',
  'unified-computer-use',
])

const CODEX_BRIDGE_EVENT_SOURCE = 'codex-bridge' as const
const CODEX_CITATION_START = '\uE200cite\uE202'
const CODEX_CITATION_END = '\uE201'

type CodexCitationStreamState = {
  open: boolean
  pendingPrefix: string
}

function trailingMarkerPrefix(text: string, marker: string): string {
  const maxLength = Math.min(text.length, marker.length - 1)
  for (let length = maxLength; length > 0; length -= 1) {
    const suffix = text.slice(-length)
    if (marker.startsWith(suffix)) return suffix
  }
  return ''
}

function stripCodexCitationDelta(state: CodexCitationStreamState, delta: string): string {
  let input = `${state.pendingPrefix}${delta}`
  state.pendingPrefix = ''
  let output = ''

  while (input) {
    if (state.open) {
      const endIndex = input.indexOf(CODEX_CITATION_END)
      if (endIndex === -1) return output
      state.open = false
      input = input.slice(endIndex + CODEX_CITATION_END.length)
      continue
    }

    const startIndex = input.indexOf(CODEX_CITATION_START)
    if (startIndex !== -1) {
      output += input.slice(0, startIndex)
      state.open = true
      input = input.slice(startIndex + CODEX_CITATION_START.length)
      continue
    }

    const pendingPrefix = trailingMarkerPrefix(input, CODEX_CITATION_START)
    if (pendingPrefix) {
      state.pendingPrefix = pendingPrefix
      output += input.slice(0, -pendingPrefix.length)
    } else {
      output += input
    }
    return output
  }

  return output
}

function stripCodexCitationBlocks(text: string): string {
  let input = text
  let output = ''

  while (input) {
    const startIndex = input.indexOf(CODEX_CITATION_START)
    if (startIndex === -1) {
      output += input
      break
    }

    output += input.slice(0, startIndex)
    const endIndex = input.indexOf(
      CODEX_CITATION_END,
      startIndex + CODEX_CITATION_START.length,
    )
    if (endIndex === -1) break
    input = input.slice(endIndex + CODEX_CITATION_END.length)
  }

  const pendingPrefix = trailingMarkerPrefix(output, CODEX_CITATION_START)
  return pendingPrefix ? output.slice(0, -pendingPrefix.length) : output
}

// Every ServerNotification method in the pinned app-server protocol snapshot
// (test/codex-bridge/protocol-snapshot/) must be either handled explicitly or
// listed here; test/codex-bridge/protocol-coverage.test.ts enforces this, so
// a codex bump that adds a notification method fails loudly instead of being
// silently dropped. item/* entries listed here still flow through the generic
// item branch first — listing them records that they have no dedicated
// handling, not that they are filtered out.
const IGNORED_CODEX_NOTIFICATION_METHODS = new Set([
  // Account setup and thread attachment metadata do not alter chat items.
  'account/gatewayOAuth/changed',
  'account/login/completed',
  'account/rateLimits/updated',
  'account/updated',
  'app/list/updated',
  'approval/granted',
  'approval/requested',
  'autoApprovalReview/strictReviewRequired',
  'command/exec/outputDelta',
  'configWarning',
  'deprecationNotice',
  'externalAgentConfig/import/completed',
  'externalAgentConfig/import/progress',
  'fs/changed',
  'fuzzyFileSearch/sessionCompleted',
  'fuzzyFileSearch/sessionUpdated',
  'guardianWarning',
  'hook/completed',
  'hook/started',
  'item/autoApprovalReview/completed',
  'item/autoApprovalReview/started',
  'item/commandExecution/terminalInteraction',
  'item/delta',
  'item/fileChange/patchUpdated',
  'item/reasoning/completed',
  'item/reasoning/contentPartDone',
  'item/reasoning/summaryPartDone',
  'mcpServer/event/stream/notification',
  'mcpServer/oauthLogin/completed',
  'mcpServer/startupStatus/updated',
  'model/rerouted',
  'model/safetyBuffering/updated',
  'model/verification',
  'modelProvider/authRecoveryCompleted',
  'modelProvider/authRecoveryStarted',
  'process/exited',
  'process/outputDelta',
  'project/changed',
  'remoteControl/status/changed',
  'serverRequest/resolved',
  'skills/changed',
  'thread/archived',
  'thread/attachment/updated',
  'thread/closed',
  'thread/created',
  'thread/deleted',
  'thread/environment/connected',
  'thread/environment/disconnected',
  'thread/goal/cleared',
  'thread/goal/updated',
  'thread/name/updated',
  // CLI prediction and read/unread state are metadata, not transcript output.
  'thread/prediction/updated',
  'thread/project/updated',
  'thread/queue/changed',
  'thread/readState/changed',
  // Sampling previews belong to the caller of thread/sample.
  'thread/sample/textDelta',
  // Native search results and sidebar sections do not affect the transcript.
  'thread/search/partial',
  'thread/section/changed',
  'thread/realtime/closed',
  'thread/realtime/error',
  'thread/realtime/item/completed',
  'thread/realtime/item/started',
  'thread/realtime/item/transcript/delta',
  'thread/realtime/itemAdded',
  'thread/realtime/outputAudio/delta',
  'thread/realtime/sdp',
  'thread/realtime/started',
  'thread/realtime/transcript/delta',
  'thread/realtime/transcript/done',
  'thread/settings/updated',
  'thread/started',
  'thread/status/changed',
  'thread/unarchived',
  'thread/updated',
  'thread/reverted',
  'turn/failed',
  'turn/moderationMetadata',
  'turn/progress',
  'warning',
  'windows/worldWritableWarning',
  'windowsSandbox/setupCompleted',
])

function stringField(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function recordField(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function browserTargetField(value: unknown): BrowserToolTargetInfo | undefined {
  const record = recordField(value)
  if (!record) return undefined
  const target: BrowserToolTargetInfo = {}
  if (typeof record.tabId === 'string' && record.tabId) target.tabId = record.tabId
  if (typeof record.id === 'number') target.id = record.id
  if (typeof record.webContentsId === 'number') target.webContentsId = record.webContentsId
  if (typeof record.targetId === 'string' && record.targetId) target.targetId = record.targetId
  if (typeof record.browserTabId === 'string' || record.browserTabId === null) {
    target.browserTabId = record.browserTabId
  } else if (typeof record.browserTabId === 'number' && Number.isFinite(record.browserTabId)) {
    target.browserTabId = String(record.browserTabId)
  }
  for (const key of ['applicationId', 'applicationName', 'url', 'title', 'favicon', 'host', 'label'] as const) {
    if (typeof record[key] === 'string' && record[key]) target[key] = record[key]
  }
  return Object.keys(target).length > 0 ? target : undefined
}

function isCodexComputerUseMcp(info: CodexMcpToolInfo): boolean {
  return CODEX_COMPUTER_USE_MCP_SERVERS.has(info.serverId.trim().toLowerCase())
}

function isJavaScriptIdentifierCharacter(char: string | undefined): boolean {
  if (!char) return false
  const code = char.charCodeAt(0)
  return (code >= 48 && code <= 57)
    || (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || char === '_'
    || char === '$'
}

function hasCuaCall(code: string, method: string): boolean {
  const callee = `cua.${method}`
  let searchFrom = 0
  while (searchFrom < code.length) {
    const start = code.indexOf(callee, searchFrom)
    if (start < 0) return false
    searchFrom = start + callee.length
    if (isJavaScriptIdentifierCharacter(code[start - 1])) continue

    let index = searchFrom
    while (index < code.length && /\s/.test(code[index])) index += 1
    if (code[index] === '(') return true
  }
  return false
}

function isBroadComputerUseDiscovery(code: string): boolean {
  return hasCuaCall(code, 'getState')
    || hasCuaCall(code, 'listApps')
    || hasCuaCall(code, 'listBrowsers')
}

function computerUseLabel(args: Record<string, unknown>, completed: boolean): string {
  const title = cleanedString(args.title)?.replace(/\s+/g, ' ')
  if (title) return title.length <= 80 ? title : `${title.slice(0, 79)}…`
  return completed ? 'Used the computer' : 'Using the computer'
}

function mergedBrowserTargetFields(...values: unknown[]): BrowserToolTargetInfo | undefined {
  const merged = values.reduce<BrowserToolTargetInfo>((target, value) => ({
    ...target,
    ...browserTargetField(value),
  }), {})
  return Object.keys(merged).length > 0 ? merged : undefined
}

function browserTargetFromDynamicToolDetails(value: unknown): BrowserToolTargetInfo | undefined {
  const details = recordField(value)
  if (!details) return undefined
  const directTarget = mergedBrowserTargetFields(details.claimed, details.target, details.tab)
  if (directTarget) return directTarget

  const observation = recordField(details.observation)
  const observationTarget = browserTargetField(observation?.tab)
    ?? browserTargetField(observation)
    ?? browserTargetField(observation?.dom)
    ?? browserTargetField(details.dom)
  if (observationTarget) return observationTarget

  const opened = Array.isArray(details.opened) ? details.opened : []
  const openedTarget = browserTargetField(opened[0])
  if (openedTarget) return openedTarget

  const targetDelta = recordField(details.targetDelta)
  const changed = Array.isArray(targetDelta?.changed) ? targetDelta.changed : []
  return browserTargetField(changed[0])
}

function browserTargetFromDynamicToolArgs(
  toolName: string,
  args: Record<string, unknown>,
): BrowserToolTargetInfo | undefined {
  const explicitTarget = browserTargetField(args.browserTarget) ?? browserTargetField(args.target)
  if (explicitTarget) return explicitTarget
  const normalizedToolName = toolName.toLowerCase()
  const url = typeof args.url === 'string' && args.url ? args.url : undefined
  if (normalizedToolName === 'browser_claim_tab') {
    return browserTargetField({
      tabId: args.tabId,
      browserTabId: args.browserTabId,
      targetId: args.targetId,
      url,
    })
  }
  return url && normalizedToolName === 'browser_navigate' ? { url } : undefined
}

function cleanedString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function parseDelimitedMcpName(raw: string, delimiter: string): CodexMcpToolInfo | null {
  const parts = raw.split(delimiter).filter(Boolean)
  if (parts.length >= 3 && parts[0].toLowerCase() === 'mcp') {
    return { serverId: parts[1], toolName: parts.slice(2).join('_') }
  }
  if (parts.length >= 2 && parts[0].toLowerCase() !== 'mcp') {
    return { serverId: parts[0], toolName: parts.slice(1).join('_') }
  }
  return null
}

function resolveCodexMcpToolIdentity(rawServer: unknown, rawTool: unknown): CodexMcpToolInfo {
  const tool = cleanedString(rawTool)
  if (tool) {
    if (tool.includes('__')) {
      const parsed = parseDelimitedMcpName(tool, '__')
      if (parsed) return parsed
    }
    if (tool.includes('::')) {
      const parsed = parseDelimitedMcpName(tool, '::')
      if (parsed) return parsed
    }
  }
  return {
    serverId: cleanedString(rawServer) ?? 'MCP',
    toolName: tool ?? 'tool_call',
  }
}

function buildCodexMcpToolMetadata(
  info: CodexMcpToolInfo,
  browserTarget?: BrowserToolTargetInfo,
): ToolMetadata {
  if (isCodexComputerUseMcp(info)) {
    return {
      kind: 'browser',
      protocol: 'mcp',
      isExploreLike: true,
      mcp: info,
      browser: {
        action: 'computer_use',
        ...(browserTarget ? { target: browserTarget } : {}),
      },
    }
  }
  return {
    kind: 'unknown',
    protocol: 'mcp',
    isExploreLike: true,
    mcp: info,
  }
}

function basenameFromPath(value: string): string {
  return value.split('/').filter(Boolean).pop() || value
}

function normalizedCommandActions(item: CodexItem): CodexCommandAction[] {
  const values = Array.isArray(item.commandActions)
    ? item.commandActions
    : Array.isArray(item.command_actions)
      ? item.command_actions
      : []
  return values.flatMap((value): CodexCommandAction[] => {
    const action = recordField(value)
    const type = cleanedString(action?.type)
    if (type !== 'read' && type !== 'listFiles' && type !== 'search' && type !== 'unknown') return []
    const command = cleanedString(action?.command) ?? item.command ?? ''
    return [{
      type,
      command,
      ...(cleanedString(action?.path) ? { path: cleanedString(action?.path) ?? undefined } : {}),
      ...(cleanedString(action?.query) ? { query: cleanedString(action?.query) ?? undefined } : {}),
      ...(cleanedString(action?.name) ? { name: cleanedString(action?.name) ?? undefined } : {}),
    }]
  })
}

function fallbackCommandAction(command: string | undefined): CodexCommandAction {
  return { type: 'unknown', command: command ?? '' }
}

function commandActionToolId(itemId: string, index: number, count: number): string {
  return count > 1 ? `${itemId}:${index}` : itemId
}

function commandActionArgs(action: CodexCommandAction, cwd: string | undefined): Record<string, unknown> {
  return {
    command: action.command,
    cwd,
    ...(action.path ? { path: action.path } : {}),
    ...(action.query ? { query: action.query } : {}),
    ...(action.name ? { name: action.name } : {}),
  }
}

function commandActionToolMetadata(action: CodexCommandAction): ToolMetadata {
  const kind: ToolKind = action.type === 'read'
    ? 'read'
    : action.type === 'listFiles'
      ? 'ls'
      : action.type === 'search'
        ? 'grep'
        : 'terminal'
  return {
    kind,
    protocol: 'bash',
    isExploreLike: kind === 'read' || kind === 'ls' || kind === 'grep',
    ...(action.command ? { command: action.command } : {}),
    commandAction: {
      type: action.type,
      ...(action.path ? { path: action.path } : {}),
      ...(action.query ? { query: action.query } : {}),
      ...(action.name ? { name: action.name } : {}),
    },
  }
}

function commandActionLabel(action: CodexCommandAction, completed: boolean): string {
  switch (action.type) {
    case 'read': {
      const target = action.name || (action.path ? basenameFromPath(action.path) : '')
      return target ? `${completed ? 'Read' : 'Reading'} ${target}` : completed ? 'Read file' : 'Reading file'
    }
    case 'listFiles':
      return completed ? 'Listed files' : 'Listing files'
    case 'search': {
      if (!action.query) return completed ? 'Searched files' : 'Searching files'
      const query = action.query.length > 32 ? `${action.query.slice(0, 29)}...` : action.query
      return completed ? `Searched for "${query}"` : `Searching for ${query}`
    }
    case 'unknown': {
      const command = action.command.trim()
      const truncated = command.length > 72 ? `${command.slice(0, 69)}...` : command
      return `${completed ? 'Ran' : 'Running'} ${truncated || 'command'}`
    }
  }
}

function summarizeDiff(diff?: string): { additions: number; deletions: number } {
  if (!diff) return { additions: 0, deletions: 0 }
  let additions = 0
  let deletions = 0
  for (const line of diff.split('\n')) {
    if (!line || line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) continue
    if (line.startsWith('+')) additions += 1
    if (line.startsWith('-')) deletions += 1
  }
  return { additions, deletions }
}

function isUnifiedPatch(diff?: string): boolean {
  return Boolean(diff?.trim() && /(^diff --git)|(^--- )|(^@@ )/m.test(diff))
}

function countContentLines(content?: string): number {
  if (!content) return 0
  return content.endsWith('\n') ? content.slice(0, -1).split('\n').length : content.split('\n').length
}

function codexFileChangeKind(change: CodexFileChange): 'add' | 'modify' | 'delete' {
  const rawKind = typeof change.kind === 'string' ? change.kind : change.kind?.type
  if (rawKind === 'add' || rawKind === 'delete') return rawKind
  return 'modify'
}

function patchContentLines(content: string): string[] {
  const normalized = content.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  return lines.at(-1) === '' ? lines.slice(0, -1) : lines
}

function fullFilePatch(path: string, kind: 'add' | 'delete', content: string): string {
  const lines = patchContentLines(content)
  const prefixed = lines.map((line) => `${kind === 'add' ? '+' : '-'}${line}`).join('\n')
  const hunk = lines.length > 0
    ? kind === 'add'
      ? `@@ -0,0 +1,${lines.length} @@\n${prefixed}\n`
      : `@@ -1,${lines.length} +0,0 @@\n${prefixed}\n`
    : ''
  return [
    `diff --git a/${path} b/${path}`,
    kind === 'add' ? 'new file mode 100644' : 'deleted file mode 100644',
    kind === 'add' ? '--- /dev/null' : `--- a/${path}`,
    kind === 'add' ? `+++ b/${path}` : '+++ /dev/null',
    hunk,
  ].filter(Boolean).join('\n')
}

function updatePatch(path: string, movePath: string | undefined, diff: string): string {
  const destination = movePath || path
  const trimmed = diff.trimStart()
  if (/^diff --git /m.test(trimmed)) return trimmed
  if (/^--- /m.test(trimmed)) return `diff --git a/${path} b/${destination}\n${trimmed}`
  return `diff --git a/${path} b/${destination}\n--- a/${path}\n+++ b/${destination}\n${trimmed}`
}

function addDeletePatch(path: string, kind: 'add' | 'delete', diff: string): string {
  const trimmed = diff.trimStart()
  if (/^diff --git /m.test(trimmed)) return trimmed
  if (!isUnifiedPatch(trimmed)) return fullFilePatch(path, kind, diff)
  const header = [
    `diff --git a/${path} b/${path}`,
    kind === 'add' ? 'new file mode 100644' : 'deleted file mode 100644',
    kind === 'add' ? '--- /dev/null' : `--- a/${path}`,
    kind === 'add' ? `+++ b/${path}` : '+++ /dev/null',
  ].join('\n')
  if (/^--- /m.test(trimmed)) return `diff --git a/${path} b/${path}\n${trimmed}`
  return `${header}\n${trimmed}`
}

function normalizeFileChangeForDisplay(change: CodexFileChange) {
  const path = change.path ?? 'unknown'
  const objectKind = typeof change.kind === 'object' && change.kind ? change.kind : undefined
  const kind = codexFileChangeKind(change)
  const structuredContent = stringField(objectKind?.content)
  const structuredDiff = stringField(objectKind?.unified_diff)
  const legacyDiff = stringField(change.diff)
  const legacyHasPatch = isUnifiedPatch(legacyDiff)
  const legacyContent = legacyDiff && !legacyHasPatch ? legacyDiff : ''
  const content = structuredContent || legacyContent
  const structuredPatch = structuredDiff || (objectKind ? legacyDiff : '')
  const patch = objectKind && kind === 'modify' && structuredPatch
    ? updatePatch(path, cleanedString(objectKind.move_path) ?? undefined, structuredPatch)
    : objectKind && (kind === 'add' || kind === 'delete') && structuredPatch
      ? addDeletePatch(path, kind, structuredPatch)
      : (kind === 'add' || kind === 'delete') && structuredContent
        ? fullFilePatch(path, kind, structuredContent)
        : legacyHasPatch
          ? legacyDiff
          : ''
  const { additions, deletions } = patch
    ? summarizeDiff(patch)
    : {
        additions: content && kind !== 'delete' ? countContentLines(content) : 0,
        deletions: content && kind === 'delete' ? countContentLines(content) : 0,
      }

  return {
    path,
    kind,
    ...(patch ? { patch, diffString: patch, diff: patch } : {}),
    ...(content && kind === 'delete' ? { beforeFullFileContent: content } : {}),
    ...(content && kind !== 'delete' ? { afterFullFileContent: content } : {}),
    linesAdded: additions,
    linesRemoved: deletions,
    newFile: kind === 'add',
  }
}

function pathFromDiffHeader(patch: string): string | null {
  const plusLine = patch.split('\n').find((line) => line.startsWith('+++ '))
  if (plusLine && !plusLine.includes('/dev/null')) {
    return plusLine.slice(4).trim().replace(/^b\//, '').replace(/^"|"$/g, '')
  }
  const minusLine = patch.split('\n').find((line) => line.startsWith('--- '))
  if (minusLine && !minusLine.includes('/dev/null')) {
    return minusLine.slice(4).trim().replace(/^a\//, '').replace(/^"|"$/g, '')
  }
  const header = patch.match(/^diff --git a\/(.+?) b\/(.+)$/m)
  return header?.[2]?.trim() ?? header?.[1]?.trim() ?? null
}

/** Identifies what a file's change says, without keeping its text alive. */
function fileChangeFingerprint(file: ReturnType<typeof normalizeFileChangeForDisplay>): string {
  const hash = createHash('sha1')
  for (const part of [file.kind, file.patch ?? '', file.beforeFullFileContent ?? '', file.afterFullFileContent ?? '']) {
    hash.update(String(part.length)).update('\0').update(part)
  }
  return hash.digest('base64')
}

function splitTurnDiff(diff: string): CodexFileChange[] {
  if (!diff.trim()) return []
  const starts: number[] = []
  const matcher = /^diff --git /gm
  for (let match = matcher.exec(diff); match; match = matcher.exec(diff)) starts.push(match.index)
  const patches = starts.length > 0
    ? starts.map((start, index) => diff.slice(start, starts[index + 1] ?? diff.length).trimEnd())
    : [diff.trimEnd()]

  return patches.flatMap((patch) => {
    const path = pathFromDiffHeader(patch)
    if (!path) return []
    const kind = /(?:^|\n)new file mode |--- \/dev\/null/m.test(patch)
      ? 'add'
      : /(?:^|\n)deleted file mode |\+\+\+ \/dev\/null/m.test(patch)
        ? 'delete'
        : 'modify'
    return [{ path, kind, diff: patch }]
  })
}

function webSearchToolMetadata(): ToolMetadata {
  return {
    kind: 'search',
    protocol: 'web',
    isExploreLike: true,
  }
}

function patchToolMetadata(): ToolMetadata {
  return {
    kind: 'edit',
    protocol: 'codex_wrapper',
    isExploreLike: false,
  }
}

/** Todo-list plan updates (turn/plan/updated, todo items). */
function planToolMetadata(): ToolMetadata {
  return {
    kind: 'todos',
    protocol: 'codex_wrapper',
    isExploreLike: false,
  }
}

/** Authored markdown plan documents (item/plan) — a `plan` row, not a todo list. */
function planDocumentToolMetadata(): ToolMetadata {
  return {
    kind: 'plan',
    protocol: 'codex_wrapper',
    isExploreLike: false,
  }
}

function genericCodexToolMetadata(toolName: string): ToolMetadata {
  const lower = toolName.toLowerCase()
  const isBrowserTool = lower.startsWith('browser_') || lower.includes('browser')
  return {
    kind: isBrowserTool ? 'browser' : 'unknown',
    protocol: isBrowserTool ? 'web' : 'codex_wrapper',
    isExploreLike: isBrowserTool,
    ...(isBrowserTool ? { browser: { action: toolName } } : {}),
  }
}

function normalizeMcpToolResult(result: unknown): { success?: unknown; error?: unknown } {
  if (result && typeof result === 'object' && ('success' in result || 'error' in result)) {
    return result as { success?: unknown; error?: unknown }
  }
  return { success: result }
}

function toolEvent(args: {
  kind: RuntimeAgentCanonicalEventInput['kind']
  status?: RuntimeAgentCanonicalEventInput['status']
  toolId: string
  progressGroupId?: string
  toolName: string
  label: string
  args?: Record<string, unknown>
  result?: unknown
  text?: string
  planProposal?: AgentPlanProposal
  tool?: ToolMetadata
  raw: CodexNotification
}): RuntimeAgentCanonicalEventInput {
  return {
    kind: args.kind,
    status: args.status,
    parentId: args.toolId,
    source: CODEX_BRIDGE_EVENT_SOURCE,
    payload: {
      toolId: args.toolId,
      ...(args.progressGroupId ? { progressGroupId: args.progressGroupId } : {}),
      toolName: args.toolName,
      label: args.label,
      ...(args.args ? { args: args.args } : {}),
      ...(args.result !== undefined ? { result: args.result } : {}),
      ...(args.text !== undefined ? { text: args.text } : {}),
      ...(args.planProposal ? { planProposal: args.planProposal } : {}),
      ...(args.tool ? { tool: args.tool, kind: args.tool.kind, protocol: args.tool.protocol } : {}),
    },
    raw: args.raw,
  }
}

/**
 * The row of the call that asked for a move, kept in step with the move
 * itself: live while the thread is on its way, then where it went or why it
 * did not go. The call's own answer only says the move was scheduled.
 */
export function codexWorkspaceMoveRow(
  toolCallId: string,
  args: Record<string, unknown>,
  update: { state: 'moving' } | { state: 'moved' | 'failed'; text: string },
): RuntimeAgentCanonicalEventInput {
  const common = {
    toolId: toolCallId,
    toolName: SWITCH_WORKSPACE_TOOL,
    label: SWITCH_WORKSPACE_TOOL,
    args,
    tool: genericCodexToolMetadata(SWITCH_WORKSPACE_TOOL),
    raw: { method: 'radius/workspaceMove', params: { state: update.state } } as CodexNotification,
  }
  if (update.state === 'moving') return toolEvent({ ...common, kind: 'tool.started', status: 'running' })
  return toolEvent({
    ...common,
    kind: 'tool.completed',
    status: update.state === 'moved' ? 'completed' : 'failed',
    result: update.state === 'moved'
      ? { success: { text: update.text, move: { state: 'moved' } } }
      : { error: { message: update.text } },
  })
}

function errorMessageFromNotification(message: CodexNotification, fallback = 'Codex encountered an error'): string {
  const params = recordField(message.params)
  const error = recordField(params?.error)
  return stringField(message.error?.message)
    || stringField((message as { message?: unknown }).message)
    || stringField(params?.message)
    || stringField(error?.message)
    || stringField(params?.error)
    || fallback
}

function reconnectProgressFromMessage(message: string): { attempt?: number; maxAttempts?: number } | null {
  const match = message.trim().match(/^reconnecting(?:\.{3}|…)?\s*(?:(\d+)\s*\/\s*(\d+))?$/i)
  if (!match) return null

  const attempt = match[1] ? Number.parseInt(match[1], 10) : undefined
  const maxAttempts = match[2] ? Number.parseInt(match[2], 10) : undefined
  return {
    ...(attempt !== undefined ? { attempt } : {}),
    ...(maxAttempts !== undefined ? { maxAttempts } : {}),
  }
}

function errorMessageFromItem(item: CodexItem): string {
  const result = recordField(item.result)
  return item.error?.message
    || item.text
    || stringField((item as { message?: unknown }).message)
    || (typeof item.result === 'string' ? item.result : '')
    || stringField(result?.message)
    || `Codex item error (${item.type || 'unknown'})`
}

function incompleteResponseDetails(message: string): { details?: Record<string, string> } {
  const match = /Incomplete response returned, reason:\s*([^\s,]+)/iu.exec(message)
  if (!match) return {}
  const reason = match[1]
  return { details: {
    code: 'incomplete-response', reason,
    title: reason === 'max_output_tokens' ? 'Response reached its output limit' : 'Response incomplete',
    guidance: reason === 'max_output_tokens'
      ? 'The answer stopped early. Send “Continue” to continue from the saved conversation.'
      : reason === 'content_filter'
        ? 'The provider stopped this response. Review the request before trying again.'
        : 'The provider stopped this response. Review the saved answer and tool results before continuing.',
  } }
}

export class CodexCanonicalEventNormalizer {
  private readonly planDeltaTextByCallId = new Map<string, string>()
  /** Provider-parsed command actions, learned from item/started for output deltas. */
  private readonly commandActionsByItemId = new Map<string, CodexCommandAction[]>()
  private readonly mcpToolInfoByItemId = new Map<string, CodexMcpToolState>()
  private readonly citationStateByItemId = new Map<string, CodexCitationStreamState>()
  private readonly messageMetadataByItemId = new Map<string, Pick<AgentAssistantEvent, 'phase' | 'delivery' | 'startedAtMs'>>()
  private readonly activeFileToolIdByTurnId = new Map<string, string>()
  // What the last turn/diff/updated said about each file, per turn (path ->
  // fingerprint). See turnDiffEvents.
  private readonly turnDiffFilesByTurnId = new Map<string, Map<string, string>>()
  private readonly dynamicToolDetailsByItemId = new Map<string, unknown>()
  private readonly subagentModels = new Map<string, Record<string, string>>()
  private readonly compactions = new Map<string, { id: string; completed: boolean; legacy: boolean }>()
  private dynamicBrowserTarget: BrowserToolTargetInfo | undefined
  private computerUseTarget: BrowserToolTargetInfo | undefined

  constructor(
    private readonly runId: string,
    private readonly requestId = runId,
    initialBrowserTarget?: BrowserToolTargetInfo,
  ) {
    this.dynamicBrowserTarget = initialBrowserTarget
  }

  recordDynamicToolResult(itemId: string, details: unknown): void {
    if (!itemId || details === undefined) return
    this.dynamicToolDetailsByItemId.set(itemId, details)
    const browserTarget = browserTargetFromDynamicToolDetails(details)
    if (browserTarget) {
      this.dynamicBrowserTarget = browserTarget
    }
  }

  private planProposal(toolId: string): AgentPlanProposal {
    return {
      proposalId: toolId,
      requestId: this.requestId,
      provider: 'codex-bridge',
      interaction: 'after-turn',
      state: 'awaiting-response',
      actions: [
        { id: 'implement', label: 'Implement plan', intent: 'accept', primary: true },
        { id: 'revise', label: 'Revise the plan', intent: 'revise', requiresGuidance: true },
        { id: 'dismiss', label: 'Dismiss', intent: 'dismiss' },
      ],
    }
  }

  normalize(message: CodexJsonRpcMessage): RuntimeAgentCanonicalEventInput[] {
    const raw = {
      ...message,
      __adapter: CODEX_BRIDGE_EVENT_SOURCE,
      inspector_run_id: this.runId,
    } as CodexNotification
    const method = raw.method ?? ''
    const params = recordField(raw.params) ?? {}

    if (raw.error || method === 'error' || (raw as { type?: string }).type === 'error') {
      return [this.turnError(raw, errorMessageFromNotification(raw))]
    }

    if (method === 'item/agentMessage/delta') {
      const rawText = stringField(params.delta) || stringField(params.text)
      const itemId = stringField(params.itemId)
      const citationStateKey = itemId || 'codex-agent-message'
      let citationState = this.citationStateByItemId.get(citationStateKey)
      if (!citationState) {
        citationState = { open: false, pendingPrefix: '' }
        this.citationStateByItemId.set(citationStateKey, citationState)
      }
      const text = stripCodexCitationDelta(citationState, rawText)
      if (!text || text.trim().toLowerCase() === 'none') return []
      return [{
        kind: 'message.delta',
        source: CODEX_BRIDGE_EVENT_SOURCE,
        parentId: itemId || undefined,
        payload: {
          itemId: itemId || undefined,
          text,
          role: 'assistant',
          ...this.messageMetadataByItemId.get(itemId),
        },
        raw,
      }]
    }

    if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
      const text = stringField(params.delta)
      if (!text) return []
      return [{
        kind: 'reasoning.delta',
        source: CODEX_BRIDGE_EVENT_SOURCE,
        payload: { text },
        raw,
      }]
    }

    if (method === 'item/reasoning/summaryPartAdded') {
      const index = typeof params.summaryIndex === 'number' ? params.summaryIndex : undefined
      if (index === 0) return [this.reasoningStarted(raw)]
      if (typeof index === 'number' && index > 0) {
        return [{
          kind: 'reasoning.delta',
          source: CODEX_BRIDGE_EVENT_SOURCE,
          payload: { text: '\n\n' },
          raw,
        }]
      }
      return []
    }

    if (method === 'item/reasoning/contentPartAdded') {
      return params.contentIndex === 0 ? [this.reasoningStarted(raw)] : []
    }

    if (method === 'item/commandExecution/outputDelta') {
      const text = stringField(params.delta)
      if (!text) return []
      const itemId = stringField(params.itemId) || `codex-command-${Date.now()}`
      const actions = this.commandActionsByItemId.get(itemId) ?? [fallbackCommandAction(undefined)]
      // App-server output is scoped to the command item, not an individual
      // semantic action. Keep a single stable owner instead of duplicating the
      // full stream under every derived row.
      const action = actions[0] ?? fallbackCommandAction(undefined)
      return [toolEvent({
        kind: 'tool.output.delta',
        status: 'running',
        toolId: commandActionToolId(itemId, 0, actions.length),
        progressGroupId: itemId,
        toolName: 'CodexCommandExec',
        label: commandActionLabel(action, false),
        args: commandActionArgs(action, undefined),
        text,
        tool: commandActionToolMetadata(action),
        raw,
      })]
    }

    if (method === 'item/fileChange/outputDelta') {
      const text = stringField(params.delta)
      if (!text) return []
      const toolId = stringField(params.itemId) || `codex-file-${Date.now()}`
      return [toolEvent({
        kind: 'tool.output.delta',
        status: 'running',
        toolId,
        toolName: 'CodexApplyPatch',
        label: 'Applying patch',
        text,
        tool: patchToolMetadata(),
        raw,
      })]
    }

    if (method === 'item/fileChange/patchUpdated') {
      const toolId = stringField(params.itemId) || `codex-file-${Date.now()}`
      const turnId = stringField(params.turnId) || this.runId
      const changes = Array.isArray(params.changes)
        ? params.changes.filter((change): change is CodexFileChange => Boolean(recordField(change)))
        : []
      this.activeFileToolIdByTurnId.set(turnId, toolId)
      return this.filePatchEvents(toolId, changes.map(normalizeFileChangeForDisplay), raw, 'item')
    }

    if (method === 'item/mcpToolCall/progress') {
      const text = stringField(params.message)
      if (!text) return []
      const toolId = stringField(params.itemId) || `codex-mcp-${Date.now()}`
      const cached = this.mcpToolInfoByItemId.get(toolId)
      const info = cached?.info ?? resolveCodexMcpToolIdentity(params.server, params.tool ?? params.name)
      const eventToolName = cached?.eventToolName ?? (isCodexComputerUseMcp(info) ? 'computer_use' : 'CodexMcpTool')
      const args = cached?.args ?? { server: info.serverId, name: info.toolName }
      const label = cached?.label ?? (isCodexComputerUseMcp(info) ? 'Using the computer' : `${info.toolName}:${info.serverId}`)
      return [toolEvent({
        kind: 'tool.output.delta',
        status: 'running',
        toolId,
        toolName: eventToolName,
        label,
        args,
        text,
        tool: cached?.tool ?? buildCodexMcpToolMetadata(info),
        raw,
      })]
    }

    if (method === 'item/plan/delta') {
      const delta = stringField(params.delta)
      if (!delta) return []
      const itemId = stringField(params.itemId) || `codex-plan-item-${this.runId}`
      const toolId = `codex-plan-${this.runId}-${itemId}`
      const nextText = `${this.planDeltaTextByCallId.get(toolId) ?? ''}${delta}`
      this.planDeltaTextByCallId.set(toolId, nextText)
      return [toolEvent({
        kind: 'tool.started',
        status: 'running',
        toolId,
        toolName: 'CodexPlan',
        label: 'Plan',
        args: { markdown: nextText },
        tool: planDocumentToolMetadata(),
        raw,
      })]
    }

    if (method === 'turn/plan/updated') {
      const plan = Array.isArray(params.plan) ? params.plan : []
      if (plan.length === 0) return []
      const todos = plan.map((item, index) => {
        const record = recordField(item) ?? {}
        const status = record.status === 'inProgress' ? 'in_progress' : record.status
        return {
          id: `codex-plan-${index}`,
          content: stringField(record.step),
          status,
        }
      })
      return [toolEvent({
        kind: 'tool.completed',
        status: 'completed',
        toolId: `codex-plan-${this.runId}`,
        toolName: 'CodexPlan',
        label: stringField(params.explanation) || 'Plan',
        args: {},
        result: { success: { todos, totalCount: todos.length } },
        tool: planToolMetadata(),
        raw,
      })]
    }

    if (method === 'turn/diff/updated') {
      const diff = stringField(params.diff)
      const turnId = stringField(params.turnId) || this.runId
      // Dynamic/custom tools can mutate the workspace without producing a
      // native fileChange item. Give those turn-level diffs a stable synthetic
      // edit tool so the completed transcript can still render review actions.
      const toolId = this.activeFileToolIdByTurnId.get(turnId) ?? `codex-turn-diff-${turnId}`
      this.activeFileToolIdByTurnId.set(turnId, toolId)
      return this.turnDiffEvents(turnId, toolId, splitTurnDiff(diff).map(normalizeFileChangeForDisplay), raw)
    }

    if (method === 'turn/started') {
      const turn = recordField(params.turn)
      const error = recordField(turn?.error)
      const messageText = stringField(error?.message)
      return messageText ? [this.turnError(raw, messageText)] : []
    }

    // thread/tokenUsage/updated -> context.updated. `last` is the most recent
    // provider call: its total (prompt incl. cached + output) is what currently
    // occupies the context window, so it is `usedTokens`; `total` is the thread's
    // cumulative usage and is deliberately not reported as occupancy. Cached
    // tokens cover both cache reads and cache writes, per the shared contract.
    if (method === 'thread/tokenUsage/updated') {
      const usage = recordField(params.tokenUsage)
      if (!usage) return []
      const last = recordField(usage.last)
      const cacheRead = finiteNumber(last?.cachedInputTokens)
      const cacheWrite = finiteNumber(last?.cacheWriteInputTokens)
      const cached = cacheRead === undefined && cacheWrite === undefined ? undefined : (cacheRead ?? 0) + (cacheWrite ?? 0)
      return [{
        kind: 'context.updated',
        status: 'completed',
        source: CODEX_BRIDGE_EVENT_SOURCE,
        payload: {
          ...(finiteNumber(last?.totalTokens) !== undefined ? { usedTokens: finiteNumber(last?.totalTokens) } : {}),
          ...(finiteNumber(usage.modelContextWindow) !== undefined ? { maxTokens: finiteNumber(usage.modelContextWindow) } : {}),
          ...(finiteNumber(last?.inputTokens) !== undefined ? { inputTokens: finiteNumber(last?.inputTokens) } : {}),
          ...(finiteNumber(last?.outputTokens) !== undefined ? { outputTokens: finiteNumber(last?.outputTokens) } : {}),
          ...(cached !== undefined ? { cachedTokens: cached } : {}),
          // Keep the provider receipt intact for billing: cache reads and
          // writes have different prices, and cumulative totals deduplicate
          // repeated notifications. Occupancy above remains per-call.
          providerUsage: { threadId: stringField(params.threadId), last, total: recordField(usage.total) },
        },
        raw,
      }]
    }

    if (method === 'turn/completed' || method === 'turn/failed') {
      this.clearPlanDeltaText()
      this.commandActionsByItemId.clear()
      this.activeFileToolIdByTurnId.clear()
      this.turnDiffFilesByTurnId.clear()
      const unfinished = [...this.compactions.values()].filter((entry) => !entry.completed)
      this.compactions.clear()
      return unfinished.map(({ id }) => toolEvent({
        kind: 'tool.completed', status: 'cancelled', toolId: id,
        toolName: 'CodexCompaction', label: 'Context compaction stopped',
        result: { error: 'The turn ended before compaction completed.' },
        tool: { kind: 'compaction', protocol: 'native', isExploreLike: false }, raw,
      }))
    }

    if (method === 'thread/compacted') {
      return this.normalizeCompaction({ type: 'contextCompaction' }, 'item/completed', raw, true)
    }

    if (method.startsWith('item/')) {
      const item = recordField(params.item) as CodexItem | undefined
      if (!item) return []
      if (item.type === 'userMessage' || item.type === 'user_message') return []
      const normalized = this.normalizeItemEvent(item, method, raw)
      if (normalized) return normalized
      if (item.error || item.status === 'error') return [this.turnError(raw, errorMessageFromItem(item))]
      return []
    }

    if (IGNORED_CODEX_NOTIFICATION_METHODS.has(method)) return []
    return []
  }

  permissionRequested(args: {
    method: string
    params: Record<string, unknown>
    request: AgentPermissionRequest
    toolId: string
  }): RuntimeAgentCanonicalEventInput {
    const isQuestion = args.request.kind === 'question'
    const mcp = args.request.details?.mcp
    const commandAction = normalizedCommandActions({
      command: stringField(args.params.command),
      commandActions: Array.isArray(args.params.commandActions) ? args.params.commandActions : undefined,
      command_actions: Array.isArray(args.params.command_actions) ? args.params.command_actions : undefined,
    })[0] ?? fallbackCommandAction(stringField(args.params.command))
    const toolName = isQuestion
      ? 'CodexRequestUserInput'
      : mcp ? 'CodexMcpApproval'
      : args.method.includes('commandExecution') ? 'CodexCommandExec' : 'CodexApproval'
    const tool = isQuestion
      ? { kind: 'question' as const, protocol: 'native' as const, isExploreLike: false }
      : mcp ? { kind: 'unknown' as const, protocol: 'mcp' as const, isExploreLike: false, mcp: { serverId: mcp.serverName, toolName: 'approval' } }
      : args.method.includes('commandExecution')
      ? commandActionToolMetadata(commandAction)
      : genericCodexToolMetadata(toolName)
    return {
      kind: 'permission.requested',
      status: 'blocked',
      parentId: args.toolId,
      source: CODEX_BRIDGE_EVENT_SOURCE,
      payload: {
        permissionId: args.request.permissionId,
        toolId: args.toolId,
        toolName,
        request: args.request,
        tool,
      },
      raw: {
        __adapter: CODEX_BRIDGE_EVENT_SOURCE,
        method: args.method,
        params: args.params,
        inspector_run_id: this.runId,
      },
    }
  }

  permissionExpired(args: {
    request: AgentPermissionRequest
    toolId: string
  }): RuntimeAgentCanonicalEventInput {
    return {
      kind: 'permission.expired',
      status: 'expired',
      parentId: args.toolId,
      source: CODEX_BRIDGE_EVENT_SOURCE,
      payload: {
        permissionId: args.request.permissionId,
        toolId: args.toolId,
        toolName: 'CodexRequestUserInput',
        request: args.request,
        tool: { kind: 'question', protocol: 'native', isExploreLike: false },
      },
      raw: {
        __adapter: CODEX_BRIDGE_EVENT_SOURCE,
        method: 'item/tool/requestUserInput',
        inspector_run_id: this.runId,
        reason: 'auto-resolution-timeout',
      },
    }
  }

  systemNotice(message: string, raw: unknown): RuntimeAgentCanonicalEventInput {
    return {
      kind: 'system.notice',
      source: CODEX_BRIDGE_EVENT_SOURCE,
      payload: {
        level: 'warning',
        message,
        display: 'notice',
      },
      raw,
    }
  }

  turnErrorFromMessage(message: string, raw: unknown): RuntimeAgentCanonicalEventInput {
    const notification: CodexNotification = {
      __adapter: CODEX_BRIDGE_EVENT_SOURCE,
      inspector_run_id: this.runId,
      error: { message },
    }
    return this.turnError(notification, message, raw)
  }

  /**
   * Events for one `turn/diff/updated`, which carries the whole turn's diff
   * every time any file changes.
   *
   * Only the files whose diff differs from the previous update are sent. The first
   * event lists every path in the snapshot (`snapshotPaths`), and every
   * consumer keeps the files it already has for listed paths and drops the
   * rest, so the snapshot they hold is the same as if all files were resent.
   *
   * Resending all of them made the event stream grow with the square of the
   * number of files a turn writes: a turn that wrote fifteen 200 KB data files
   * produced 187 MB of patch events for 3 MB of files, every renderer holding
   * the conversation kept all of them, and both ran out of heap.
   */
  private turnDiffEvents(
    turnId: string,
    toolId: string,
    files: ReturnType<typeof normalizeFileChangeForDisplay>[],
    raw: CodexNotification,
  ): RuntimeAgentCanonicalEventInput[] {
    const previous = this.turnDiffFilesByTurnId.get(turnId)
    const current = new Map(files.map((file) => [file.path, fileChangeFingerprint(file)]))
    this.turnDiffFilesByTurnId.set(turnId, current)
    // The first update of a turn is always sent, also when it is empty.
    if (!previous) return this.filePatchEvents(toolId, files, raw, 'turn')

    const changed = files.filter((file) => previous.get(file.path) !== current.get(file.path))
    if (changed.length > 0) return this.filePatchEvents(toolId, changed, raw, 'turn', files)
    const pathRemoved = [...previous.keys()].some((path) => !current.has(path))
    if (!pathRemoved) return []
    // A file left the diff and nothing else changed. The path list is what
    // removes it; it travels on an event, so resend one remaining file (or the
    // cleared marker when none remain).
    return this.filePatchEvents(toolId, files.slice(0, 1), raw, 'turn', files)
  }

  /**
   * @param files The files to send, one event each.
   * @param snapshotFiles Every file in the snapshot these events belong to,
   *   when only some of them are being sent.
   */
  private filePatchEvents(
    toolId: string,
    files: ReturnType<typeof normalizeFileChangeForDisplay>[],
    raw: CodexNotification,
    snapshotScope: 'item' | 'turn' = 'item',
    snapshotFiles: ReturnType<typeof normalizeFileChangeForDisplay>[] = files,
  ): RuntimeAgentCanonicalEventInput[] {
    const snapshotPaths = snapshotFiles.map((file) => file.path)
    const payloadBase = {
      toolId,
      toolName: 'CodexApplyPatch',
      label: 'Applying patch',
      args: { path: snapshotFiles.length === 1 ? snapshotFiles[0]?.path ?? 'file' : `${snapshotFiles.length} files` },
      tool: patchToolMetadata(),
      snapshotScope,
    }
    if (files.length === 0) {
      return [{
        kind: 'file.patch.updated',
        status: 'running',
        parentId: toolId,
        source: CODEX_BRIDGE_EVENT_SOURCE,
        payload: { ...payloadBase, snapshotPaths, snapshotCleared: true },
        raw,
      }]
    }
    return files.map((file, index) => ({
      kind: 'file.patch.updated',
      status: 'running',
      parentId: toolId,
      source: CODEX_BRIDGE_EVENT_SOURCE,
      payload: {
        ...payloadBase,
        ...(index === 0 ? { snapshotPaths } : {}),
        file,
      },
      raw,
    }))
  }

  private normalizeItemEvent(
    item: CodexItem,
    method: string,
    raw: CodexNotification,
  ): RuntimeAgentCanonicalEventInput[] | null {
    switch (item.type) {
      case 'agentMessage':
      case 'agent_message': {
        const metadata = {
          ...(item.id ? this.messageMetadataByItemId.get(item.id) : undefined),
          ...(item.phase === 'commentary' || item.phase === 'partial_answer' || item.phase === 'final_answer'
            ? { phase: item.phase } as const : {}),
          ...(item.delivery === 'async' ? { delivery: 'async' } as const : {}),
        }
        if (method === 'item/started' && item.id) {
          this.messageMetadataByItemId.set(item.id, { ...metadata, startedAtMs: metadata.startedAtMs ?? Date.now() })
        }
        // Async questions carry their full text on both start and completion.
        // Only the completion is authoritative; finalizing a start also makes
        // reducers ignore later deltas for that item.
        if (method !== 'item/completed') return []
        if (item.id) this.messageMetadataByItemId.delete(item.id)
        if (item.id) this.citationStateByItemId.delete(item.id)
        else this.citationStateByItemId.clear()
        const displayMode = item.moderation?.display?.mode
        if (displayMode === 'hide' || displayMode === 'block') {
          // Recovered answers can carry text that Codex says must not be shown.
          // Retract any prior deltas too, without persisting the restricted raw item.
          return item.id ? [{
            kind: 'transcript.retracted',
            source: CODEX_BRIDGE_EVENT_SOURCE,
            payload: { targets: [{ kind: 'message', id: item.id }] },
          }] : []
        }
        const asyncQuestions = asyncQuestionsForItem(item)
        const text = stripCodexCitationBlocks(item.text ?? asyncQuestions?.map((question) => question.question).join('\n\n') ?? '')
        if (text.trim().toLowerCase() === 'none') return []
        return [{
          kind: 'message.completed',
          source: CODEX_BRIDGE_EVENT_SOURCE,
          parentId: item.id,
          payload: {
            itemId: item.id,
            text,
            role: 'assistant',
            ...metadata,
            ...(asyncQuestions ? { asyncQuestions } : {}),
          },
          raw,
        }]
      }
      case 'reasoning': {
        if (method === 'item/started') return [this.reasoningStarted(raw)]
        return []
      }
      case 'plan': {
        if (method !== 'item/completed') return []
        const text = item.text ?? ''
        if (!text.trim()) return []
        const toolId = `codex-plan-${this.runId}-${item.id ?? 'plan'}`
        return [toolEvent({
          kind: 'tool.completed',
          status: 'completed',
          toolId,
          toolName: 'CodexPlan',
          label: 'Plan',
          args: {},
          result: { success: { markdown: text } },
          planProposal: this.planProposal(toolId),
          tool: planDocumentToolMetadata(),
          raw,
        })]
      }
      case 'commandExecution':
      case 'command_execution':
        return this.normalizeCommandItem(item, method, raw)
      case 'fileChange':
      case 'file_change':
        return this.normalizeFileChangeItem(item, method, raw)
      case 'mcpToolCall':
      case 'mcp_tool_call':
        return this.normalizeMcpToolItem(item, method, raw)
      case 'webSearch':
      case 'web_search':
        return this.normalizeWebSearchItem(item, method, raw)
      case 'todo_list':
        return this.normalizeTodoListItem(item, raw)
      case 'toolCall':
      case 'tool_call':
      case 'function_call':
        return this.normalizeGenericToolItem(item, method, raw)
      case 'dynamicToolCall':
      case 'dynamic_tool_call':
        return this.normalizeDynamicToolItem(item, method, raw)
      case 'collabAgentToolCall':
      case 'subAgentActivity':
        return this.normalizeSubagent(item, method, raw)
      case 'contextCompaction':
        return this.normalizeCompaction(item, method, raw)
      case 'error':
        return [this.turnError(raw, errorMessageFromItem(item))]
      default:
        return null
    }
  }

  private normalizeSubagent(item: CodexItem, method: string, raw: CodexNotification): RuntimeAgentCanonicalEventInput[] {
    const data = item as CodexItem & Record<string, unknown>
    const activity = item.type === 'subAgentActivity'
    // Activity items are receipts, not long-running child tasks. In particular,
    // a completed "started" receipt does not mean the child finished its turn.
    if (activity && method !== 'item/completed') return []
    const completed = method === 'item/completed'
    const failed = item.status === 'failed'
    const agentId = stringField(data.agentThreadId)
    const model = stringField(data.model)
    const effort = stringField(data.reasoningEffort)
    const resolved = activity ? {
      ...this.subagentModels.get(agentId),
      ...(model ? { model } : {}), ...(effort ? { reasoningEffort: effort } : {}),
    } : {}
    if (activity && agentId) this.subagentModels.set(agentId, resolved)
    const verbs: Record<string, string> = {
      started: 'Started subagent', interacted: 'Messaged subagent',
      interrupted: 'Interrupted subagent', completed: 'Subagent turn completed',
      spawnAgent: 'Spawn subagent', sendInput: 'Send input to subagent',
      resumeAgent: 'Resume subagent', wait: 'Wait for subagents', closeAgent: 'Close subagent',
      sendMessage: 'Message subagent', followupTask: 'Assign follow-up task',
      interruptAgent: 'Interrupt subagent', listAgents: 'List subagents',
    }
    const action = stringField(activity ? data.kind : data.tool)
    const identity = activity ? stringField(data.agentPath) || agentId : ''
    const metadata = activity ? [resolved.model, resolved.reasoningEffort].filter(Boolean).join(' · ') : ''
    const label = [verbs[action] || 'Subagent activity', identity, metadata].filter(Boolean).join(' · ')
    return [toolEvent({
      kind: completed ? 'tool.completed' : 'tool.started',
      status: failed ? 'failed' : completed ? 'completed' : 'running',
      toolId: item.id || `codex-subagent-${this.runId}-${agentId}-${action}`,
      toolName: activity ? 'CodexSubagentActivity' : 'CodexCollabAgent',
      label: failed ? `${label} failed` : label,
      args: activity
        ? { activity: action, agentThreadId: agentId, agentPath: identity, resolvedModel: resolved.model, resolvedReasoningEffort: resolved.reasoningEffort }
        : { tool: action, senderThreadId: data.senderThreadId, receiverThreadIds: data.receiverThreadIds,
            prompt: data.prompt, requestedModel: data.model, requestedReasoningEffort: data.reasoningEffort },
      ...(completed ? { result: failed ? { error: data.agentsStates ?? 'Subagent call failed.' }
        : { success: activity ? { activity: action, ...resolved } : { agentsStates: data.agentsStates } } } : {}),
      tool: { kind: 'subagent', protocol: 'native', isExploreLike: false, provider: 'codex-bridge' }, raw,
    })]
  }

  private normalizeCompaction(item: CodexItem, method: string, raw: CodexNotification, legacy = false): RuntimeAgentCanonicalEventInput[] {
    const turnId = stringField(recordField(raw.params)?.turnId) || this.runId
    const previous = this.compactions.get(turnId)
    if (legacy && previous) return []
    const completed = method === 'item/completed'
    const id = completed && previous?.legacy ? previous.id : item.id || `codex-compaction-${turnId}`
    this.compactions.set(turnId, { id, completed, legacy })
    return [toolEvent({
      kind: completed ? 'tool.completed' : 'tool.started', status: completed ? 'completed' : 'running',
      toolId: id, toolName: 'CodexCompaction', label: completed ? 'Compacted context' : 'Compacting context',
      ...(completed ? { result: { success: {} } } : {}),
      tool: { kind: 'compaction', protocol: 'native', isExploreLike: false }, raw,
    })]
  }

  private normalizeCommandItem(
    item: CodexItem,
    method: string,
    raw: CodexNotification,
  ): RuntimeAgentCanonicalEventInput[] {
    const isCompleted = method === 'item/completed' || item.status === 'completed'
    const isFailed = item.status === 'failed' || item.status === 'error'
    const itemId = item.id ?? `codex-command-${Date.now()}`
    const structuredActions = normalizedCommandActions(item)
    const actions = structuredActions.length > 0 && item.status !== 'declined'
      ? structuredActions
      : this.commandActionsByItemId.get(itemId) ?? [fallbackCommandAction(item.command)]
    if (!isCompleted && !isFailed) {
      this.commandActionsByItemId.set(itemId, actions)
      return actions.map((action, index) => toolEvent({
        kind: 'tool.started',
        status: 'running',
        toolId: commandActionToolId(itemId, index, actions.length),
        progressGroupId: itemId,
        toolName: 'CodexCommandExec',
        label: commandActionLabel(action, false),
        args: commandActionArgs(action, item.cwd),
        tool: commandActionToolMetadata(action),
        raw,
      }))
    }
    this.commandActionsByItemId.delete(itemId)
    const result = recordField(item.result)
    const exitCode = typeof result?.exitCode === 'number'
      ? result.exitCode
      : typeof item.exit_code === 'number'
        ? item.exit_code
        : typeof (item as { exitCode?: unknown }).exitCode === 'number'
          ? (item as { exitCode: number }).exitCode
          : 0
    const status = isFailed || exitCode !== 0 ? 'failed' : 'completed'
    const stdout = stringField(result?.stdout)
      || stringField((item as { stdout?: unknown }).stdout)
      || stringField(item.aggregated_output)
      || stringField((item as { aggregatedOutput?: unknown }).aggregatedOutput)
      || stringField((item as { formatted_output?: unknown }).formatted_output)
      || stringField((item as { formattedOutput?: unknown }).formattedOutput)
    const stderr = stringField(result?.stderr) || stringField((item as { stderr?: unknown }).stderr)
    return actions.map((action, index) => toolEvent({
      kind: 'tool.completed',
      status,
      toolId: commandActionToolId(itemId, index, actions.length),
      progressGroupId: itemId,
      toolName: 'CodexCommandExec',
      label: commandActionLabel(action, true),
      args: commandActionArgs(action, item.cwd),
      result: {
        success: {
          command: action.command || item.command,
          // The app-server sends command-level output without action-level
          // attribution. Store it only on the first semantic row so compound
          // commands do not multiply output in persistence and presentation.
          ...(index === 0 ? { stdout, stderr } : {}),
          exitCode,
        },
      },
      tool: commandActionToolMetadata(action),
      raw,
    }))
  }

  private normalizeFileChangeItem(
    item: CodexItem,
    method: string,
    raw: CodexNotification,
  ): RuntimeAgentCanonicalEventInput[] {
    const isCompleted = method === 'item/completed' || item.status === 'completed'
    const toolId = item.id ?? `codex-file-${Date.now()}`
    const changes = item.changes ?? []
    const firstChange = changes[0]
    const isMultiFileChange = changes.length > 1
    const path = isMultiFileChange ? `${changes.length} files` : firstChange?.path ?? 'unknown'
    const turnId = stringField(recordField(raw.params)?.turnId) || this.runId

    if (!isCompleted) {
      this.activeFileToolIdByTurnId.set(turnId, toolId)
      return [toolEvent({
        kind: 'tool.started',
        status: 'running',
        toolId,
        toolName: 'CodexApplyPatch',
        label: 'Applying patch',
        args: { path },
        tool: patchToolMetadata(),
        raw,
      })]
    }

    const files = changes.map(normalizeFileChangeForDisplay)
    const additions = files.reduce((total, file) => total + file.linesAdded, 0)
    const deletions = files.reduce((total, file) => total + file.linesRemoved, 0)
    const event = toolEvent({
      kind: 'tool.completed',
      status: 'completed',
      toolId,
      toolName: 'CodexApplyPatch',
      label: 'Applying patch',
      args: { path },
      result: {
        success: {
          path,
          ...(isMultiFileChange ? { files } : {}),
          ...(!isMultiFileChange && files[0] ? files[0] : {}),
          linesAdded: additions,
          linesRemoved: deletions,
          newFile: files.length > 0 && files.every((file) => file.newFile),
        },
      },
      tool: patchToolMetadata(),
      raw,
    })
    const patchEvents = this.filePatchEvents(toolId, files, raw).map((patchEvent) => ({
      ...patchEvent,
      status: 'completed' as const,
    }))
    return [event, ...patchEvents]
  }

  private normalizeMcpToolItem(
    item: CodexItem,
    method: string,
    raw: CodexNotification,
  ): RuntimeAgentCanonicalEventInput[] {
    const subtype = method === 'item/completed' || item.status === 'completed' || item.status === 'failed' ? 'tool.completed' : 'tool.started'
    const error = item.error?.message || (item.status === 'failed' ? 'MCP tool call failed' : undefined)
    const rawItem = item as CodexItem & {
      server?: unknown
      tool?: unknown
      arguments?: Record<string, unknown>
    }
    const info = resolveCodexMcpToolIdentity(rawItem.server, rawItem.tool)
    const toolId = item.id ?? `codex-mcp-${Date.now()}`
    const itemArgs = rawItem.arguments ?? {}
    const isComputerUse = isCodexComputerUseMcp(info)
    let browserTarget: BrowserToolTargetInfo | undefined
    if (isComputerUse) {
      const code = cleanedString(itemArgs.code) ?? ''
      const explicitTarget = getBrowserHarnessTarget('computer_use', itemArgs, item.result)
      if (explicitTarget) this.computerUseTarget = explicitTarget
      browserTarget = explicitTarget
        ?? (isBroadComputerUseDiscovery(code) ? undefined : this.computerUseTarget)
    }
    const eventToolName = isComputerUse ? 'computer_use' : 'CodexMcpTool'
    const label = isComputerUse
      ? computerUseLabel(itemArgs, subtype === 'tool.completed')
      : `${info.toolName}:${info.serverId}`
    const args = {
      server: info.serverId,
      name: info.toolName,
      ...itemArgs,
      ...(browserTarget ? { browserTarget } : {}),
    }
    const tool = buildCodexMcpToolMetadata(info, browserTarget)
    this.mcpToolInfoByItemId.set(toolId, { info, eventToolName, label, args, tool })
    if (subtype === 'tool.completed') this.mcpToolInfoByItemId.delete(toolId)
    return [toolEvent({
      kind: subtype,
      status: subtype === 'tool.completed' ? error ? 'failed' : 'completed' : 'running',
      toolId,
      toolName: eventToolName,
      label,
      args,
      result: subtype === 'tool.completed' ? error ? { error } : normalizeMcpToolResult(item.result) : undefined,
      tool,
      raw,
    })]
  }

  private normalizeWebSearchItem(
    item: CodexItem,
    method: string,
    raw: CodexNotification,
  ): RuntimeAgentCanonicalEventInput[] {
    const isCompleted = method === 'item/completed' || method.endsWith('/completed') || item.status === 'completed'
    const query = typeof item.query === 'string' && item.query.trim() ? item.query.trim() : undefined
    return [toolEvent({
      kind: isCompleted ? 'tool.completed' : 'tool.started',
      status: isCompleted ? 'completed' : 'running',
      toolId: item.id ?? `codex-search-${Date.now()}`,
      toolName: 'CodexWebSearch',
      label: query
        ? `${isCompleted ? 'Searched' : 'Searching'} web for "${query}"`
        : isCompleted ? 'Searched web' : 'Searching web',
      args: query ? { query } : {},
      tool: webSearchToolMetadata(),
      raw,
    })]
  }

  private normalizeTodoListItem(
    item: CodexItem,
    raw: CodexNotification,
  ): RuntimeAgentCanonicalEventInput[] {
    const todoItems = item.items ?? []
    if (todoItems.length === 0) return []
    const todos = todoItems.map((todo, index) => ({
      id: `codex-todo-${index}`,
      content: todo.text,
      status: todo.completed ? 'completed' : 'pending',
    }))
    return [toolEvent({
      kind: 'tool.completed',
      status: 'completed',
      toolId: `codex-plan-${this.runId}`,
      toolName: 'CodexPlan',
      label: 'Plan',
      args: {},
      result: { success: { todos, totalCount: todos.length } },
      tool: planToolMetadata(),
      raw,
    })]
  }

  private normalizeGenericToolItem(
    item: CodexItem,
    method: string,
    raw: CodexNotification,
  ): RuntimeAgentCanonicalEventInput[] {
    const rawItem = item as CodexItem & {
      tool?: unknown
      name?: unknown
      arguments?: Record<string, unknown>
    }
    const toolName = stringField(rawItem.tool) || stringField(rawItem.name) || 'CodexTool'
    const isCompleted = method === 'item/completed' || item.status === 'completed'
    return [toolEvent({
      kind: isCompleted ? 'tool.completed' : 'tool.started',
      status: isCompleted ? 'completed' : 'running',
      toolId: item.id ?? `codex-tool-${Date.now()}`,
      toolName,
      label: toolName,
      args: rawItem.arguments ?? {},
      result: isCompleted ? normalizeMcpToolResult(item.result) : undefined,
      tool: genericCodexToolMetadata(toolName),
      raw,
    })]
  }

  // Radius-registered dynamic tools (the browser-use surface) stream as dedicated
  // dynamicToolCall items: in_progress on item/started, completed or failed with
  // content_items once Radius answers the item/tool/call request. Without this case
  // those items fall through the switch and browser tool activity never reaches
  // the chat UI.
  private normalizeDynamicToolItem(
    item: CodexItem,
    method: string,
    raw: CodexNotification,
  ): RuntimeAgentCanonicalEventInput[] {
    const rawItem = item as CodexItem & {
      tool?: unknown
      arguments?: unknown
      content_items?: unknown
      contentItems?: unknown
    }
    const toolName = stringField(rawItem.tool) || 'CodexTool'
    const isFailed = item.status === 'failed' || item.status === 'error'
    const isCompleted = isFailed || method === 'item/completed' || item.status === 'completed'
    const contentItems = Array.isArray(rawItem.content_items)
      ? rawItem.content_items
      : Array.isArray(rawItem.contentItems)
        ? rawItem.contentItems
        : []
    const outputText = contentItems
      .map((entry) => stringField(recordField(entry)?.text))
      .filter(Boolean)
      .join('\n')
    const itemArgs = recordField(rawItem.arguments) ?? {}
    const explicitBrowserTarget = browserTargetFromDynamicToolArgs(toolName, itemArgs)
    if (!isCompleted && explicitBrowserTarget) {
      this.dynamicBrowserTarget = explicitBrowserTarget
    }
    const inheritedBrowserTarget = !isCompleted
      && !explicitBrowserTarget
      && DYNAMIC_TOOLS_USING_SELECTED_BROWSER_TARGET.has(toolName.toLowerCase())
      ? this.dynamicBrowserTarget
      : undefined
    const eventBrowserTarget = explicitBrowserTarget ?? inheritedBrowserTarget
    const capturedDetails = item.id ? this.dynamicToolDetailsByItemId.get(item.id) : undefined
    if (isCompleted && item.id) this.dynamicToolDetailsByItemId.delete(item.id)
    return [toolEvent({
      kind: isCompleted ? 'tool.completed' : 'tool.started',
      status: isFailed ? 'failed' : isCompleted ? 'completed' : 'running',
      toolId: item.id ?? `codex-dynamic-tool-${Date.now()}`,
      toolName,
      label: toolName,
      args: eventBrowserTarget
        ? { ...itemArgs, browserTarget: eventBrowserTarget }
        : itemArgs,
      result: isCompleted
        ? (isFailed
            ? { error: outputText || 'Tool call failed.', ...(capturedDetails !== undefined ? { details: capturedDetails } : {}) }
            : { success: { output: outputText, ...(capturedDetails !== undefined ? { details: capturedDetails } : {}) } })
        : undefined,
      tool: genericCodexToolMetadata(toolName),
      raw,
    })]
  }

  private reasoningStarted(raw: CodexNotification): RuntimeAgentCanonicalEventInput {
    return {
      kind: 'reasoning.started',
      status: 'running',
      source: CODEX_BRIDGE_EVENT_SOURCE,
      payload: { text: '' },
      raw,
    }
  }

  private turnError(
    raw: CodexNotification,
    message: string,
    originalRaw: unknown = raw,
  ): RuntimeAgentCanonicalEventInput {
    // ErrorNotification carries an authoritative retry flag. Keep the wording
    // fallback only for legacy/item errors that do not have that contract.
    const willRetry = raw.method === 'error' ? recordField(raw.params)?.willRetry : undefined
    const reconnectProgress = willRetry === false ? null : reconnectProgressFromMessage(message)
    if (willRetry === true || reconnectProgress) return this.reconnectNotice(raw, message, reconnectProgress ?? {})

    return {
      kind: 'turn.error',
      status: 'failed',
      source: CODEX_BRIDGE_EVENT_SOURCE,
      payload: {
        message,
        ...incompleteResponseDetails(message),
      },
      raw: originalRaw,
    }
  }

  private reconnectNotice(
    raw: CodexNotification,
    message: string,
    progress: { attempt?: number; maxAttempts?: number },
  ): RuntimeAgentCanonicalEventInput {
    return {
      kind: 'system.notice',
      status: 'running',
      source: CODEX_BRIDGE_EVENT_SOURCE,
      payload: {
        level: 'info',
        message,
        display: 'status',
        presentation: 'reconnecting',
        details: progress,
      },
      raw,
    }
  }

  private clearPlanDeltaText(): void {
    this.planDeltaTextByCallId.clear()
  }
}
