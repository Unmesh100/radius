import type { AgentEvent } from './types'
import type { AgentEventItem, AgentRunEntry } from './output-types'
import type { ContextWindowState } from '../context/types'
import type { InterleavedToolGrouping } from './legacy-harness-compat'
import { normalizePlanStepStatus, type PlanStepStatus } from './plan-step-status'
import { IncrementalAgentProcessor } from '../IncrementalAgentProcessor'
import {
  projectCanonicalRadiusEventToAgentEvents,
  visibleCanonicalRadiusEvents,
  type CanonicalRadiusAgentEvent,
} from './canonical-radius-events'

export interface RadiusAgentEventReducerState {
  turnId: string | null
  lastSeq: number
  events: CanonicalRadiusAgentEvent[]
  agentEvents: AgentEvent[]
  agentItems: AgentEventItem[]
  agentRuns: AgentRunEntry[]
  assistantText: string
  tools: RadiusReducedToolState[]
  planProgress: RadiusReducedPlanProgress[]
  permissions: RadiusReducedPermissionState[]
  fileChanges: RadiusReducedFileChange[]
  fileChangeSummary: RadiusReducedFileChangeSummary
  contextState: ContextWindowState | null
  pendingPermissionIds: string[]
  terminalStatus: 'idle' | 'running' | 'completed' | 'failed' | 'cancelled'
}

export interface RadiusReducedToolState {
  toolId: string
  name: string
  label: string
  status: 'queued' | 'running' | 'blocked' | 'completed' | 'failed' | 'cancelled' | 'expired'
  args?: Record<string, unknown>
  output: string
  result?: unknown
  lastSeq: number
  lastEventId: string
}

export type RadiusReducedPlanStepStatus = PlanStepStatus

export interface RadiusReducedPlanStep {
  id: string
  content: string
  status: RadiusReducedPlanStepStatus
}

export interface RadiusReducedPlanProgress {
  turnId: string
  key: string
  /** Tool calls whose applied mutations are represented by this plan. */
  contributingToolIds: string[]
  steps: RadiusReducedPlanStep[]
  totalCount: number
  completedCount: number
  currentStepIndex: number
  lastSeq: number
}

export interface RadiusReducedPermissionState {
  permissionId: string
  toolId?: string
  status: 'blocked' | 'completed' | 'cancelled' | 'expired'
  request?: unknown
  decision?: unknown
  guidance?: unknown
  lastSeq: number
}

export interface RadiusReducedFileChange {
  eventId: string
  turnId: string
  toolId?: string
  snapshotScope: 'item' | 'turn'
  path: string
  kind: string
  linesAdded: number
  linesRemoved: number
  patch?: string
  seq: number
}

export interface RadiusReducedFileChangeSummary {
  filesChanged: number
  linesAdded: number
  linesRemoved: number
}

export function createRadiusAgentEventReducerState(): RadiusAgentEventReducerState {
  return {
    turnId: null,
    lastSeq: 0,
    events: [],
    agentEvents: [],
    agentItems: [],
    agentRuns: [],
    assistantText: '',
    tools: [],
    planProgress: [],
    permissions: [],
    fileChanges: [],
    fileChangeSummary: {
      filesChanged: 0,
      linesAdded: 0,
      linesRemoved: 0,
    },
    contextState: null,
    pendingPermissionIds: [],
    terminalStatus: 'idle',
  }
}

export class RadiusAgentEventReducer {
  private readonly eventsById = new Map<string, CanonicalRadiusAgentEvent>()
  private orderedEvents: CanonicalRadiusAgentEvent[] = []
  private indexedEvents = 0
  private readonly runMetadata = new Map<string, {
    turnIds: Set<string>
    revision: number
    eventCount: number
    parentTurnIndex?: number
  }>()
  private agentEvents: AgentEvent[] = []
  private readonly processor = new IncrementalAgentProcessor()
  private readonly assistantSegmentOrder: string[] = []
  private readonly assistantSeenSegments = new Set<string>()
  private readonly assistantFinalTextBySegment = new Map<string, string>()
  private readonly assistantTextBySegment = new Map<string, string>()
  private assistantText = ''
  private readonly toolsById = new Map<string, RadiusReducedToolState>()
  private readonly planProgressByTurnId = new Map<string, RadiusReducedPlanProgress>()
  private readonly permissionsById = new Map<string, RadiusReducedPermissionState>()
  private readonly fileChangesByKey = new Map<string, RadiusReducedFileChange>()
  private readonly turnsWithTurnSnapshots = new Set<string>()
  private latestContextState: ContextWindowState | null = null
  private latestTurnId: string | null = null
  private readonly lastSeqByTurnId = new Map<string, number>()
  private terminalStatus: RadiusAgentEventReducerState['terminalStatus'] = 'idle'
  /**
   * Harness-declared interleaved grouping modes, read from `turn.started`
   * payloads (stamped by chat-turn-service from the manifest), keyed by
   * runId so mixed-provider conversations group each turn under its own
   * harness's mode. Absent on old journals, where the processor falls back
   * to the legacy source map keyed by each event's adapter.
   */
  private readonly interleavedToolGroupingByRunId = new Map<string, InterleavedToolGrouping>()
  private interleavedToolGroupingDirty = false
  private cachedInterleavedToolGroupingRecord: Record<string, InterleavedToolGrouping> | undefined = undefined
  private toolsDirty = false
  private pendingTailToolUpdate: RadiusReducedToolState | null = null
  private cachedTools: RadiusReducedToolState[] = []
  private planProgressDirty = false
  private cachedPlanProgress: RadiusReducedPlanProgress[] = []
  private permissionsDirty = false
  private cachedPermissions: RadiusReducedPermissionState[] = []
  private cachedPendingPermissionIds: string[] = []
  private fileChangesDirty = false
  private cachedFileChanges: RadiusReducedFileChange[] = []
  private cachedFileChangeSummary: RadiusReducedFileChangeSummary = {
    filesChanged: 0,
    linesAdded: 0,
    linesRemoved: 0,
  }
  private state = createRadiusAgentEventReducerState()
  private readonly retractionEvents: CanonicalRadiusAgentEvent[] = []

  // Host and page both decorate runs with journal coordinates. Index the
  // ordered log lazily so reducers used only for text never pay for this.
  // Resolve turn indexes at read time because hints can arrive after events.
  getRunMetadata(runId: string, turnIndexByTurnId: ReadonlyMap<string, number>) {
    while (this.indexedEvents < this.orderedEvents.length) {
      const event = this.orderedEvents[this.indexedEvents++]
      let entry = this.runMetadata.get(event.runId)
      if (!entry) {
        entry = { turnIds: new Set(), revision: 0, eventCount: 0 }
        this.runMetadata.set(event.runId, entry)
      }
      entry.turnIds.add(event.turnId)
      entry.revision = Math.max(entry.revision, event.seq)
      entry.eventCount++
      if (event.kind === 'turn.started' && event.payload.origin === 'agent') {
        const parent = event.payload.parentTurnIndex
        if (typeof parent === 'number' && Number.isFinite(parent)) {
          entry.parentTurnIndex = Math.max(0, Math.floor(parent))
        }
      }
    }
    const entry = this.runMetadata.get(runId)
    if (!entry) return undefined
    let turnIndex: number | undefined
    for (const id of entry.turnIds) {
      turnIndex = turnIndexByTurnId.get(id)
      if (turnIndex !== undefined) break
    }
    return {
      turnId: entry.turnIds.values().next().value,
      turnIndex,
      parentTurnIndex: entry.parentTurnIndex,
      revision: entry.revision,
      eventCount: entry.eventCount,
    }
  }

  getState(): RadiusAgentEventReducerState {
    return {
      ...this.state,
      events: this.state.events.slice(),
      agentEvents: this.state.agentEvents.slice(),
      agentItems: this.state.agentItems.slice(),
      agentRuns: this.state.agentRuns.map((run) => ({ ...run, items: run.items.slice() })),
      tools: this.state.tools.map((tool) => ({ ...tool })),
      planProgress: this.state.planProgress.map((plan) => ({
        ...plan,
        contributingToolIds: plan.contributingToolIds.slice(),
        steps: plan.steps.map((step) => ({ ...step })),
      })),
      permissions: this.state.permissions.map((permission) => ({ ...permission })),
      fileChanges: this.state.fileChanges.map((file) => ({ ...file })),
      fileChangeSummary: { ...this.state.fileChangeSummary },
      pendingPermissionIds: this.state.pendingPermissionIds.slice(),
      contextState: this.state.contextState ? { ...this.state.contextState } : null,
    }
  }

  reset(): void {
    this.eventsById.clear()
    this.retractionEvents.length = 0
    this.orderedEvents = []
    this.agentEvents = []
    this.processor.reset()
    this.resetReducedState()
    this.state = createRadiusAgentEventReducerState()
  }

  apply(events: CanonicalRadiusAgentEvent[], options: { isStreaming?: boolean } = {}): RadiusAgentEventReducerState {
    this.applyInternal(events, options)
    return this.getState()
  }

  /**
   * Apply events and expose the reducer-owned snapshot without cloning its
   * potentially large event arrays. Callers must treat the result as immutable
   * and consume it before the next apply/reset.
   */
  applyRetained(
    events: CanonicalRadiusAgentEvent[],
    options: { isStreaming?: boolean } = {},
  ): Readonly<RadiusAgentEventReducerState> {
    this.applyInternal(events, options)
    return this.state
  }

  private applyInternal(
    events: CanonicalRadiusAgentEvent[],
    options: { isStreaming?: boolean },
  ): void {
    const uniqueNewEvents: CanonicalRadiusAgentEvent[] = []
    for (const event of events) {
      if (this.eventsById.has(event.eventId)) continue
      this.eventsById.set(event.eventId, event)
      uniqueNewEvents.push(event)
    }
    if (uniqueNewEvents.length === 0) return

    const orderedNewEvents = uniqueNewEvents.length > 1
      ? uniqueNewEvents.slice().sort(compareCanonicalEvents)
      : uniqueNewEvents
    const lastOrderedEvent = this.orderedEvents[this.orderedEvents.length - 1]
    let canAppend = true
    if (lastOrderedEvent && compareCanonicalEvents(lastOrderedEvent, orderedNewEvents[0]) > 0) {
      canAppend = false
    } else if (orderedNewEvents.length > 1) {
      for (let i = 1; i < orderedNewEvents.length; i++) {
        if (compareCanonicalEvents(orderedNewEvents[i - 1], orderedNewEvents[i]) > 0) {
          canAppend = false
          break
        }
      }
    }

    let hasNewRetractions = false
    for (let i = 0; i < orderedNewEvents.length; i++) {
      const event = orderedNewEvents[i]
      if (event.kind === 'transcript.retracted') {
        hasNewRetractions = true
        this.retractionEvents.push(event)
      }
    }
    if (canAppend && !hasNewRetractions) {
      for (let i = 0; i < orderedNewEvents.length; i++) {
        this.orderedEvents.push(orderedNewEvents[i])
      }
      if (this.retractionEvents.length === 0) {
        for (let i = 0; i < orderedNewEvents.length; i++) {
          const event = orderedNewEvents[i]
          const projected = projectCanonicalRadiusEventToAgentEvents(event)
          for (let j = 0; j < projected.length; j++) {
            this.agentEvents.push(projected[j])
          }
          this.applyReducedEvent(event)
        }
      } else {
        const visible = visibleCanonicalRadiusEvents([...this.retractionEvents, ...orderedNewEvents])
        for (let i = 0; i < visible.length; i++) {
          const event = visible[i]
          if (event.kind === 'transcript.retracted') continue
          const projected = projectCanonicalRadiusEventToAgentEvents(event)
          for (let j = 0; j < projected.length; j++) {
            this.agentEvents.push(projected[j])
          }
          this.applyReducedEvent(event)
        }
      }
    } else {
      // Out-of-order arrival (e.g. a fast turn ends before the surface
      // subscribes: the live push lands turn.completed first and the resume
      // backfill delivers the earlier events after it). Rebuild from scratch —
      // processor.reset() must leave no residue or re-fed events duplicate.
      this.orderedEvents = Array.from(this.eventsById.values()).sort(compareCanonicalEvents)
      const visible = visibleCanonicalRadiusEvents(this.orderedEvents)
      this.agentEvents = []
      this.processor.reset()
      this.resetReducedState()
      for (let i = 0; i < visible.length; i++) {
        const event = visible[i]
        const projected = projectCanonicalRadiusEventToAgentEvents(event)
        for (let j = 0; j < projected.length; j++) {
          this.agentEvents.push(projected[j])
        }
        this.applyReducedEvent(event)
      }
    }

    // Tombstoned events still advance the durable stream cursor.
    for (let i = 0; i < orderedNewEvents.length; i++) {
      const event = orderedNewEvents[i]
      this.lastSeqByTurnId.set(event.turnId, Math.max(this.lastSeqByTurnId.get(event.turnId) ?? 0, event.seq))
    }

    if (this.interleavedToolGroupingDirty) {
      this.cachedInterleavedToolGroupingRecord = this.interleavedToolGroupingByRunId.size
        ? Object.fromEntries(this.interleavedToolGroupingByRunId)
        : undefined
      this.interleavedToolGroupingDirty = false
    }

    const ordered = this.orderedEvents
    const processed = this.processor.processEvents(this.agentEvents, {
      isStreaming: options.isStreaming ?? false,
      ...(this.cachedInterleavedToolGroupingRecord
        ? { interleavedToolGroupingByRunId: this.cachedInterleavedToolGroupingRecord }
        : {}),
    })
    if (this.toolsDirty) {
      this.cachedTools = Array.from(this.toolsById.values()).sort((a, b) => a.lastSeq - b.lastSeq)
      this.toolsDirty = false
      this.pendingTailToolUpdate = null
    } else if (this.pendingTailToolUpdate) {
      const nextTools = this.cachedTools.slice()
      nextTools[nextTools.length - 1] = this.pendingTailToolUpdate
      this.cachedTools = nextTools
      this.pendingTailToolUpdate = null
    }
    if (this.planProgressDirty) {
      this.cachedPlanProgress = Array.from(this.planProgressByTurnId.values()).sort((a, b) => a.lastSeq - b.lastSeq)
      this.planProgressDirty = false
    }
    if (this.permissionsDirty) {
      this.cachedPermissions = Array.from(this.permissionsById.values()).sort((a, b) => a.lastSeq - b.lastSeq)
      this.cachedPendingPermissionIds = this.cachedPermissions
        .filter((permission) => permission.status === 'blocked')
        .map((permission) => permission.permissionId)
      this.permissionsDirty = false
    }
    if (this.fileChangesDirty) {
      const allFileChanges = Array.from(this.fileChangesByKey.values()).sort((a, b) => a.seq - b.seq)
      this.cachedFileChanges = allFileChanges.filter((file) => (
        file.snapshotScope === 'turn' || !this.turnsWithTurnSnapshots.has(file.turnId)
      ))
      this.cachedFileChangeSummary = summarizeFileChanges(this.cachedFileChanges)
      this.fileChangesDirty = false
    }
    const latestTurnId = this.latestTurnId

    this.state = {
      turnId: latestTurnId,
      lastSeq: latestTurnId ? this.lastSeqByTurnId.get(latestTurnId) ?? 0 : 0,
      events: ordered,
      agentEvents: this.agentEvents,
      agentItems: processed.items,
      agentRuns: processed.runs,
      assistantText: this.assistantText,
      tools: this.cachedTools,
      planProgress: this.cachedPlanProgress,
      permissions: this.cachedPermissions,
      fileChanges: this.cachedFileChanges,
      fileChangeSummary: this.cachedFileChangeSummary,
      contextState: this.latestContextState,
      pendingPermissionIds: this.cachedPendingPermissionIds,
      terminalStatus: ordered.length > 0 ? this.terminalStatus : 'idle',
    }

  }

  private resetReducedState(): void {
    this.runMetadata.clear()
    this.indexedEvents = 0
    this.assistantSegmentOrder.length = 0
    this.assistantSeenSegments.clear()
    this.assistantFinalTextBySegment.clear()
    this.assistantTextBySegment.clear()
    this.assistantText = ''
    this.toolsById.clear()
    this.planProgressByTurnId.clear()
    this.permissionsById.clear()
    this.fileChangesByKey.clear()
    this.turnsWithTurnSnapshots.clear()
    this.latestContextState = null
    this.latestTurnId = null
    this.lastSeqByTurnId.clear()
    this.terminalStatus = 'idle'
    this.interleavedToolGroupingByRunId.clear()
    this.interleavedToolGroupingDirty = false
    this.cachedInterleavedToolGroupingRecord = undefined
    this.toolsDirty = false
    this.pendingTailToolUpdate = null
    this.cachedTools = []
    this.planProgressDirty = false
    this.cachedPlanProgress = []
    this.permissionsDirty = false
    this.cachedPermissions = []
    this.cachedPendingPermissionIds = []
    this.fileChangesDirty = false
    this.cachedFileChanges = []
    this.cachedFileChangeSummary = {
      filesChanged: 0,
      linesAdded: 0,
      linesRemoved: 0,
    }
  }

  private applyReducedEvent(event: CanonicalRadiusAgentEvent): void {
    if (this.latestTurnId !== event.turnId) {
      this.latestTurnId = event.turnId
      this.terminalStatus = 'running'
    } else if (this.terminalStatus === 'idle') {
      this.terminalStatus = 'running'
    }
    this.lastSeqByTurnId.set(
      event.turnId,
      Math.max(this.lastSeqByTurnId.get(event.turnId) ?? 0, event.seq),
    )

    // Exhaustive over RadiusAgentEventKind: a new event kind must be classified
    // here (even as an explicit no-op) or it is a compile error — no kind can be
    // silently dropped from the reduced state.
    switch (event.kind) {
      case 'question.resolved':
      case 'transcript.retracted':
        // The item processor carries the durable question resolution.
        return
      case 'message.delta':
      case 'message.completed': {
        const segmentId = stringValue(event.payload.itemId, event.parentId ?? event.eventId)
        if (!this.assistantSeenSegments.has(segmentId)) {
          this.assistantSeenSegments.add(segmentId)
          this.assistantSegmentOrder.push(segmentId)
        }
        const text = stringValue(event.payload.text)
        if (text) {
          if (event.kind === 'message.completed') {
            this.assistantFinalTextBySegment.set(segmentId, text)
            this.updateAssistantTextSegment(segmentId, text)
          } else if (!this.assistantFinalTextBySegment.has(segmentId)) {
            this.appendAssistantTextSegment(segmentId, text)
          }
        }
        return
      }
      case 'context.updated':
        this.latestContextState = contextStateFromEvent(event)
        return
      case 'permission.requested':
      case 'permission.resolved':
      case 'permission.expired':
      case 'permission.cancelled':
        this.applyPermissionEvent(event)
        return
      case 'tool.started':
      case 'tool.output.delta':
      case 'tool.completed':
        this.applyToolEvent(event)
        this.applyPlanProgressEvent(event)
        return
      case 'file.patch.updated': {
        const snapshotScope = event.payload.snapshotScope === 'turn' ? 'turn' : 'item'
        if (snapshotScope === 'turn') this.turnsWithTurnSnapshots.add(event.turnId)
        const toolId = stringValue(event.payload.toolId, event.parentId)
        const scopeKey = snapshotScope === 'turn'
          ? `turn:${event.turnId}`
          : toolId
            ? `tool:${toolId}`
            : `event:${event.eventId}`
        const snapshotPaths = Array.isArray(event.payload.snapshotPaths)
          ? new Set(event.payload.snapshotPaths.filter((path): path is string => typeof path === 'string'))
          : null
        if (snapshotPaths) {
          for (const [key, existing] of this.fileChangesByKey) {
            if (key.startsWith(`${scopeKey}\0`) && !snapshotPaths.has(existing.path)) {
              this.fileChangesByKey.delete(key)
            }
          }
        }
        const fileChange = reduceFileChangeEvent(event)
        if (fileChange) {
          const key = `${scopeKey}\0${fileChange.path}`
          this.fileChangesByKey.set(key, fileChange)
        }
        this.fileChangesDirty = true
        return
      }
      case 'turn.completed':
      case 'turn.error':
        this.terminalStatus = terminalStatusFromEvent(event)
        return
      // Intentionally not tracked in the reduced state (no-ops, but explicit so
      // the exhaustiveness check holds): lifecycle/heartbeat, message/reasoning
      // start markers, and reasoning/system rows handled by the processor layer.
      case 'turn.started': {
        const transcript = (event.payload as { transcript?: { interleavedTools?: unknown } } | undefined)?.transcript
        const mode = transcript?.interleavedTools
        if (mode === 'all' || mode === 'explore-and-edits') {
          if (this.interleavedToolGroupingByRunId.get(event.runId) !== mode) {
            this.interleavedToolGroupingByRunId.set(event.runId, mode)
            this.interleavedToolGroupingDirty = true
          }
        }
        return
      }
      case 'turn.heartbeat':
      case 'message.started':
      case 'reasoning.started':
      case 'reasoning.delta':
      case 'reasoning.completed':
      case 'system.notice':
        return
      default: {
        const _exhaustive: never = event.kind
        void _exhaustive
        return
      }
    }
  }

  private applyPermissionEvent(event: CanonicalRadiusAgentEvent): void {
    const toolId = stringValue(event.payload.toolId, event.parentId ?? event.eventId)
    const existingTool = this.toolsById.get(toolId)
    const request = objectValue(event.payload.request)
    this.toolsById.set(toolId, {
      toolId,
      name: stringValue(event.payload.toolName, existingTool?.name ?? 'permission'),
      label: existingTool?.label ?? stringValue(request?.summary, 'Permission request'),
      status: event.kind === 'permission.requested'
        ? 'blocked'
        : event.kind === 'permission.resolved'
          ? existingTool?.status === 'blocked'
            ? 'running'
            : existingTool?.status ?? 'running'
          : event.kind === 'permission.expired'
            ? 'expired'
            : 'cancelled',
      args: existingTool?.args,
      output: existingTool?.output ?? '',
      result: existingTool?.result,
      lastSeq: event.seq,
      lastEventId: event.eventId,
    })

    const permissionId = stringValue(event.payload.permissionId, event.eventId)
    const existingPermission = this.permissionsById.get(permissionId)
    this.permissionsById.set(permissionId, {
      permissionId,
      toolId: stringValue(event.payload.toolId, existingPermission?.toolId),
      status: event.kind === 'permission.requested'
        ? 'blocked'
        : event.kind === 'permission.resolved'
          ? 'completed'
          : event.kind === 'permission.expired'
            ? 'expired'
            : 'cancelled',
      request: event.payload.request ?? existingPermission?.request,
      decision: event.payload.decision ?? existingPermission?.decision,
      guidance: event.payload.guidance ?? existingPermission?.guidance,
      lastSeq: event.seq,
    })
    this.toolsDirty = true
    this.pendingTailToolUpdate = null
    this.permissionsDirty = true
  }

  private applyToolEvent(event: CanonicalRadiusAgentEvent): void {
    const toolId = stringValue(event.payload.toolId, event.parentId ?? event.eventId)
    const existing = this.toolsById.get(toolId)
    const status = event.status
      ?? (event.kind === 'tool.completed'
        ? 'completed'
        : event.kind === 'tool.started' || event.kind === 'tool.output.delta'
          ? 'running'
          : existing?.status ?? 'running')
    const next: RadiusReducedToolState = {
      toolId,
      name: stringValue(event.payload.toolName, existing?.name ?? 'tool'),
      label: stringValue(event.payload.label, existing?.label ?? stringValue(event.payload.toolName, 'Running tool')),
      status,
      args: objectValue(event.payload.args) ?? existing?.args,
      output: existing?.output ?? '',
      result: existing?.result,
      lastSeq: event.seq,
      lastEventId: event.eventId,
    }
    if (event.kind === 'tool.output.delta') {
      next.output += stringValue(event.payload.text)
    }
    if (event.kind === 'tool.completed') {
      next.result = event.payload.result
    }
    this.toolsById.set(toolId, next)
    if (!this.toolsDirty && this.cachedTools.length > 0) {
      const last = this.cachedTools[this.cachedTools.length - 1]
      if (
        last.toolId === toolId &&
        next.lastSeq >= last.lastSeq &&
        (!this.pendingTailToolUpdate || this.pendingTailToolUpdate.toolId === toolId)
      ) {
        this.pendingTailToolUpdate = next
        return
      }
    }
    this.toolsDirty = true
    this.pendingTailToolUpdate = null
  }

  private applyPlanProgressEvent(event: CanonicalRadiusAgentEvent): void {
    const snapshot = planSnapshotFromEvent(event)
    if (snapshot) {
      const toolId = stringValue(event.payload.toolId, event.parentId ?? event.eventId)
      const existing = this.planProgressByTurnId.get(event.turnId)
      this.planProgressByTurnId.set(event.turnId, buildPlanProgress({
        turnId: event.turnId,
        key: toolId,
        contributingToolIds: appendUnique(existing?.contributingToolIds ?? [], toolId),
        steps: snapshot.steps,
        totalCount: snapshot.totalCount,
        lastSeq: event.seq,
      }))
      this.planProgressDirty = true
    }

    const mutation = planMutationFromEvent(event)
    if (!mutation) return

    const existing = this.planProgressByTurnId.get(event.turnId)
    const toolId = stringValue(event.payload.toolId, event.parentId ?? event.eventId)
    const steps = existing?.steps.map((step) => ({ ...step })) ?? []
    const stepIndex = steps.findIndex((step) => step.id === mutation.id)

    if (mutation.operation === 'remove') {
      if (stepIndex < 0) return
      steps.splice(stepIndex, 1)
    } else if (stepIndex >= 0) {
      const current = steps[stepIndex]
      steps[stepIndex] = {
        ...current,
        ...(mutation.content ? { content: mutation.content } : {}),
        ...(mutation.status ? { status: mutation.status } : {}),
      }
    } else {
      if (!mutation.content) return
      steps.push({
        id: mutation.id,
        content: mutation.content,
        status: mutation.status ?? 'pending',
      })
    }

    if (steps.length === 0) {
      this.planProgressByTurnId.delete(event.turnId)
      this.planProgressDirty = true
      return
    }

    this.planProgressByTurnId.set(event.turnId, buildPlanProgress({
      turnId: event.turnId,
      key: existing?.key ?? `plan:${event.turnId}`,
      contributingToolIds: appendUnique(existing?.contributingToolIds ?? [], toolId),
      steps,
      totalCount: mutation.operation === 'remove'
        ? steps.length
        : existing
          ? Math.max(existing.totalCount, steps.length)
          : steps.length,
      lastSeq: event.seq,
    }))
    this.planProgressDirty = true
  }

  private appendAssistantTextSegment(segmentId: string, appendedText: string): void {
    const previousText = this.assistantTextBySegment.get(segmentId) ?? ''
    this.assistantTextBySegment.set(segmentId, previousText + appendedText)
    if (this.assistantSegmentOrder[this.assistantSegmentOrder.length - 1] === segmentId) {
      this.assistantText += appendedText
      return
    }
    this.assistantText = this.assistantSegmentOrder
      .map((id) => this.assistantTextBySegment.get(id) ?? '')
      .join('')
  }

  private updateAssistantTextSegment(
    segmentId: string,
    nextText: string,
  ): void {
    const previousText = this.assistantTextBySegment.get(segmentId) ?? ''
    this.assistantTextBySegment.set(segmentId, nextText)
    const isLastSegment = this.assistantSegmentOrder[this.assistantSegmentOrder.length - 1] === segmentId
    if (isLastSegment && this.assistantText.endsWith(previousText)) {
      const prefixLength = this.assistantText.length - previousText.length
      this.assistantText = `${this.assistantText.slice(0, prefixLength)}${nextText}`
      return
    }
    this.assistantText = this.assistantSegmentOrder
      .map((id) => this.assistantTextBySegment.get(id) ?? '')
      .join('')
  }
}

function compareCanonicalEvents(a: CanonicalRadiusAgentEvent, b: CanonicalRadiusAgentEvent): number {
  if (a.conversationId !== b.conversationId) return a.conversationId.localeCompare(b.conversationId)
  if (a.turnId === b.turnId) return a.seq - b.seq
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt
  return a.turnId.localeCompare(b.turnId)
}

function stringValue(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function numberValue(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function planStepContent(value: Record<string, unknown>): string {
  for (const candidate of [value.content, value.step, value.subject]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  return ''
}

function planSnapshotFromEvent(event: CanonicalRadiusAgentEvent): {
  steps: RadiusReducedPlanStep[]
  totalCount: number
} | null {
  const args = objectValue(event.payload.args)
  const result = objectValue(event.payload.result)
  const success = objectValue(result?.success)
  const todos = Array.isArray(success?.todos)
    ? success.todos
    : Array.isArray(args?.todos)
      ? args.todos
      : null
  if (!todos || todos.length === 0) return null

  const toolName = stringValue(event.payload.toolName).toLowerCase()
  const tool = objectValue(event.payload.tool)
  const isPlanTool = tool?.kind === 'todos'
    || toolName === 'codexplan'
    || toolName === 'todowrite'
    || toolName === 'todoread'
  if (!isPlanTool) return null

  const steps = todos.flatMap<RadiusReducedPlanStep>((value, index) => {
    const record = objectValue(value)
    if (!record) return []
    const content = planStepContent(record)
    if (!content) return []
    return [{
      id: stringValue(record.id, `${stringValue(event.payload.toolId, event.eventId)}-step-${index}`),
      content,
      status: normalizePlanStepStatus(record.status),
    }]
  })
  if (steps.length === 0) return null

  const explicitTotal = Number(success?.totalCount ?? args?.totalCount)
  return {
    steps,
    totalCount: Number.isFinite(explicitTotal) && explicitTotal > 0
      ? Math.max(steps.length, explicitTotal)
      : steps.length,
  }
}

function planMutationFromEvent(event: CanonicalRadiusAgentEvent): {
  operation: 'upsert' | 'remove'
  id: string
  content?: string
  status?: RadiusReducedPlanStepStatus
} | null {
  // Incremental mutations describe confirmed provider state. Never apply
  // speculative starts or terminal failures, even if an adapter accidentally
  // attached a mutation payload to them.
  if (
    event.kind !== 'tool.completed'
    || event.status === 'failed'
    || event.status === 'cancelled'
  ) {
    return null
  }
  const mutation = objectValue(event.payload.planMutation)
  if (!mutation) return null
  const id = stringValue(mutation.id)
  if (!id) return null
  const operation = mutation.operation === 'remove' ? 'remove' : 'upsert'
  const content = typeof mutation.content === 'string' && mutation.content.trim()
    ? mutation.content.trim()
    : undefined
  const status = typeof mutation.status === 'string'
    ? normalizePlanStepStatus(mutation.status)
    : undefined
  return { operation, id, content, status }
}

function buildPlanProgress(args: {
  turnId: string
  key: string
  contributingToolIds: string[]
  steps: RadiusReducedPlanStep[]
  totalCount: number
  lastSeq: number
}): RadiusReducedPlanProgress {
  const completedCount = args.steps.filter((step) => step.status === 'completed').length
  const inProgressIndex = args.steps.findIndex((step) => step.status === 'in_progress')
  const nextPendingIndex = args.steps.findIndex((step) => step.status === 'pending')
  const currentStepIndex = inProgressIndex >= 0
    ? inProgressIndex
    : nextPendingIndex >= 0
      ? nextPendingIndex
      : args.steps.length - 1
  return {
    turnId: args.turnId,
    key: args.key,
    contributingToolIds: args.contributingToolIds,
    steps: args.steps,
    totalCount: args.totalCount,
    completedCount,
    currentStepIndex,
    lastSeq: args.lastSeq,
  }
}

function appendUnique(values: string[], value: string): string[] {
  return values.includes(value) ? values.slice() : [...values, value]
}

function contextStateFromEvent(event: CanonicalRadiusAgentEvent): ContextWindowState {
  const usedTokens = numberValue(event.payload.usedTokens)
  const maxTokens = numberValue(event.payload.maxTokens)
  return {
    tokensUsed: usedTokens,
    tokenLimit: maxTokens,
    percentageRemaining: maxTokens > 0
      ? Math.max(0, 100 - (usedTokens / maxTokens) * 100)
      : 100,
    inputTokens: typeof event.payload.inputTokens === 'number' ? event.payload.inputTokens : undefined,
    outputTokens: typeof event.payload.outputTokens === 'number' ? event.payload.outputTokens : undefined,
    cachedTokens: typeof event.payload.cachedTokens === 'number' ? event.payload.cachedTokens : undefined,
    source: 'provider',
    updatedAtMs: event.createdAt,
    messagesToCompact: 0,
  }
}

function terminalStatusFromEvent(event: CanonicalRadiusAgentEvent): RadiusAgentEventReducerState['terminalStatus'] {
  if (event.kind === 'turn.error' || event.status === 'failed') return 'failed'
  if (event.status === 'cancelled') return 'cancelled'
  return 'completed'
}

function reduceFileChangeEvent(event: CanonicalRadiusAgentEvent): RadiusReducedFileChange | null {
  const file = objectValue(event.payload.file)
  const path = stringValue(file?.sourcePath, stringValue(file?.path, stringValue(event.payload.path, '')))
  if (!path) return null
  const patch = typeof file?.patch === 'string'
    ? file.patch
    : typeof event.payload.patch === 'string'
      ? event.payload.patch
      : undefined
  return {
    eventId: event.eventId,
    turnId: event.turnId,
    toolId: stringValue(event.payload.toolId, event.parentId),
    snapshotScope: event.payload.snapshotScope === 'turn' ? 'turn' : 'item',
    path,
    kind: stringValue(file?.kind, stringValue(event.payload.kind, 'modify')),
    linesAdded: numberValue(file?.linesAdded, numberValue(event.payload.linesAdded)),
    linesRemoved: numberValue(file?.linesRemoved, numberValue(event.payload.linesRemoved)),
    patch,
    seq: event.seq,
  }
}

function summarizeFileChanges(fileChanges: RadiusReducedFileChange[]): RadiusReducedFileChangeSummary {
  const paths = new Set<string>()
  let linesAdded = 0
  let linesRemoved = 0
  for (const file of fileChanges) {
    paths.add(file.path)
    linesAdded += file.linesAdded
    linesRemoved += file.linesRemoved
  }
  return {
    filesChanged: paths.size,
    linesAdded,
    linesRemoved,
  }
}
