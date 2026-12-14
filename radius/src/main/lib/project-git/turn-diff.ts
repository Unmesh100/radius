import { createHash } from 'node:crypto'

// Namespace import + unwrap (mirrors pi-event-normalizer): chat-core value
// imports only link reliably via subpath + CJS default-interop unwrapping
// under the node:test tsx loader.
import * as canonicalRadiusEventsModule from '@inspector/chat-core/agent/canonical-radius-events'
import {
  summarizeFileChange,
  type ChatTurnFileChangeRecord,
  type ChatTurnFileChangeSummary,
} from '@main/lib/chat/chat-turn-journal'
import type {
  ProjectGitBranchDiffEnumerateFile,
  ProjectGitBranchDiffFilesItemRequest,
  ProjectGitErrorType,
  ProjectGitTurnDiffEnumerateResponse,
  ProjectGitTurnDiffFilesResponse,
} from '@shared/project-git/contracts'

export interface TurnDiffDataSource {
  getConversationIdForTurn(turnId: string): string | null
  getFileChangesForTurn(turnId: string, projectPath: string): ChatTurnFileChangeRecord[]
  /** Patch-free records for the file list; falls back to getFileChangesForTurn. */
  getFileChangeSummariesForTurn?(turnId: string, projectPath: string): ChatTurnFileChangeSummary[]
}

type CanonicalRadiusEventsModule = typeof import('@inspector/chat-core/agent/canonical-radius-events')

function unwrapModuleNamespace<T extends object>(module: T): T {
  const defaultExport = Reflect.get(module, 'default')
  return defaultExport && typeof defaultExport === 'object' ? defaultExport as T : module
}

const { createPatchFromDisplayDiff } =
  unwrapModuleNamespace(canonicalRadiusEventsModule) as CanonicalRadiusEventsModule
type AggregatedTurnFileSummary = {
  path: string
  status: ProjectGitBranchDiffEnumerateFile['status']
  additions: number
  deletions: number
  isBinary: boolean
  firstChangedLine: number | null
  revision: string
  changedBytes: number | null
  seq: number
}

type AggregatedTurnFileChange = AggregatedTurnFileSummary & {
  patch: string | null
  displayDiff: string | null
}

type FileChangeWithContent = ChatTurnFileChangeSummary & Pick<ChatTurnFileChangeRecord, 'patch' | 'displayDiff'>

function normalizeProjectPath(projectPath: string): string {
  return projectPath.trim()
}

function normalizeTurnId(turnId: string): string {
  return turnId.trim()
}

function normalizeConversationId(conversationId: string): string {
  return conversationId.trim()
}

function normalizeProjectRelativePath(rawPath: string): string | null {
  const withoutLeadingSlash = rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '')
  if (!withoutLeadingSlash) return null
  const parts = withoutLeadingSlash.split('/').filter(Boolean)
  if (parts.some((part) => part === '..')) return null
  return parts.join('/')
}

function hashRevision(parts: string[]): string {
  const hash = createHash('sha256')
  for (const part of parts) {
    hash.update(part)
    hash.update('\0')
  }
  return hash.digest('hex')
}

function statusFromRecord(record: ChatTurnFileChangeSummary): ProjectGitBranchDiffEnumerateFile['status'] {
  return record.status
}

function logTurnDiffDebug(event: string, details: Record<string, unknown> = {}): void {
  console.info('[project-git:turn-diff-debug]', event, details)
}

function normalizedFileChangeDedupeKey(record: ChatTurnFileChangeSummary, path: string): string {
  return hashRevision([
    record.toolId ?? '',
    path,
    record.status,
    String(record.additions),
    String(record.deletions),
    record.contentHash,
    String(record.firstChangedLine ?? ''),
    record.isBinary ? '1' : '0',
  ])
}

function normalizeAndDedupeTurnFileChanges<T extends ChatTurnFileChangeSummary>(records: T[]): T[] {
  const seen = new Set<string>()
  const normalizedRecords: T[] = []
  for (const record of records) {
    const path = normalizeProjectRelativePath(record.path)
    if (!path) continue
    const dedupeKey = normalizedFileChangeDedupeKey(record, path)
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    normalizedRecords.push({ ...record, path })
  }
  return normalizedRecords
}

function selectAuthoritativeTurnFileChanges<T extends ChatTurnFileChangeSummary>(records: T[]): T[] {
  const turnSnapshotRecords = records.filter((record) => record.snapshotScope === 'turn')
  if (turnSnapshotRecords.length === 0) return records

  const latestByPath = new Map<string, T>()
  for (const record of turnSnapshotRecords) {
    const existing = latestByPath.get(record.path)
    if (!existing || record.seq >= existing.seq) latestByPath.set(record.path, record)
  }
  return Array.from(latestByPath.values()).sort((left, right) => left.seq - right.seq)
}

/** Groups records by path in aggregation order, preferring worktree snapshots. */
function groupNormalizedTurnFileChanges<T extends ChatTurnFileChangeSummary>(records: T[]): Array<{ path: string; sorted: T[] }> {
  const byPath = new Map<string, T[]>()
  for (const record of records) {
    const bucket = byPath.get(record.path) ?? []
    bucket.push(record)
    byPath.set(record.path, bucket)
  }

  return Array.from(byPath.entries()).map(([path, pathRecords]) => {
    // A TurnWorktreeDiff is computed from byte snapshots taken immediately
    // before and after the turn. When it overlaps a provider-reported edit,
    // prefer the snapshot instead of concatenating two descriptions of the
    // same physical change (or preserving a stale provider classification).
    const snapshotRecords = pathRecords.filter((record) => record.toolId?.startsWith('turn-worktree:'))
    const effectiveRecords = snapshotRecords.length > 0 ? snapshotRecords : pathRecords
    const sorted = effectiveRecords.slice().sort((left, right) => left.seq - right.seq)
    if (sorted.length === 0) {
      throw new Error(`Expected turn file change records for ${path}`)
    }
    return { path, sorted }
  })
}

/** Everything but the patch text and its size, shared by the list and content reads. */
function summarizeTurnFile(path: string, sorted: ChatTurnFileChangeSummary[]): Omit<AggregatedTurnFileSummary, 'changedBytes'> {
  const latest = sorted[sorted.length - 1]
  const revisionParts = sorted.flatMap((record) => [
    record.eventId,
    String(record.seq),
    record.status,
    record.contentHash,
    String(record.firstChangedLine ?? ''),
  ])
  return {
    path,
    status: statusFromRecord(latest),
    additions: sorted.reduce((total, record) => total + record.additions, 0),
    deletions: sorted.reduce((total, record) => total + record.deletions, 0),
    isBinary: sorted.some((record) => record.isBinary),
    firstChangedLine: sorted.find((record) => record.firstChangedLine !== null)?.firstChangedLine ?? null,
    revision: hashRevision([path, ...revisionParts]),
    seq: latest.seq,
  }
}

function compareAggregatedTurnFiles(left: AggregatedTurnFileSummary, right: AggregatedTurnFileSummary): number {
  if (left.seq !== right.seq) return left.seq - right.seq
  return left.path.localeCompare(right.path, undefined, { numeric: true, sensitivity: 'base' })
}

function aggregateNormalizedTurnFileChanges(records: FileChangeWithContent[]): AggregatedTurnFileChange[] {
  return groupNormalizedTurnFileChanges(records).map(({ path, sorted }) => {
    const summary = summarizeTurnFile(path, sorted)
    const patchSections = sorted
      .map((record) => record.patch)
      .filter((patch): patch is string => typeof patch === 'string' && patch.length > 0)
    const displayDiffSections = sorted
      .map((record) => record.displayDiff)
      .filter((displayDiff): displayDiff is string => typeof displayDiff === 'string' && displayDiff.length > 0)
    const displayDiff = displayDiffSections.length > 0 ? displayDiffSections.join('\n') : null
    // Records persisted before patch synthesis existed may carry only a
    // line-numbered display diff; render that instead of an error row.
    const patch = patchSections.length > 0
      ? patchSections.join('\n')
      : (displayDiff
          ? createPatchFromDisplayDiff(
              path,
              summary.status === 'added' ? 'add' : summary.status === 'deleted' ? 'delete' : 'modify',
              displayDiff,
              summary.firstChangedLine ?? undefined,
            ) ?? null
          : null)
    return {
      ...summary,
      patch,
      displayDiff,
      changedBytes: patch === null ? null : Buffer.byteLength(patch, 'utf8'),
    }
  }).sort(compareAggregatedTurnFiles)
}

export function summarizeTurnEdits(records: ChatTurnFileChangeSummary[]) {
  const authoritative = normalizeAndDedupeTurnFileChanges(selectAuthoritativeTurnFileChanges(records))
  return groupNormalizedTurnFileChanges(authoritative).map(({ path, sorted }) => summarizeTurnFile(path, sorted))
}

/**
 * The file list from patch-free summaries. changedBytes is the joined patch
 * size (sections plus their '\n' separators); returns null when a file would
 * have to synthesize its patch from a display diff, which needs the text.
 */
function aggregateNormalizedTurnFileSummaries(records: ChatTurnFileChangeSummary[]): AggregatedTurnFileSummary[] | null {
  const files: AggregatedTurnFileSummary[] = []
  for (const { path, sorted } of groupNormalizedTurnFileChanges(records)) {
    const patchSizes = sorted.flatMap((record) => record.patchBytes ? [record.patchBytes] : [])
    if (patchSizes.length === 0 && sorted.some((record) => record.hasDisplayDiff)) return null
    files.push({
      ...summarizeTurnFile(path, sorted),
      changedBytes: patchSizes.length === 0
        ? null
        : patchSizes.reduce((total, bytes) => total + bytes, 0) + patchSizes.length - 1,
    })
  }
  return files.sort(compareAggregatedTurnFiles)
}

function toEnumerateFile(file: AggregatedTurnFileSummary): ProjectGitBranchDiffEnumerateFile {
  return {
    path: file.path,
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    hasLineStats: true,
    baseBlobOid: null,
    currentBlobOid: null,
    isBinary: file.isBinary,
    revision: file.revision,
    changedBytes: file.changedBytes,
    maxChangedLineBytes: null,
    patchHunkStats: null,
    firstChangedLine: file.firstChangedLine,
  }
}

function loadAggregatedTurnFiles(
  projectPath: string,
  turnId: string,
  dataSource: TurnDiffDataSource,
): AggregatedTurnFileChange[] {
  const scopedRecords = dataSource.getFileChangesForTurn(turnId, projectPath)
    .map((record): FileChangeWithContent => ({
      ...summarizeFileChange(record),
      patch: record.patch,
      displayDiff: record.displayDiff,
    }))
  const aggregated = aggregateNormalizedTurnFileChanges(prepareTurnFileChanges(scopedRecords, projectPath, turnId))
  logTurnDiffDebug('load-turn-files', {
    projectPath,
    turnId,
    source: 'content',
    fileCount: aggregated.length,
    paths: aggregated.map((file) => file.path).slice(0, 25),
    filesWithPatch: aggregated.filter((file) => Boolean(file.patch)).length,
    filesWithDisplayDiff: aggregated.filter((file) => Boolean(file.displayDiff)).length,
  })
  return aggregated
}

/** The file list, without reading patch text when the data source supports it. */
function loadAggregatedTurnFileSummaries(
  projectPath: string,
  turnId: string,
  dataSource: TurnDiffDataSource,
): AggregatedTurnFileSummary[] {
  const summaries = dataSource.getFileChangeSummariesForTurn?.(turnId, projectPath)
  const aggregated = summaries
    ? aggregateNormalizedTurnFileSummaries(prepareTurnFileChanges(summaries, projectPath, turnId))
    : null
  if (!aggregated) return loadAggregatedTurnFiles(projectPath, turnId, dataSource)
  logTurnDiffDebug('load-turn-files', {
    projectPath,
    turnId,
    source: 'summaries',
    fileCount: aggregated.length,
    paths: aggregated.map((file) => file.path).slice(0, 25),
    filesWithPatch: aggregated.filter((file) => file.changedBytes !== null).length,
  })
  return aggregated
}

function prepareTurnFileChanges<T extends ChatTurnFileChangeSummary>(scopedRecords: T[], projectPath: string, turnId: string): T[] {
  // A turn-scoped snapshot is the provider's cumulative before/after view of
  // the whole turn. Item snapshots and legacy tool deltas remain useful as a
  // fallback, but must not be summed alongside an authoritative turn snapshot.
  const effectiveRecords = selectAuthoritativeTurnFileChanges(scopedRecords)
  const normalizedRecords = normalizeAndDedupeTurnFileChanges(effectiveRecords)
  logTurnDiffDebug('prepare-turn-files', {
    projectPath,
    turnId,
    scopedRecordCount: scopedRecords.length,
    effectiveRecordCount: effectiveRecords.length,
    hasTurnSnapshot: effectiveRecords !== scopedRecords,
    normalizedRecordCount: normalizedRecords.length,
    supersededRecordCount: scopedRecords.length - effectiveRecords.length,
    dedupedRecordCount: effectiveRecords.length - normalizedRecords.length,
  })
  return normalizedRecords
}

type ValidatedTurnDiffIdentity =
  | { success: true; projectPath: string; conversationId: string; turnId: string }
  | {
      success: false
      projectPath: string
      conversationId: string
      turnId: string
      error: string
      errorType: ProjectGitErrorType
    }

function validateTurnDiffIdentity(
  rawProjectPath: string,
  rawConversationId: string,
  rawTurnId: string,
  dataSource: TurnDiffDataSource,
): ValidatedTurnDiffIdentity {
  const projectPath = normalizeProjectPath(rawProjectPath)
  const conversationId = normalizeConversationId(rawConversationId)
  const turnId = normalizeTurnId(rawTurnId)

  if (!projectPath) {
    return {
      success: false,
      projectPath,
      conversationId,
      turnId,
      error: 'Project folder was not found.',
      errorType: 'not-git-repository',
    }
  }
  if (!conversationId) {
    return {
      success: false,
      projectPath,
      conversationId,
      turnId,
      error: 'Missing chat conversation for this turn review.',
      errorType: 'turn-conversation-mismatch',
    }
  }
  if (!turnId) {
    return {
      success: false,
      projectPath,
      conversationId,
      turnId,
      error: 'Missing chat turn.',
      errorType: 'turn-not-found',
    }
  }

  const ownerConversationId = dataSource.getConversationIdForTurn(turnId)
  if (!ownerConversationId) {
    return {
      success: false,
      projectPath,
      conversationId,
      turnId,
      error: 'The selected chat turn was not found.',
      errorType: 'turn-not-found',
    }
  }
  if (ownerConversationId !== conversationId) {
    return {
      success: false,
      projectPath,
      conversationId,
      turnId,
      error: 'The selected turn belongs to a different chat conversation.',
      errorType: 'turn-conversation-mismatch',
    }
  }

  return { success: true, projectPath, conversationId, turnId }
}

export async function enumerateTurnDiff(
  rawProjectPath: string,
  rawConversationId: string,
  rawTurnId: string,
  dataSource: TurnDiffDataSource,
): Promise<ProjectGitTurnDiffEnumerateResponse> {
  const identity = validateTurnDiffIdentity(rawProjectPath, rawConversationId, rawTurnId, dataSource)
  if (!identity.success) {
    logTurnDiffDebug('enumerate:invalid-request', {
      projectPath: identity.projectPath,
      conversationId: identity.conversationId,
      turnId: identity.turnId,
      errorType: identity.errorType,
    })
    return {
      success: false,
      projectPath: identity.projectPath,
      conversationId: identity.conversationId,
      turnId: identity.turnId,
      isGitRepository: identity.errorType !== 'not-git-repository',
      files: [],
      error: identity.error,
      errorType: identity.errorType,
    }
  }

  const { projectPath, conversationId, turnId } = identity
  const files = loadAggregatedTurnFileSummaries(projectPath, turnId, dataSource).map(toEnumerateFile)
  logTurnDiffDebug('enumerate:success', {
    projectPath,
    conversationId,
    turnId,
    source: 'journal',
    ownershipValidated: true,
    fileCount: files.length,
    paths: files.map((file) => file.path).slice(0, 25),
  })
  return {
    success: true,
    projectPath,
    conversationId,
    turnId,
    isGitRepository: true,
    files,
  }
}

export async function readTurnDiffFiles(
  rawProjectPath: string,
  rawConversationId: string,
  rawTurnId: string,
  requests: ProjectGitBranchDiffFilesItemRequest[],
  dataSource: TurnDiffDataSource,
): Promise<ProjectGitTurnDiffFilesResponse> {
  const files = Array.isArray(requests) ? requests : []
  const identity = validateTurnDiffIdentity(rawProjectPath, rawConversationId, rawTurnId, dataSource)
  if (!identity.success) {
    logTurnDiffDebug('files:invalid-request', {
      projectPath: identity.projectPath,
      conversationId: identity.conversationId,
      turnId: identity.turnId,
      requestCount: files.length,
      errorType: identity.errorType,
    })
    return {
      success: false,
      projectPath: identity.projectPath,
      files: files.map((file) => ({
        success: false,
        projectPath: identity.projectPath,
        path: file.path,
        mode: file.mode ?? 'branch',
        baseBlobOid: file.baseBlobOid ?? null,
        patch: null,
        baseContent: null,
        currentContent: null,
        isBinary: false,
        error: identity.error,
        errorType: identity.errorType,
      })),
      error: identity.error,
      errorType: identity.errorType,
    }
  }

  const { projectPath, conversationId, turnId } = identity
  const byPath = new Map(loadAggregatedTurnFiles(projectPath, turnId, dataSource).map((file) => [file.path, file]))
  logTurnDiffDebug('files:request', {
    projectPath,
    conversationId,
    turnId,
    source: 'journal',
    ownershipValidated: true,
    requestCount: files.length,
    requestedPaths: files.map((file) => file.path).slice(0, 25),
    availablePaths: Array.from(byPath.keys()).slice(0, 25),
  })
  return {
    success: true,
    projectPath,
    files: files.map((file) => {
      const path = normalizeProjectRelativePath(file.path) ?? file.path
      const change = byPath.get(path)
      if (!change) {
        return {
          success: false,
          projectPath,
          path,
          mode: file.mode ?? 'branch',
          baseBlobOid: file.baseBlobOid ?? null,
          patch: null,
          baseContent: null,
          currentContent: null,
          isBinary: false,
          error: 'No edit event was recorded for this file in the selected turn.',
          errorType: 'git-command-failed',
        }
      }
      if (change.isBinary) {
        return {
          success: true,
          projectPath,
          path,
          mode: file.mode ?? 'branch',
          baseBlobOid: null,
          patch: null,
          baseContent: null,
          currentContent: null,
          isBinary: true,
          displayDiff: change.displayDiff,
          firstChangedLine: change.firstChangedLine,
        }
      }
      if (!change.patch) {
        return {
          success: false,
          projectPath,
          path,
          mode: file.mode ?? 'branch',
          baseBlobOid: null,
          patch: null,
          baseContent: null,
          currentContent: null,
          isBinary: false,
          error: 'The edit event did not include a renderable patch for this file.',
          errorType: 'git-command-failed',
        }
      }
      return {
        success: true,
        projectPath,
        path,
        mode: file.mode ?? 'branch',
        baseBlobOid: null,
        patch: change.patch,
        baseContent: null,
        currentContent: null,
        isBinary: false,
        displayDiff: change.displayDiff,
        firstChangedLine: change.firstChangedLine,
      }
    }),
  }
}
