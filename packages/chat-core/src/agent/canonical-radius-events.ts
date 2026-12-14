import type {
  AgentAssistantEvent,
  AgentQuestion,
  AgentContextEvent,
  AgentErrorEvent,
  AgentEvent,
  AgentMemoryCitation,
  AgentPermissionRequest,
  AgentResultEvent,
  AgentSystemEvent,
  AgentThinkingEvent,
  AgentToolCallEvent,
  ToolKind,
  ToolMetadata,
  ToolProtocol,
} from './types'
import {
  RADIUS_AGENT_EVENT_PROTOCOL,
  RADIUS_AGENT_EVENT_VERSION,
  type RadiusAgentEventProtocol,
  type RadiusAgentEventVersion,
} from './radius-events'
import { upgradeLegacyToolMetadata } from './legacy-harness-compat'

export type RadiusAgentEventKind =
  | 'turn.started'
  | 'turn.heartbeat'
  | 'turn.completed'
  | 'turn.error'
  | 'message.started'
  | 'message.delta'
  | 'message.completed'
  | 'transcript.retracted'
  | 'question.resolved'
  | 'reasoning.started'
  | 'reasoning.delta'
  | 'reasoning.completed'
  | 'tool.started'
  | 'tool.output.delta'
  | 'tool.completed'
  | 'permission.requested'
  | 'permission.resolved'
  | 'permission.expired'
  | 'permission.cancelled'
  | 'context.updated'
  | 'file.patch.updated'
  | 'system.notice'

export type CanonicalRadiusEventStatus =
  | 'queued'
  | 'running'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'expired'

export interface CanonicalRadiusAgentEvent {
  protocol: RadiusAgentEventProtocol
  version: RadiusAgentEventVersion
  eventId: string
  conversationId: string
  turnId: string
  seq: number
  parentId?: string
  createdAt: number
  kind: RadiusAgentEventKind
  status?: CanonicalRadiusEventStatus
  source: 'pi' | (string & {})
  runId: string
  payload: Record<string, unknown>
  raw?: unknown
}

export interface CanonicalRadiusEventInput {
  eventId?: string
  conversationId: string
  turnId: string
  seq: number
  parentId?: string
  createdAt?: number
  kind: RadiusAgentEventKind
  status?: CanonicalRadiusEventStatus
  source?: 'pi' | (string & {})
  runId: string
  payload?: Record<string, unknown>
  raw?: unknown
}

function isAsyncQuestions(value: unknown): value is AgentQuestion[] {
  return Array.isArray(value) && value.length > 0 && value.every((question) =>
    question && typeof question === 'object'
    && typeof question.question === 'string' && question.question.trim().length > 0
    && typeof question.header === 'string'
    && (question.answerKey === undefined || typeof question.answerKey === 'string')
    && Array.isArray(question.options)
    && question.options.every((option: unknown) => option && typeof option === 'object'
      && typeof (option as { label?: unknown }).label === 'string'))
}

export function createCanonicalRadiusAgentEvent(input: CanonicalRadiusEventInput): CanonicalRadiusAgentEvent {
  return {
    protocol: RADIUS_AGENT_EVENT_PROTOCOL,
    version: RADIUS_AGENT_EVENT_VERSION,
    eventId: input.eventId ?? `${input.turnId}:${input.seq}`,
    conversationId: input.conversationId,
    turnId: input.turnId,
    seq: input.seq,
    ...(input.parentId ? { parentId: input.parentId } : {}),
    createdAt: input.createdAt ?? Date.now(),
    kind: input.kind,
    ...(input.status ? { status: input.status } : {}),
    source: input.source ?? 'pi',
    runId: input.runId,
    payload: input.payload ?? {},
    ...(input.raw !== undefined ? { raw: input.raw } : {}),
  }
}

export function isCanonicalRadiusAgentEvent(value: unknown): value is CanonicalRadiusAgentEvent {
  if (!value || typeof value !== 'object') return false
  const event = value as Partial<CanonicalRadiusAgentEvent>
  return event.protocol === RADIUS_AGENT_EVENT_PROTOCOL
    && event.version === RADIUS_AGENT_EVENT_VERSION
    && typeof event.eventId === 'string'
    && typeof event.conversationId === 'string'
    && typeof event.turnId === 'string'
    && typeof event.seq === 'number'
    && Number.isFinite(event.seq)
    && typeof event.createdAt === 'number'
    && typeof event.kind === 'string'
    && typeof event.runId === 'string'
    && Boolean(event.payload && typeof event.payload === 'object')
}

function stringPayload(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function numberPayload(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function recordPayload(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function systemPresentationPayload(value: unknown): AgentSystemEvent['presentation'] | undefined {
  return value === 'stopped'
    || value === 'provider-backoff'
    || value === 'reconnecting'
    || value === 'steering'
    ? value
    : undefined
}

function isMemoryCitationPayload(value: unknown): value is AgentMemoryCitation {
  if (!value || typeof value !== 'object') return false
  const citation = value as Partial<AgentMemoryCitation>
  return Array.isArray(citation.entries) && Array.isArray(citation.threadIds)
}

function payloadToolMetadata(payload: Record<string, unknown>): ToolMetadata | undefined {
  const tool = payload.tool
  if (tool && typeof tool === 'object') return tool as ToolMetadata
  return undefined
}

function normalizeToolResult(result: unknown, status?: CanonicalRadiusEventStatus): unknown {
  if (result && typeof result === 'object') {
    const value = result as Record<string, unknown>
    if ('success' in value || 'error' in value) return result
  }
  if (status === 'failed' || status === 'cancelled') return { error: result }
  return { success: result }
}

export type NormalizedFilePatch = {
  /** Original tool path when display normalization removes its folder context. */
  sourcePath?: string
  path: string
  kind: 'add' | 'modify' | 'delete'
  patch?: string
  displayDiff?: string
  firstChangedLine?: number
  linesAdded?: number
  linesRemoved?: number
  isBinary?: boolean
}

/**
 * Harness-agnostic description of a completed tool call, used to derive
 * `file.patch.updated` payloads. Every harness normalizer (pi, Claude Code,
 * Codex, the chat-turn journal's legacy scrape) funnels its own tool-completion
 * shape through this so the Last-turn diffs pipeline sees one patch format.
 */
export interface FilePatchToolCompletionInput {
  toolName: string
  toolLabel?: string
  toolKind?: string
  args?: unknown
  result?: unknown
  text?: string
}

function isFileEditToolCompletion(input: FilePatchToolCompletionInput): boolean {
  if (input.toolKind === 'edit' || input.toolKind === 'write') return true
  const haystack = `${input.toolName} ${input.toolLabel ?? ''}`.toLowerCase()
  return haystack.includes('applypatch')
    || haystack.includes('apply_patch')
    || /\b(edit|write|patch)\b/.test(haystack)
}

function toolSuccessPayload(result: unknown): Record<string, unknown> | undefined {
  const resultRecord = recordPayload(result)
  if (!resultRecord) return undefined
  const success = recordPayload(resultRecord.success)
  return success ?? resultRecord
}

function mergeToolDetails(payload: Record<string, unknown>): Record<string, unknown> {
  const details = recordPayload(payload.details)
  return details ? { ...payload, ...details } : payload
}

export function normalizePatchPath(value: unknown): string {
  if (typeof value !== 'string') return ''
  const normalized = value.trim().replace(/\\/g, '/').replace(/^\/+/, '')
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) return ''
  return normalized
}

function normalizePatchHeaderPath(value: string | undefined): string {
  if (!value) return ''
  let label = value.trim().split('\t')[0]?.trim() ?? ''
  if ((label.startsWith('"') && label.endsWith('"')) || (label.startsWith("'") && label.endsWith("'"))) {
    label = label.slice(1, -1)
  }
  if (label === '/dev/null') return ''
  if (label.startsWith('a/') || label.startsWith('b/')) label = label.slice(2)
  return normalizePatchPath(label)
}

function inferPatchPathFromUnifiedPatch(patch: string | undefined): string {
  if (!patch) return ''
  let oldPath = ''
  let newPath = ''
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const parts = line.slice('diff --git '.length).trim().split(/\s+/)
      oldPath ||= normalizePatchHeaderPath(parts[0])
      newPath ||= normalizePatchHeaderPath(parts[1])
      continue
    }
    if (line.startsWith('--- ')) oldPath ||= normalizePatchHeaderPath(line.slice(4))
    if (line.startsWith('+++ ')) newPath ||= normalizePatchHeaderPath(line.slice(4))
    if (oldPath && newPath) break
  }
  return newPath || oldPath
}

function textFromToolContent(value: unknown): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  return value
    .map((item) => {
      const record = recordPayload(item)
      return typeof record?.text === 'string' ? record.text : ''
    })
    .filter(Boolean)
    .join('\n')
}

function inferPatchPathFromToolText(text: string): string {
  if (!text) return ''
  const candidates = text.match(/\b(?:in|to|from)\s+([A-Za-z0-9_./@+-]+\/[A-Za-z0-9_./@+-]+)(?=[\s.)]|$)/g) ?? []
  for (let index = candidates.length - 1; index >= 0; index--) {
    const candidate = candidates[index].replace(/^(?:in|to|from)\s+/, '').replace(/[.)]+$/, '')
    const path = normalizePatchPath(candidate)
    if (path) return path
  }
  return ''
}

function normalizePatchKind(value: unknown, payload: Record<string, unknown>): NormalizedFilePatch['kind'] {
  const kindRecord = recordPayload(value)
  if (kindRecord) return normalizePatchKind(kindRecord.type, payload)
  if (value === 'add' || value === 'added' || value === 'new') return 'add'
  if (value === 'delete' || value === 'deleted' || value === 'remove' || value === 'removed') return 'delete'
  // Some harnesses report a generic `modify` kind even when their stronger
  // new-file signal is true. Preserve explicit add/delete operations, then
  // let newFile win over that legacy generic classification.
  if (payload.newFile === true) return 'add'
  if (value === 'modify' || value === 'modified' || value === 'update' || value === 'updated') return 'modify'
  if (payload.beforeFullFileContent === '' && typeof payload.afterFullFileContent === 'string') return 'add'
  if (typeof payload.beforeFullFileContent === 'string' && typeof payload.afterFullFileContent !== 'string') return 'delete'
  if (typeof payload.afterFullFileContent === 'string' && typeof payload.beforeFullFileContent !== 'string') return 'add'
  return 'modify'
}

function splitPatchContentLines(content: string): string[] {
  if (!content) return []
  const withoutFinalNewline = content.endsWith('\n') ? content.slice(0, -1) : content
  return withoutFinalNewline.split('\n')
}

function patchPathLabel(path: string, prefix: 'a' | 'b'): string {
  return `${prefix}/${path.replace(/\t/g, ' ')}`
}

function createFullFilePatch(path: string, kind: 'add' | 'delete', content: string): string {
  const lines = splitPatchContentLines(content)
  const oldPath = kind === 'add' ? '/dev/null' : patchPathLabel(path, 'a')
  const newPath = kind === 'delete' ? '/dev/null' : patchPathLabel(path, 'b')
  const oldRange = kind === 'add' ? '0,0' : `1,${lines.length}`
  const newRange = kind === 'delete' ? '0,0' : `1,${lines.length}`
  const bodyPrefix = kind === 'add' ? '+' : '-'
  const header = [
    `diff --git ${patchPathLabel(path, 'a')} ${patchPathLabel(path, 'b')}`,
    kind === 'add' ? 'new file mode 100644' : 'deleted file mode 100644',
    `--- ${oldPath}`,
    `+++ ${newPath}`,
  ]
  const hunk = lines.length > 0
    ? [
        `@@ -${oldRange} +${newRange} @@`,
        ...lines.map((line) => `${bodyPrefix}${line}`),
      ]
    : []
  return [...header, ...hunk, ''].join('\n')
}

function normalizeFirstChangedLine(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1
}

const REPLACEMENT_PATCH_CONTEXT_LINES = 3

/**
 * Build a single-hunk unified patch from before/after content of a changed
 * region. The region may be an edit snippet rather than the whole file (Claude
 * Code's Edit sends only old_string/new_string), so hunk offsets are anchored
 * at `firstChangedLine` when the caller knows where the region starts and are
 * best-effort (line 1) otherwise.
 */
function createReplacementPatch(
  path: string,
  before: string,
  after: string,
  firstChangedLine: number | undefined,
): string | undefined {
  if (before === after) return undefined
  const oldLines = splitPatchContentLines(before)
  const newLines = splitPatchContentLines(after)
  let prefix = 0
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix += 1
  let suffix = 0
  while (
    suffix < oldLines.length - prefix
    && suffix < newLines.length - prefix
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) suffix += 1
  const removed = oldLines.slice(prefix, oldLines.length - suffix)
  const added = newLines.slice(prefix, newLines.length - suffix)
  if (removed.length === 0 && added.length === 0) return undefined
  const contextBefore = oldLines.slice(Math.max(0, prefix - REPLACEMENT_PATCH_CONTEXT_LINES), prefix)
  const contextAfter = oldLines.slice(oldLines.length - suffix, oldLines.length - suffix + REPLACEMENT_PATCH_CONTEXT_LINES)
  const oldStart = Math.max(1, normalizeFirstChangedLine(firstChangedLine) + prefix - contextBefore.length)
  const oldCount = contextBefore.length + removed.length + contextAfter.length
  const newCount = contextBefore.length + added.length + contextAfter.length
  const header = [
    `diff --git ${patchPathLabel(path, 'a')} ${patchPathLabel(path, 'b')}`,
    `--- ${patchPathLabel(path, 'a')}`,
    `+++ ${patchPathLabel(path, 'b')}`,
    `@@ -${oldStart},${oldCount} +${oldStart},${newCount} @@`,
  ]
  const body = [
    ...contextBefore.map((line) => ` ${line}`),
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
    ...contextAfter.map((line) => ` ${line}`),
  ]
  return [...header, ...body, ''].join('\n')
}

function lineNumberedDisplayDiffBody(displayDiff: string): { lines: string[]; firstOldLine?: number; firstNewLine?: number } | null {
  const lines: string[] = []
  let firstOldLine: number | undefined
  let firstNewLine: number | undefined
  for (const line of splitPatchContentLines(displayDiff)) {
    const match = /^([+-])\s*(\d+)(?:\s(.*))?$/.exec(line)
    if (!match) continue
    const marker = match[1]
    const lineNumber = Number.parseInt(match[2] ?? '', 10)
    if (!Number.isFinite(lineNumber)) continue
    const content = match[3] ?? ''
    if (marker === '-') firstOldLine ??= lineNumber
    if (marker === '+') firstNewLine ??= lineNumber
    lines.push(`${marker}${content}`)
  }
  return lines.length > 0 ? { lines, firstOldLine, firstNewLine } : null
}

export function createPatchFromDisplayDiff(
  path: string,
  kind: NormalizedFilePatch['kind'],
  displayDiff: string | undefined,
  firstChangedLine: number | undefined,
): string | undefined {
  if (!displayDiff || isUnifiedPatch(displayDiff)) return undefined
  const body = lineNumberedDisplayDiffBody(displayDiff)
  if (!body) return undefined
  const additions = body.lines.filter((line) => line.startsWith('+')).length
  const deletions = body.lines.filter((line) => line.startsWith('-')).length
  const fallbackLine = normalizeFirstChangedLine(firstChangedLine)
  const oldStart = body.firstOldLine ?? (additions > 0 && deletions === 0 ? Math.max(0, fallbackLine - 1) : fallbackLine)
  const newStart = body.firstNewLine ?? fallbackLine
  const oldRange = deletions > 0 ? `${oldStart},${deletions}` : `${oldStart},0`
  const newRange = additions > 0 ? `${newStart},${additions}` : `${newStart},0`
  const oldPath = kind === 'add' ? '/dev/null' : patchPathLabel(path, 'a')
  const newPath = kind === 'delete' ? '/dev/null' : patchPathLabel(path, 'b')
  const header = [
    `diff --git ${patchPathLabel(path, 'a')} ${patchPathLabel(path, 'b')}`,
    ...(kind === 'add' ? ['new file mode 100644'] : []),
    ...(kind === 'delete' ? ['deleted file mode 100644'] : []),
    `--- ${oldPath}`,
    `+++ ${newPath}`,
    `@@ -${oldRange} +${newRange} @@`,
  ]
  return [...header, ...body.lines, ''].join('\n')
}

function countPatchLines(patch: string | undefined, prefix: '+' | '-'): number | undefined {
  if (!patch) return undefined
  let count = 0
  for (const line of patch.split('\n')) {
    if (!line || line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) continue
    if (line.startsWith(prefix)) count += 1
  }
  return count
}

function isUnifiedPatch(value: string | undefined): boolean {
  return Boolean(value?.trim() && /(^diff --git )|(^--- )|(^@@ )/m.test(value))
}

export function filePatchFromPayload(payload: Record<string, unknown>): NormalizedFilePatch | null {
  const mergedPayload = mergeToolDetails(payload)
  const explicitPatch = stringPayload(mergedPayload.patch)
    || (isUnifiedPatch(stringPayload(mergedPayload.diffString)) ? stringPayload(mergedPayload.diffString) : '')
    || (isUnifiedPatch(stringPayload(mergedPayload.diff)) ? stringPayload(mergedPayload.diff) : '')
  const displayDiff = stringPayload(mergedPayload.displayDiff)
    || stringPayload(mergedPayload.diff)
    || stringPayload(mergedPayload.diffString)
  const sourcePath = mergedPayload.sourcePath ?? mergedPayload.path ?? mergedPayload.file_path ?? mergedPayload.filePath
  const parentRelative = typeof sourcePath === 'string' && sourcePath.startsWith('../')
  const path = normalizePatchPath(sourcePath)
    || (parentRelative ? normalizePatchPath(sourcePath.split('/').at(-1)) : '')
    || inferPatchPathFromUnifiedPatch(explicitPatch)
    || inferPatchPathFromToolText(stringPayload(mergedPayload.text) || textFromToolContent(mergedPayload.content))
  if (!path) return null
  const kind = normalizePatchKind(mergedPayload.kind ?? mergedPayload.status, mergedPayload)
  const firstChangedLine = numberPayload(mergedPayload.firstChangedLine)
  const beforeContent = typeof mergedPayload.beforeFullFileContent === 'string' ? mergedPayload.beforeFullFileContent : undefined
  const afterContent = typeof mergedPayload.afterFullFileContent === 'string'
    ? mergedPayload.afterFullFileContent
    : typeof mergedPayload.content === 'string' && kind === 'add'
      ? mergedPayload.content
      : undefined
  const patch = explicitPatch
    || createPatchFromDisplayDiff(path, kind, displayDiff, firstChangedLine)
    || (afterContent !== undefined && kind === 'add' ? createFullFilePatch(path, 'add', afterContent) : '')
    || (beforeContent !== undefined && kind === 'delete' ? createFullFilePatch(path, 'delete', beforeContent) : '')
    || (beforeContent !== undefined && afterContent !== undefined && kind === 'modify'
      ? createReplacementPatch(path, beforeContent, afterContent, firstChangedLine)
      : '')
    || undefined
  const linesAdded = numberPayload(mergedPayload.linesAdded)
    ?? numberPayload(mergedPayload.additions)
    ?? countPatchLines(patch, '+')
    ?? (kind === 'add' && afterContent !== undefined ? splitPatchContentLines(afterContent).length : undefined)
  const linesRemoved = numberPayload(mergedPayload.linesRemoved)
    ?? numberPayload(mergedPayload.deletions)
    ?? countPatchLines(patch, '-')
    ?? (kind === 'delete' && beforeContent !== undefined ? splitPatchContentLines(beforeContent).length : undefined)
  return {
    path,
    kind,
    ...(typeof sourcePath === 'string' && (sourcePath.startsWith('/') || parentRelative) ? { sourcePath } : {}),
    ...(patch ? { patch } : {}),
    ...(displayDiff && displayDiff !== patch ? { displayDiff } : {}),
    ...(firstChangedLine !== undefined ? { firstChangedLine } : {}),
    ...(linesAdded !== undefined ? { linesAdded } : {}),
    ...(linesRemoved !== undefined ? { linesRemoved } : {}),
    ...(mergedPayload.isBinary === true ? { isBinary: true } : {}),
  }
}

export function filePatchesFromToolCompletion(input: FilePatchToolCompletionInput): NormalizedFilePatch[] {
  if (!isFileEditToolCompletion(input)) return []
  const success = toolSuccessPayload(input.result)
  if (!success) return []
  const args = recordPayload(input.args) ?? {}
  const files = Array.isArray(success.files)
    ? success.files.map(recordPayload).filter((file): file is Record<string, unknown> => Boolean(file))
    : [{ ...args, ...success, ...(input.text !== undefined ? { text: input.text } : {}) }]
  return files
    .map(filePatchFromPayload)
    .filter((file): file is NormalizedFilePatch => file !== null)
}

function filePatchesFromToolEvent(event: AgentToolCallEvent): NormalizedFilePatch[] {
  if (event.subtype !== 'completed') return []
  return filePatchesFromToolCompletion({
    toolName: event.toolName,
    toolLabel: event.toolLabel,
    toolKind: event.tool?.kind,
    args: event.args,
    result: event.result,
  })
}

type FilePatchToolEventInput = {
  args: Record<string, unknown>
  success: Record<string, unknown>
  streamingOutput: string
  tool: AgentToolCallEvent['tool']
}

function filePatchSnapshotScope(payload: Record<string, unknown>): 'turn' | 'item' | undefined {
  return payload.snapshotScope === 'turn' || payload.snapshotScope === 'item'
    ? payload.snapshotScope
    : undefined
}

function filePatchResult(file: NormalizedFilePatch): Record<string, unknown> {
  return {
    path: file.path,
    kind: file.kind,
    ...(file.patch ? { patch: file.patch, diffString: file.patch } : {}),
    ...(file.displayDiff ? { diff: file.displayDiff } : file.patch ? { diff: file.patch } : {}),
    ...(file.firstChangedLine !== undefined ? { firstChangedLine: file.firstChangedLine } : {}),
    ...(file.linesAdded !== undefined ? { linesAdded: file.linesAdded } : {}),
    ...(file.linesRemoved !== undefined ? { linesRemoved: file.linesRemoved } : {}),
    newFile: file.kind === 'add',
  }
}

function filePatchToolEvent(
  event: CanonicalRadiusAgentEvent,
  { args, success, streamingOutput, tool }: FilePatchToolEventInput,
): AgentToolCallEvent {
  const projectPath = stringPayload(event.payload.projectPath).trim()
  return {
    type: 'tool_call',
    subtype: 'streaming',
    runId: event.runId,
    timestampMs: event.createdAt,
    callId: stringPayload(event.payload.toolId, event.parentId ?? event.eventId),
    toolName: stringPayload(event.payload.toolName, 'CodexApplyPatch'),
    toolLabel: stringPayload(event.payload.label, 'Applying patch'),
    args,
    ...(projectPath ? { projectPath } : {}),
    result: { success },
    streamingOutput,
    raw: event,
    __adapter: event.source,
    tool,
  }
}

function projectCanonicalFilePatchEvent(event: CanonicalRadiusAgentEvent): AgentToolCallEvent[] {
  const rawFile = recordPayload(event.payload.file) ?? event.payload
  const file = filePatchFromPayload(rawFile)
  const tool = payloadToolMetadata(event.payload) ?? {
    kind: 'edit',
    protocol: 'native',
    isExploreLike: false,
  }
  const snapshotScope = filePatchSnapshotScope(event.payload)
  const args = recordPayload(event.payload.args) ?? {}
  if (!file) {
    if (!Array.isArray(event.payload.snapshotPaths)) return []
    return [filePatchToolEvent(event, {
      args,
      success: {
        files: [],
        linesAdded: 0,
        linesRemoved: 0,
        snapshotCleared: true,
        ...(snapshotScope ? { snapshotScope } : {}),
      },
      streamingOutput: '',
      tool,
    })]
  }
  const result = filePatchResult(file)
  return [filePatchToolEvent(event, {
    args: { ...args, path: file.path },
    success: {
      ...result,
      files: [result],
      ...(snapshotScope ? { snapshotScope } : {}),
    },
    streamingOutput: file.patch ?? '',
    tool,
  })]
}

export function projectCanonicalRadiusEventToAgentEvents(event: CanonicalRadiusAgentEvent): AgentEvent[] {
  if (event.kind.startsWith('tool.') && event.payload.toolName === 'CodexSubagentActivity'
    && recordPayload(event.payload.args)?.activity === 'interacted') return []
  // Native activity receipts carry the user-facing lifecycle. Keep successful
  // collaboration RPCs in the journal, without empty rows in Worked groups.
  if (event.kind.startsWith('tool.') && event.payload.toolName === 'CodexCollabAgent'
    && event.status !== 'failed' && event.status !== 'cancelled'
    && !recordPayload(event.payload.result)?.error) return []
  const base = {
    runId: event.runId,
    timestampMs: event.createdAt,
    raw: event,
    __adapter: event.source,
  }

  switch (event.kind) {
    case 'turn.started':
    case 'turn.heartbeat':
    case 'message.started':
    case 'transcript.retracted':
      return []

    case 'turn.completed': {
      const result: AgentResultEvent = {
        ...base,
        type: 'result',
        exitCode: numberPayload(event.payload.exitCode) ?? (event.status === 'failed' ? 1 : 0),
      }
      return [result]
    }

    case 'turn.error': {
      const details = recordPayload(event.payload.details)
      const error: AgentErrorEvent = {
        ...base,
        type: 'error',
        message: stringPayload(event.payload.message, 'Agent turn failed.'),
        ...(details ? { details } : {}),
      }
      return [error]
    }

    case 'question.resolved':
      return event.payload.resolution === 'answered' || event.payload.resolution === 'dismissed'
        ? [{ ...base, type: 'question_resolved', itemId: stringPayload(event.payload.itemId), resolution: event.payload.resolution }]
        : []

    case 'message.delta':
    case 'message.completed': {
      const assistant: AgentAssistantEvent = {
        ...base,
        type: 'assistant',
        text: stringPayload(event.payload.text),
        modelCallId: stringPayload(event.payload.itemId, event.parentId ?? event.eventId),
        isFinal: event.kind === 'message.completed',
        ...(event.payload.phase === 'commentary' || event.payload.phase === 'partial_answer' || event.payload.phase === 'final_answer'
          ? { phase: event.payload.phase } : {}),
        ...(event.payload.delivery === 'async' ? { delivery: 'async' } : {}),
        ...(numberPayload(event.payload.startedAtMs) !== undefined
          ? { startedAtMs: numberPayload(event.payload.startedAtMs) } : {}),
        ...(isAsyncQuestions(event.payload.asyncQuestions) ? { asyncQuestions: event.payload.asyncQuestions } : {}),
        ...(isMemoryCitationPayload(event.payload.memoryCitation)
          ? { memoryCitation: event.payload.memoryCitation }
          : {}),
      }
      return [assistant]
    }

    case 'reasoning.started':
    case 'reasoning.delta':
    case 'reasoning.completed': {
      const thinking: AgentThinkingEvent = {
        ...base,
        type: 'thinking',
        subtype: event.kind === 'reasoning.started'
          ? 'started'
          : event.kind === 'reasoning.completed'
            ? 'completed'
            : 'delta',
        text: stringPayload(event.payload.text),
      }
      return [thinking]
    }

    case 'tool.started':
    case 'tool.output.delta':
    case 'tool.completed': {
      // THE legacy-compat chokepoint: journaled-era events carry no
      // row-semantics kind and no provider, so every projected tool event —
      // live or replayed — passes through the upgrade. Kind-declared
      // metadata from current normalizers flows through untouched (bar the
      // provider backfill from the event source).
      const tool = upgradeLegacyToolMetadata(
        stringPayload(event.payload.toolName, 'tool'),
        payloadToolMetadata(event.payload),
        event.source,
        event.payload.args as Record<string, unknown> | undefined,
      )
      const toolCall: AgentToolCallEvent = {
        ...base,
        type: 'tool_call',
        subtype: event.kind === 'tool.started'
          ? 'started'
          : event.kind === 'tool.completed'
            ? event.status === 'cancelled'
              ? 'cancelled'
              : 'completed'
            : 'streaming',
        callId: stringPayload(event.payload.toolId, event.parentId ?? event.eventId),
        toolName: stringPayload(event.payload.toolName, 'tool'),
        toolLabel: stringPayload(event.payload.label, stringPayload(event.payload.toolName, 'Running tool')),
        ...(event.payload.labelAuthoritative === true ? { labelAuthoritative: true } : {}),
        args: event.payload.args as Record<string, unknown> | undefined,
        ...(typeof event.payload.projectPath === 'string' && event.payload.projectPath.trim()
          ? { projectPath: event.payload.projectPath.trim() }
          : {}),
        ...(event.kind === 'tool.output.delta'
          ? { streamingOutput: stringPayload(event.payload.text) }
          : {}),
        ...(event.kind === 'tool.completed'
          ? { result: normalizeToolResult(event.payload.result, event.status) }
          : {}),
        ...(event.payload.planProposal
          ? { planProposal: event.payload.planProposal as AgentToolCallEvent['planProposal'] }
          : {}),
        ...(tool ? { tool } : {}),
      }
      return [toolCall]
    }

    case 'permission.requested': {
      const request = event.payload.request as AgentPermissionRequest | undefined
      if (!request) return []
      const toolName = stringPayload(event.payload.toolName, 'permission')
      const fallbackTool: ToolMetadata = request.kind === 'question'
        ? { kind: 'question', protocol: 'native', isExploreLike: false }
        : { kind: 'terminal', protocol: 'bash', isExploreLike: false }
      const toolCall: AgentToolCallEvent = {
        ...base,
        type: 'tool_call',
        subtype: 'pending',
        callId: stringPayload(event.payload.toolId, request.permissionId),
        toolName,
        toolLabel: request.summary,
        args: { permissionRequest: request },
        requiresApproval: true,
        permissionRequest: request,
        tool: upgradeLegacyToolMetadata(
          toolName,
          payloadToolMetadata(event.payload) ?? fallbackTool,
          event.source,
        ),
      }
      return [toolCall]
    }

    case 'permission.resolved':
    case 'permission.expired':
    case 'permission.cancelled': {
      const request = event.payload.request as AgentPermissionRequest | undefined
      const isQuestion = request?.kind === 'question'
      const mcp = request?.details?.mcp
      // Codex emits a standalone confirmation row. Claude attaches MCP details
      // to the actual tool call, which must remain active until its result arrives.
      const isMcpApproval = Boolean(mcp) && request?.provider === 'codex'
      const decision = stringPayload(event.payload.decision)
      const questionCount = Math.max(request?.questions?.length ?? 0, 1)
      const questionNoun = questionCount === 1 ? 'question' : 'questions'
      const questionLabel = event.kind === 'permission.resolved'
        ? decision === 'deny'
          ? `Skipped ${questionCount} ${questionNoun}`
          : `Asked ${questionCount} ${questionNoun}`
        : event.kind === 'permission.expired'
          ? `${questionCount === 1 ? 'Question' : 'Questions'} timed out`
          : `${questionCount === 1 ? 'Question' : 'Questions'} cancelled`
      const toolName = stringPayload(
        event.payload.toolName,
        isQuestion ? 'CodexRequestUserInput' : isMcpApproval ? 'CodexMcpApproval' : 'permission',
      )
      const fallbackTool: ToolMetadata = isQuestion
        ? { kind: 'question', protocol: 'native', isExploreLike: false }
        : mcp
          ? { kind: 'unknown', protocol: 'mcp', isExploreLike: false, mcp: { serverId: mcp.serverName, toolName: 'approval' } }
          : { kind: 'terminal', protocol: 'bash', isExploreLike: false }
      const toolCall: AgentToolCallEvent = {
        ...base,
        type: 'tool_call',
        subtype: isQuestion || isMcpApproval
          ? event.kind === 'permission.resolved' && decision !== 'deny' ? 'completed' : 'cancelled'
          : event.kind === 'permission.resolved' ? 'started' : 'cancelled',
        callId: stringPayload(event.payload.toolId, stringPayload(event.payload.permissionId, event.eventId)),
        toolName,
        toolLabel: isQuestion ? questionLabel : isMcpApproval
          ? event.kind === 'permission.resolved' && decision !== 'deny' ? 'Approved MCP request' : 'Skipped MCP request'
          : request?.summary ?? 'Permission request',
        labelAuthoritative: isQuestion || isMcpApproval,
        ...(isQuestion ? {
          questionResponse: {
            questions: request.questions ?? [],
            answers: Object.fromEntries(Object.entries(
              event.payload.answers && typeof event.payload.answers === 'object' ? event.payload.answers : {},
            ).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
          },
        } : {}),
        args: request ? { permissionRequest: request } : undefined,
        tool: upgradeLegacyToolMetadata(
          toolName,
          payloadToolMetadata(event.payload) ?? fallbackTool,
          event.source,
        ),
      }
      return [toolCall]
    }

    case 'context.updated': {
      const context: AgentContextEvent = {
        ...base,
        type: 'context',
        subtype: 'updated',
        usedTokens: numberPayload(event.payload.usedTokens),
        maxTokens: numberPayload(event.payload.maxTokens),
        inputTokens: numberPayload(event.payload.inputTokens),
        outputTokens: numberPayload(event.payload.outputTokens),
        cachedTokens: numberPayload(event.payload.cachedTokens),
        contextSource: 'provider',
      }
      return [context]
    }

    case 'file.patch.updated':
      return projectCanonicalFilePatchEvent(event)

    case 'system.notice': {
      const presentation = systemPresentationPayload(event.payload.presentation)
      const details = recordPayload(event.payload.details)
      const system: AgentSystemEvent = {
        ...base,
        type: 'system',
        level: (event.payload.level as AgentSystemEvent['level']) ?? 'info',
        message: stringPayload(event.payload.message),
        display: event.payload.display === 'status' ? 'status' : 'notice',
        ...(presentation ? { presentation } : {}),
        ...(details ? { details } : {}),
      }
      return [system]
    }

    default: {
      const _never: never = event.kind
      return _never
    }
  }
}

export function projectCanonicalRadiusEventsToAgentEvents(events: CanonicalRadiusAgentEvent[]): AgentEvent[] {
  return visibleCanonicalRadiusEvents(events).flatMap((event) => projectCanonicalRadiusEventToAgentEvents(event))
}

/** Retractions remain in the journal; all projections replay the same tombstones. */
export function visibleCanonicalRadiusEvents(events: readonly CanonicalRadiusAgentEvent[]): CanonicalRadiusAgentEvent[] {
  const targets = new Set<string>()
  for (const event of events) {
    if (event.kind !== 'transcript.retracted' || !Array.isArray(event.payload.targets)) continue
    for (const target of event.payload.targets) {
      if (target && typeof target.id === 'string' && typeof target.kind === 'string') {
        targets.add(`${event.source}:${target.kind}:${target.id}`)
      }
    }
  }
  if (!targets.size) return [...events]
  return events.filter((event) => {
    const kind = event.kind.startsWith('message.') ? 'message'
      : event.kind.startsWith('reasoning.') ? 'reasoning'
        : event.kind.startsWith('tool.') ? 'tool' : undefined
    const id = kind === 'tool' ? event.payload.toolId : event.payload.itemId
    return !kind || typeof id !== 'string' || !targets.has(`${event.source}:${kind}:${id}`)
  })
}

export interface AgentEventToRadiusContext {
  conversationId: string
  turnId: string
  runId?: string
  source?: 'pi' | (string & {})
  nextSeq: () => number
}

function eventToolPayload(event: AgentToolCallEvent): Record<string, unknown> {
  const metadata = event.tool
  return {
    toolId: event.callId,
    toolName: event.toolName,
    label: event.toolLabel,
    args: event.args,
    result: event.result,
    text: event.streamingOutput,
    tool: metadata,
    kind: metadata?.kind,
    protocol: metadata?.protocol,
    planProposal: event.planProposal,
  }
}

export function agentEventToCanonicalRadiusEvents(
  event: AgentEvent,
  context: AgentEventToRadiusContext,
): CanonicalRadiusAgentEvent[] {
  const runId = context.runId ?? event.runId
  const createdAt = event.timestampMs ?? Date.now()
  const source = context.source ?? (event.__adapter as 'pi' | undefined) ?? 'pi'
  const mk = (
    kind: RadiusAgentEventKind,
    payload: Record<string, unknown> = {},
    status?: CanonicalRadiusEventStatus,
    parentId?: string,
  ) => createCanonicalRadiusAgentEvent({
    conversationId: context.conversationId,
    turnId: context.turnId,
    seq: context.nextSeq(),
    createdAt,
    kind,
    status,
    source,
    runId,
    payload,
    raw: event,
    parentId,
  })

  switch (event.type) {
    case 'thinking':
      return [mk(
        event.subtype === 'started'
          ? 'reasoning.started'
          : event.subtype === 'completed'
            ? 'reasoning.completed'
            : 'reasoning.delta',
        { text: event.text },
      )]

    case 'question_resolved':
      return [mk('question.resolved', { itemId: event.itemId, resolution: event.resolution })]

    case 'assistant':
      return [mk(event.isFinal ? 'message.completed' : 'message.delta', {
        itemId: event.modelCallId,
        text: event.text,
        role: 'assistant',
        ...(event.phase ? { phase: event.phase } : {}),
        ...(event.delivery ? { delivery: event.delivery } : {}),
        ...(event.startedAtMs !== undefined ? { startedAtMs: event.startedAtMs } : {}),
        ...(event.memoryCitation ? { memoryCitation: event.memoryCitation } : {}),
        ...(event.asyncQuestions ? { asyncQuestions: event.asyncQuestions } : {}),
      })]

    case 'tool_call': {
      if (event.permissionRequest) {
        return [mk('permission.requested', {
          permissionId: event.permissionRequest.permissionId,
          toolId: event.callId,
          toolName: event.toolName,
          request: event.permissionRequest,
        }, 'blocked', event.callId)]
      }
      const payload = eventToolPayload(event)
      if (event.subtype === 'streaming') return [mk('tool.output.delta', payload, 'running', event.callId)]
      if (event.subtype === 'completed' || event.subtype === 'cancelled' || event.subtype === 'skipped') {
        const completed = mk('tool.completed', payload, event.subtype === 'cancelled' || event.subtype === 'skipped' ? 'cancelled' : 'completed', event.callId)
        if (event.subtype !== 'completed') return [completed]
        const filePatchEvents = filePatchesFromToolEvent(event).map((file) => mk('file.patch.updated', {
          toolId: event.callId,
          toolName: event.toolName,
          file,
        }, 'completed', event.callId))
        return [completed, ...filePatchEvents]
      }
      return [mk('tool.started', payload, event.subtype === 'pending' ? 'blocked' : 'running', event.callId)]
    }

    case 'context':
      return [mk('context.updated', {
        usedTokens: event.usedTokens,
        maxTokens: event.maxTokens,
        inputTokens: event.inputTokens,
        outputTokens: event.outputTokens,
        cachedTokens: event.cachedTokens,
      })]

    case 'result':
      return [mk('turn.completed', { exitCode: event.exitCode }, event.exitCode && event.exitCode !== 0 ? 'failed' : 'completed')]

    case 'system':
      return [mk('system.notice', {
        level: event.level,
        message: event.message,
        display: event.display,
        ...(event.presentation ? { presentation: event.presentation } : {}),
        ...(event.details ? { details: event.details } : {}),
      })]

    case 'error':
      return [mk('turn.error', {
        message: event.message,
        ...(event.details ? { details: event.details } : {}),
      }, 'failed')]

    case 'log': {
      const payload: Record<string, unknown> = {
        toolId: `log-${createdAt}`,
        toolName: 'log',
        label: event.source,
        text: event.text,
        tool: {
          kind: 'terminal' satisfies ToolKind,
          protocol: 'bash' satisfies ToolProtocol,
          isExploreLike: false,
        },
      }
      return [mk('tool.output.delta', payload, 'running')]
    }

    case 'unknown':
      return [mk('system.notice', { level: 'info', message: event.originalType })]
  }
}
