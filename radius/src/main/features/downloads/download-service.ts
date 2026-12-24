import { SpaceDownloadDestination } from './space-download-destination'
import { presentInitialNavigationDownload } from './download-navigation'
import fs from 'node:fs'
import path from 'node:path'

import {
  app,
  BrowserWindow,
  shell,
  type DownloadItem,
  type Session,
} from 'electron'

import {
  DOWNLOADS_EVENT,
  DOWNLOADS_REMOVED_EVENT,
  DOWNLOADS_UPDATED_EVENT,
  type DownloadsEventPayload,
  type DownloadsShowWarningRequest,
  type DownloadsShowWarningResponse,
  type DownloadTestActionLogEntry,
} from '@shared/downloads/contracts'
import type {
  DownloadEventType,
  DownloadRecord,
  DownloadSnapshot,
  DownloadSnapshotState,
  DownloadStatus,
  DownloadLifecycleStage,
} from '@shared/downloads/types'

type SnapshotSession = Session & {
  getDownloadSnapshots?: (query?: { rich?: boolean }) => Promise<DownloadSnapshot[]>
  pauseDownload?: (id: string) => boolean
  resumeDownload?: (id: string) => boolean
  cancelDownload?: (id: string) => boolean
  openDownload?: (id: string) => boolean
  showDownloadInFolder?: (id: string) => boolean
  removeDownload?: (id: string) => boolean
  clearDownloadHistory?: () => number
  on(
    event: 'download-snapshot-updated',
    listener: (event: unknown, snapshot: DownloadSnapshot) => void,
  ): SnapshotSession
  on(
    event: 'download-snapshot-removed',
    listener: (event: unknown, payload: { id?: string }) => void,
  ): SnapshotSession
  on(
    event: 'download-event',
    listener: (event: unknown, payload: {
      type?: string
      snapshot?: DownloadSnapshot
      id?: string
      changedFields?: string[]
      occurredAt?: number
    }) => void,
  ): SnapshotSession
}

type DownloadSessionContext = {
  importedDownloadHistoryAtMs?: number
}

export type DownloadUpdateListener = (record: DownloadRecord | null, scopeId: string | null) => void
export type DownloadWindowScopeResolver = (window: BrowserWindow) => string | null

function toFilesystemSafeFilename(value: string): string {
  const trimmed = value.trim().replace(/[\\/:*?"<>|]/g, '-')
  return trimmed || 'download'
}

function deriveFilename(item: DownloadItem): string {
  const filename = item.getFilename()
  if (filename) {
    return toFilesystemSafeFilename(filename)
  }

  try {
    const url = new URL(item.getURL())
    const candidate = path.basename(decodeURIComponent(url.pathname))
    if (candidate) {
      return toFilesystemSafeFilename(candidate)
    }
  } catch {
    // Fall through to the generic name below.
  }

  return 'download'
}

function deriveDisplayFilename(item: DownloadItem, fallback: string): string {
  const savePath = item.getSavePath()
  if (savePath) {
    return toFilesystemSafeFilename(path.basename(savePath))
  }
  return deriveFilename(item) || fallback
}

function statusFromSnapshotState(state: DownloadSnapshotState): DownloadStatus {
  if (state === 'active') return 'progressing'
  return state
}

function snapshotStateFromStatus(status: DownloadStatus): DownloadSnapshotState {
  if (status === 'progressing') return 'active'
  return status
}

function getCurrentBytesPerSecond(item: DownloadItem): number {
  return typeof item.getCurrentBytesPerSecond === 'function'
    ? item.getCurrentBytesPerSecond()
    : 0
}

function statusFromUpdatedState(item: DownloadItem, state: string): DownloadStatus {
  if (state === 'interrupted') return 'interrupted'
  return item.isPaused() ? 'paused' : 'progressing'
}

function statusFromDoneState(state: string): DownloadStatus {
  if (state === 'completed') return 'completed'
  if (state === 'cancelled') return 'cancelled'
  if (state === 'interrupted') return 'interrupted'
  return 'failed'
}

function isSnapshotState(value: unknown): value is DownloadSnapshotState {
  return value === 'active' ||
    value === 'paused' ||
    value === 'completed' ||
    value === 'cancelled' ||
    value === 'interrupted' ||
    value === 'failed'
}

function isTerminalDownload(record: DownloadRecord): boolean {
  return record.state !== 'active' && record.state !== 'paused'
}

function normalizeEpochMs(value: unknown, fallback?: number): number | undefined {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) return fallback
  return Math.floor(numeric < 10_000_000_000 ? numeric * 1000 : numeric)
}

function normalizeProgress(snapshot: DownloadSnapshot): DownloadRecord['progress'] {
  const rawProgress = snapshot.progress ?? {
    receivedBytes: (snapshot as DownloadRecord).receivedBytes,
    totalBytes: (snapshot as DownloadRecord).totalBytes,
    bytesPerSecond: (snapshot as DownloadRecord).bytesPerSecond,
    fraction: null,
  }
  const receivedBytes = Math.max(0, Number(rawProgress.receivedBytes) || 0)
  const rawTotalBytes = Number(rawProgress.totalBytes)
  const totalBytes = Number.isFinite(rawTotalBytes) && rawTotalBytes > 0
    ? rawTotalBytes
    : null
  const bytesPerSecond = snapshot.state === 'active'
    ? Math.max(0, Number(rawProgress.bytesPerSecond) || 0)
    : 0
  const rawFraction = typeof rawProgress.fraction === 'number'
    ? rawProgress.fraction
    : Number.NaN
  const fraction = totalBytes === null
    ? null
    : Number.isFinite(rawFraction)
      ? Math.max(0, Math.min(1, rawFraction))
      : Math.max(0, Math.min(1, receivedBytes / totalBytes))

  const rawTimeRemaining = Number(rawProgress.timeRemainingSeconds)
  const timeRemainingSeconds = Number.isFinite(rawTimeRemaining) && rawTimeRemaining >= 0
    ? rawTimeRemaining
    : null
  const receivedSlices = Array.isArray(rawProgress.receivedSlices)
    ? rawProgress.receivedSlices
      .map((slice) => ({
        offset: Math.max(0, Number(slice?.offset) || 0),
        receivedBytes: Math.max(0, Number(slice?.receivedBytes) || 0),
        finished: Boolean(slice?.finished),
      }))
    : []

  return {
    receivedBytes,
    totalBytes,
    bytesPerSecond,
    fraction,
    percent: Number.isFinite(Number(rawProgress.percent))
      ? Number(rawProgress.percent)
      : fraction === null ? -1 : Math.round(fraction * 100),
    timeRemainingSeconds,
    uploadedBytes: Math.max(0, Number(rawProgress.uploadedBytes) || 0),
    receivedSlices,
    allDataSaved: Boolean(rawProgress.allDataSaved),
    isUnknownSize: totalBytes === null || Boolean(rawProgress.isUnknownSize),
    isFinalizing: Boolean(rawProgress.isFinalizing),
  }
}

function normalizeCapabilities(
  snapshot: DownloadSnapshot,
  state: DownloadSnapshotState,
  fileExists?: boolean,
): DownloadRecord['capabilities'] {
  const capabilities = snapshot.capabilities
  if (capabilities) {
    const completedFileMissing = state === 'completed' && fileExists === false
    return {
      canPause: Boolean(capabilities.canPause),
      canResume: Boolean(capabilities.canResume),
      canCancel: Boolean(capabilities.canCancel),
      canOpen: Boolean(capabilities.canOpen) && !completedFileMissing,
      canShowInFolder: Boolean(capabilities.canShowInFolder) && !completedFileMissing,
      canRemove: Boolean(capabilities.canRemove ?? state !== 'active'),
      canRetry: Boolean(capabilities.canRetry ?? state === 'interrupted'),
      canDiscard: Boolean(capabilities.canDiscard),
      canKeep: Boolean(capabilities.canKeep),
    }
  }

  return defaultCapabilitiesForState(state, snapshot.savePath, fileExists)
}

function defaultCapabilitiesForState(
  state: DownloadSnapshotState,
  savePath?: string,
  fileExists?: boolean,
): DownloadRecord['capabilities'] {
  const completedWithPath = state === 'completed' && Boolean(savePath) && fileExists !== false
  return {
    canPause: state === 'active',
    canResume: state === 'paused' || state === 'interrupted',
    canCancel: state === 'active' || state === 'paused',
    canOpen: completedWithPath,
    canShowInFolder: completedWithPath,
    canRemove: state !== 'active' && state !== 'paused',
    canRetry: state === 'interrupted',
    canDiscard: false,
    canKeep: false,
  }
}

function getRevealableSavePath(record: DownloadRecord): string | null {
  const target = (record.file?.targetPath || record.file?.savePath || record.savePath).trim()
  if (!target || !path.isAbsolute(target)) return null
  try {
    return fs.existsSync(target) ? target : null
  } catch {
    return null
  }
}

function completedFileExists(savePath: string, state: DownloadSnapshotState): boolean | undefined {
  if (state !== 'completed') return undefined
  if (!savePath || !path.isAbsolute(savePath)) return false
  try {
    return fs.existsSync(savePath)
  } catch {
    return false
  }
}

function normalizeStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}

function deriveLifecycleStage(
  state: DownloadSnapshotState,
  progress: DownloadRecord['progress'],
  capabilities: DownloadRecord['capabilities'],
  safety: NonNullable<DownloadRecord['safety']>,
  lifecycle: NonNullable<DownloadRecord['lifecycle']>,
  fileExists?: boolean,
): DownloadLifecycleStage {
  if (state === 'active') {
    if (safety.promptState === 'waiting' || safety.promptState === 'blocked') {
      return 'waiting-for-decision'
    }
    if (progress.isFinalizing || progress.allDataSaved) return 'finalizing'
    if (progress.totalBytes === null) return 'unknown-size'
    return 'downloading'
  }
  if (state === 'paused') return 'paused'
  if (state === 'interrupted') {
    return capabilities.canResume ? 'interrupted-resumable' : 'interrupted'
  }
  if (state === 'completed') {
    if (fileExists === false) return 'missing'
    return lifecycle.opened || lifecycle.openWhenComplete ? 'completed-opened' : 'completed'
  }
  if (state === 'cancelled') return 'cancelled'
  return 'failed'
}

function normalizeSnapshot(
  snapshot: DownloadSnapshot,
  context: DownloadSessionContext = {},
): DownloadRecord | null {
  const id = String(snapshot.id ?? '')
  if (!id) return null

  const state = isSnapshotState(snapshot.state) ? snapshot.state : 'failed'
  const progress = normalizeProgress({ ...snapshot, state })
  const filename = toFilesystemSafeFilename(
    snapshot.file?.displayFilename ||
      snapshot.filename ||
      (snapshot.savePath ? path.basename(snapshot.savePath) : '') ||
      'download',
  )
  const savePath = String(snapshot.file?.savePath ?? snapshot.savePath ?? '')
  const startedAt = normalizeEpochMs(snapshot.startedAt, Date.now()) ?? Date.now()
  const completedAt = normalizeEpochMs(snapshot.completedAt)
  const importedAt = state !== 'active' && state !== 'paused'
    ? normalizeEpochMs(context.importedDownloadHistoryAtMs)
    : undefined
  const fileExists = completedFileExists(savePath, state)
  const identity = {
    ...(snapshot.identity ?? {}),
    id,
    ...(snapshot.guid ? { guid: String(snapshot.guid) } : {}),
    stableId: String(snapshot.identity?.stableId || snapshot.guid || id),
  }
  const source = {
    ...(snapshot.source ?? {}),
    url: String(snapshot.source?.url || snapshot.url || ''),
    originalUrl: String(snapshot.source?.originalUrl || snapshot.originalUrl || snapshot.url || ''),
    finalUrl: String(snapshot.source?.finalUrl || snapshot.finalUrl || snapshot.url || ''),
    urlChain: normalizeStringArray(snapshot.source?.urlChain ?? snapshot.urlChain),
  }
  const file = {
    ...(snapshot.file ?? {}),
    filename,
    displayFilename: filename,
    savePath,
    targetPath: String(snapshot.file?.targetPath || savePath),
    exists: fileExists,
  }
  const lifecycle = {
    ...(snapshot.lifecycle ?? {}),
    state,
    stateReason: String(snapshot.lifecycle?.stateReason || snapshot.stateReason || ''),
    paused: state === 'paused',
    resumable: Boolean(snapshot.lifecycle?.resumable ?? snapshot.capabilities?.canResume),
    terminal: state !== 'active' && state !== 'paused',
  }
  const safety = {
    ...(snapshot.safety ?? {}),
    warningKind: snapshot.safety?.warningKind ?? 'none',
    promptState: snapshot.safety?.promptState ?? 'none',
    status: snapshot.safety?.status ?? 'none',
  }
  const capabilities = normalizeCapabilities(snapshot, state, fileExists)
  const lifecycleStage = deriveLifecycleStage(
    state,
    progress,
    capabilities,
    safety,
    lifecycle,
    fileExists,
  )

  return {
    id,
    ...(snapshot.guid ? { guid: String(snapshot.guid) } : {}),
    url: String(snapshot.url ?? ''),
    originalUrl: String(snapshot.originalUrl || source.originalUrl || ''),
    finalUrl: String(snapshot.finalUrl || source.finalUrl || ''),
    urlChain: source.urlChain,
    filename,
    savePath,
    state,
    ...(snapshot.stateReason ? { stateReason: String(snapshot.stateReason) } : {}),
    progress,
    capabilities,
    identity,
    source,
    response: snapshot.response ?? {},
    file,
    lifecycle,
    safety,
    lifecycleStage,
    receivedBytes: progress.receivedBytes,
    totalBytes: progress.totalBytes ?? 0,
    bytesPerSecond: progress.bytesPerSecond,
    status: statusFromSnapshotState(state),
    startedAt,
    ...(completedAt !== undefined ? { completedAt } : {}),
    ...(importedAt !== undefined ? { importedAt } : {}),
  }
}

function isNewProgressingDownload(item: DownloadItem): boolean {
  try {
    return item.getState() === 'progressing'
  } catch {
    return true
  }
}

function normalizeDownloadEventType(value: unknown): DownloadEventType | null {
  switch (value) {
    case 'download-created':
    case 'download-target-determined':
    case 'download-progress':
    case 'download-paused':
    case 'download-resumed':
    case 'download-danger-prompted':
    case 'download-danger-resolved':
    case 'download-completion-pending':
    case 'download-completed':
    case 'download-interrupted':
    case 'download-cancelled':
    case 'download-opened':
    case 'download-removed':
    case 'download-history-changed':
      return value
    default:
      return null
  }
}

export class DownloadService {
  private readonly installedSessions = new WeakSet<Session>()
  private readonly sessionContexts = new WeakMap<SnapshotSession, DownloadSessionContext>()
  private readonly sessionScopes = new WeakMap<SnapshotSession, string>()
  private readonly sessionRefs = new Set<SnapshotSession>()
  private readonly recordSessions = new Map<string, SnapshotSession>()
  private readonly recordItems = new Map<string, DownloadItem>()
  private readonly recordScopes = new Map<string, string>()
  private readonly records = new Map<string, DownloadRecord>()
  private readonly updateListeners = new Set<DownloadUpdateListener>()
  private readonly testActionLog: DownloadTestActionLogEntry[] = []
  private readonly spaceDestination = new SpaceDownloadDestination()
  private resolveDownloadDirectory: (contents: Electron.WebContents) => string | undefined = () => undefined
  setDownloadDirectoryResolver(resolve: (contents: Electron.WebContents) => string | undefined): void {
    this.resolveDownloadDirectory = resolve
  }
  private resolveWindowScope: DownloadWindowScopeResolver = () => null

  subscribe(listener: DownloadUpdateListener): () => void {
    this.updateListeners.add(listener)
    return () => {
      this.updateListeners.delete(listener)
    }
  }

  setWindowScopeResolver(resolver: DownloadWindowScopeResolver): void {
    this.resolveWindowScope = resolver
  }

  installSession(ses: Session, scopeId: string): void
  installSession(ses: Session, scopeId: string, context: DownloadSessionContext): void
  installSession(ses: Session, scopeId: string, context: DownloadSessionContext = {}): void {
    const snapshotSession = ses as SnapshotSession
    this.sessionScopes.set(snapshotSession, scopeId)
    const existingContext = this.sessionContexts.get(snapshotSession) ?? {}
    const importedDownloadHistoryAtMs =
      normalizeEpochMs(context.importedDownloadHistoryAtMs) ??
      existingContext.importedDownloadHistoryAtMs
    const nextContext = {
      ...existingContext,
      ...(importedDownloadHistoryAtMs !== undefined ? { importedDownloadHistoryAtMs } : {}),
    }
    this.sessionContexts.set(snapshotSession, nextContext)

    if (this.installedSessions.has(ses)) {
      if (typeof snapshotSession.getDownloadSnapshots === 'function') {
        void this.hydrateSession(snapshotSession)
      }
      return
    }

    this.installedSessions.add(ses)
    this.sessionRefs.add(snapshotSession)

    ses.on('will-download', (_event, item, contents) => {
      if (!isNewProgressingDownload(item)) return
      if (contents && !contents.isDestroyed()) {
        try {
          const directory = this.resolveDownloadDirectory(contents)
          if (directory && ses.getDownloadPrefs().promptForDownload) {
            // Chromium owns Save As and collision handling when the user requests a prompt.
            item.setSaveDialogOptions({ ...item.getSaveDialogOptions(), defaultPath: path.join(directory, path.basename(item.getFilename())) })
          } else this.spaceDestination.apply(item, directory)
        }
        catch (error) {
          // Never silently save into a different folder when a configured volume is missing.
          item.cancel()
          console.error('[downloads] Space destination unavailable', error)
          void import('electron').then(({ dialog }) => dialog.showErrorBox('Download folder unavailable',
            'Choose another folder in this Space’s settings, then try the download again.'))
          return
        }
        presentInitialNavigationDownload(contents, item.getURLChain())
      }
      if (typeof snapshotSession.getDownloadSnapshots === 'function') return

      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      const initial = this.createRecord(id, item)
      this.records.set(id, initial)
      this.recordItems.set(id, item)
      this.recordSessions.set(id, snapshotSession)
      this.recordScopes.set(id, scopeId)
      this.emitUpdate(initial)

      item.on('updated', (_evt, state) => {
        const existing = this.records.get(id)
        if (!existing) return

        const status = statusFromUpdatedState(item, state)
        const progress = {
          receivedBytes: item.getReceivedBytes(),
          totalBytes: item.getTotalBytes() > 0 ? item.getTotalBytes() : null,
          bytesPerSecond: getCurrentBytesPerSecond(item),
          fraction: item.getTotalBytes() > 0
            ? Math.max(0, Math.min(1, item.getReceivedBytes() / item.getTotalBytes()))
            : null,
        }
        const next: DownloadRecord = {
          ...existing,
          filename: deriveDisplayFilename(item, existing.filename),
          savePath: item.getSavePath() || existing.savePath,
          state: snapshotStateFromStatus(status),
          progress,
          capabilities: defaultCapabilitiesForState(
            snapshotStateFromStatus(status),
            item.getSavePath() || existing.savePath,
          ),
          file: {
            ...(existing.file ?? {}),
            filename: deriveDisplayFilename(item, existing.filename),
            displayFilename: deriveDisplayFilename(item, existing.filename),
            savePath: item.getSavePath() || existing.savePath,
            targetPath: item.getSavePath() || existing.savePath,
          },
          lifecycle: {
            ...(existing.lifecycle ?? {}),
            state: snapshotStateFromStatus(status),
            paused: item.isPaused(),
            resumable: item.canResume(),
            terminal: false,
          },
          lifecycleStage: item.isPaused()
            ? 'paused'
            : progress.totalBytes === null ? 'unknown-size' : 'downloading',
          receivedBytes: progress.receivedBytes,
          totalBytes: progress.totalBytes ?? 0,
          bytesPerSecond: progress.bytesPerSecond,
          status,
        }
        this.records.set(id, next)
        this.emitUpdate(next)
      })

      item.once('done', (_evt, state) => {
        const existing = this.records.get(id)
        if (!existing) return

        const status = statusFromDoneState(state)
        const snapshotState = snapshotStateFromStatus(status)
        const progress = {
          receivedBytes: item.getReceivedBytes(),
          totalBytes: item.getTotalBytes() > 0 ? item.getTotalBytes() : null,
          bytesPerSecond: 0,
          fraction: item.getTotalBytes() > 0
            ? Math.max(0, Math.min(1, item.getReceivedBytes() / item.getTotalBytes()))
            : null,
        }
        const next: DownloadRecord = {
          ...existing,
          filename: deriveDisplayFilename(item, existing.filename),
          savePath: item.getSavePath() || existing.savePath,
          state: snapshotState,
          progress,
          capabilities: defaultCapabilitiesForState(
            snapshotState,
            item.getSavePath() || existing.savePath,
          ),
          file: {
            ...(existing.file ?? {}),
            filename: deriveDisplayFilename(item, existing.filename),
            displayFilename: deriveDisplayFilename(item, existing.filename),
            savePath: item.getSavePath() || existing.savePath,
            targetPath: item.getSavePath() || existing.savePath,
          },
          lifecycle: {
            ...(existing.lifecycle ?? {}),
            state: snapshotState,
            paused: false,
            resumable: item.canResume(),
            terminal: true,
          },
          lifecycleStage: snapshotState === 'completed'
            ? 'completed'
            : snapshotState === 'interrupted' && item.canResume()
              ? 'interrupted-resumable'
              : snapshotState === 'interrupted'
                ? 'interrupted'
                : snapshotState === 'cancelled' ? 'cancelled' : 'failed',
          receivedBytes: progress.receivedBytes,
          totalBytes: progress.totalBytes ?? 0,
          bytesPerSecond: 0,
          status,
          ...(snapshotState === 'completed' ? { completedAt: Date.now() } : {}),
        }
        this.records.set(id, next)
        this.emitUpdate(next)
      })
    })

    if (typeof snapshotSession.getDownloadSnapshots !== 'function') {
      return
    }

    snapshotSession.on('download-snapshot-updated', (_event, snapshot) => {
      this.upsertSnapshot(snapshotSession, snapshot)
    })
    snapshotSession.on('download-snapshot-removed', (_event, payload) => {
      if (payload?.id) this.handleNativeSnapshotRemoved(payload.id)
    })
    snapshotSession.on('download-event', (_event, payload) => {
      this.handleNativeDownloadEvent(snapshotSession, payload)
    })

    void this.hydrateSession(snapshotSession)
  }

  private recordMatchesScope(id: string, scopeId?: string | null): boolean {
    if (scopeId === undefined) return true
    return scopeId !== null && this.recordScopes.get(id) === scopeId
  }

  private recordInScope(id: string, scopeId?: string | null): DownloadRecord | undefined {
    const record = this.records.get(id)
    return record && this.recordMatchesScope(id, scopeId) ? record : undefined
  }

  list(scopeId?: string | null): DownloadRecord[] {
    return Array.from(this.records.values())
      .filter((record) => this.recordMatchesScope(record.id, scopeId))
      .map((record) => this.refreshFileState(record))
  }

  remove(id: string, scopeId?: string | null): boolean {
    const record = this.recordInScope(id, scopeId)
    if (!record || !isTerminalDownload(record)) return false

    const session = this.recordSessions.get(id)
    const success = typeof session?.removeDownload === 'function'
      ? session.removeDownload(id)
      : true
    if (!success && this.recordItems.has(id)) return false

    this.removeLocalRecord(id)
    return true
  }

  clear(scopeId?: string | null): number {
    const terminalIds = Array.from(this.records.values())
      .filter((record) => this.recordMatchesScope(record.id, scopeId))
      .filter(isTerminalDownload)
      .map((record) => record.id)

    let delegatedCount = 0
    if (scopeId !== null) {
      for (const session of this.sessionRefs) {
        if (scopeId !== undefined && this.sessionScopes.get(session) !== scopeId) continue
        if (typeof session.clearDownloadHistory === 'function') {
          delegatedCount += session.clearDownloadHistory()
        }
      }
    }

    for (const id of terminalIds) {
      this.removeLocalRecord(id)
    }

    return Math.max(delegatedCount, terminalIds.length)
  }

  getTestActionLog(): DownloadTestActionLogEntry[] {
    return [...this.testActionLog]
  }

  clearTestActionLog(): void {
    this.testActionLog.length = 0
  }

  cancel(id: string, scopeId?: string | null): boolean {
    const record = this.recordInScope(id, scopeId)
    const session = this.recordSessions.get(id)
    if (!record?.capabilities.canCancel) {
      return false
    }
    const item = this.recordItems.get(id)
    if (item) {
      try {
        item.cancel()
        return true
      } catch {
        return false
      }
    }
    if (typeof session?.cancelDownload !== 'function') return false
    return session.cancelDownload(id)
  }

  pause(id: string, scopeId?: string | null): boolean {
    const record = this.recordInScope(id, scopeId)
    const session = this.recordSessions.get(id)
    if (!record?.capabilities.canPause) {
      return false
    }
    const item = this.recordItems.get(id)
    if (item) {
      try {
        item.pause()
        return true
      } catch {
        return false
      }
    }
    if (typeof session?.pauseDownload !== 'function') return false
    return session.pauseDownload(id)
  }

  resume(id: string, scopeId?: string | null): boolean {
    const record = this.recordInScope(id, scopeId)
    const session = this.recordSessions.get(id)
    if (!record?.capabilities.canResume) {
      return false
    }
    const item = this.recordItems.get(id)
    if (item) {
      try {
        item.resume()
        return true
      } catch {
        return false
      }
    }
    if (typeof session?.resumeDownload !== 'function') return false
    return session.resumeDownload(id)
  }

  showInFolder(id: string, scopeId?: string | null): boolean {
    const record = this.recordInScope(id, scopeId)
    if (!record?.capabilities.canShowInFolder) return false

    const target = getRevealableSavePath(record)
    if (process.env.BSHELL_DOWNLOAD_ACTIONS_FAKE === '1' && target) {
      this.testActionLog.push({ action: 'show-in-folder', id, target })
      return true
    }

    const session = this.recordSessions.get(id)
    if (typeof session?.showDownloadInFolder === 'function') {
      try {
        if (session.showDownloadInFolder(id)) return true
      } catch {
        // Fall back to Radius's validated savePath below.
      }
    }

    if (!target) return false
    try {
      shell.showItemInFolder(target)
      return true
    } catch {
      return false
    }
  }

  open(id: string, scopeId?: string | null): boolean {
    const record = this.recordInScope(id, scopeId)
    if (!record?.capabilities.canOpen) return false

    const target = record.file?.targetPath || record.file?.savePath || record.savePath || ''
    if (!target) return false
    if (process.env.BSHELL_DOWNLOAD_ACTIONS_FAKE === '1') {
      this.testActionLog.push({ action: 'open', id, target })
      return true
    }

    const session = this.recordSessions.get(id)
    if (typeof session?.openDownload === 'function') {
      try {
        if (session.openDownload(id)) return true
      } catch {
        // Fall back to Radius's validated path below.
      }
    }

    void shell.openPath(target)
    return true
  }

  async getFileIconDataUrl(id: string, scopeId?: string | null): Promise<string | null> {
    const record = this.recordInScope(id, scopeId)
    if (!record) return null
    const target = getRevealableSavePath(record)
    if (!target) return null

    try {
      const icon = await app.getFileIcon(target, { size: 'small' })
      return icon.isEmpty() ? null : icon.toDataURL()
    } catch {
      return null
    }
  }

  markWarningDecision(
    request: DownloadsShowWarningRequest,
    action: DownloadsShowWarningResponse['action'],
    scopeId?: string | null,
  ): void {
    const record = this.findRecordForWarning(request, scopeId)
    if (!record) return
    const next: DownloadRecord = {
      ...record,
      safety: {
        ...(record.safety ?? {}),
        userDecision: action,
        promptState: action === 'keep' ? 'kept' : 'discarded',
      },
      lifecycleStage: action === 'keep' ? record.lifecycleStage : 'cancelled',
    }
    this.records.set(next.id, next)
    this.emitUpdate(next)
    this.emitEvent({
      type: 'download-danger-resolved',
      snapshot: next,
      changedFields: ['safety.userDecision', 'safety.promptState'],
      occurredAt: Date.now(),
    })
  }

  private findRecordForWarning(
    request: DownloadsShowWarningRequest,
    scopeId?: string | null,
  ): DownloadRecord | null {
    const guid = request.downloadGuid?.trim()
    const nativeId = request.downloadId?.trim()
    for (const record of this.records.values()) {
      if (!this.recordMatchesScope(record.id, scopeId)) continue
      if (guid && (record.guid === guid || record.identity?.guid === guid)) return record
      if (nativeId && record.id === nativeId) return record
      if (request.savePath && record.savePath === request.savePath) return record
      if (request.url && record.url === request.url) return record
    }
    return null
  }

  private refreshFileState(record: DownloadRecord): DownloadRecord {
    const fileExists = completedFileExists(record.file?.targetPath || record.savePath, record.state)
    if (fileExists === undefined || record.file?.exists === fileExists) return record
    const capabilities = normalizeCapabilities(record, record.state, fileExists)
    const file = { ...(record.file ?? {}), exists: fileExists }
    const lifecycleStage = deriveLifecycleStage(
      record.state,
      record.progress,
      capabilities,
      record.safety ?? { promptState: 'none', warningKind: 'none', status: 'none' },
      record.lifecycle ?? { state: record.state },
      fileExists,
    )
    const next: DownloadRecord = {
      ...record,
      file,
      capabilities,
      lifecycleStage,
    }
    this.records.set(record.id, next)
    return next
  }

  private async hydrateSession(session: SnapshotSession): Promise<void> {
    try {
      const snapshots = await session.getDownloadSnapshots?.({ rich: true })
      if (!snapshots) return
      for (const snapshot of snapshots) {
        this.upsertSnapshot(session, snapshot)
      }
    } catch (error) {
      console.warn('[downloads] failed to hydrate download snapshots', error)
    }
  }

  private upsertSnapshot(session: SnapshotSession, snapshot: DownloadSnapshot): void {
    const record = normalizeSnapshot(snapshot, this.sessionContexts.get(session))
    if (!record) return
    this.records.set(record.id, record)
    this.recordSessions.set(record.id, session)
    const scopeId = this.sessionScopes.get(session)
    if (scopeId) {
      this.recordScopes.set(record.id, scopeId)
    }
    this.emitUpdate(record)
  }

  private handleNativeDownloadEvent(
    session: SnapshotSession,
    payload: {
      type?: string
      snapshot?: DownloadSnapshot
      id?: string
      changedFields?: string[]
      occurredAt?: number
    },
  ): void {
    let record: DownloadRecord | undefined
    if (payload.snapshot) {
      record = normalizeSnapshot(payload.snapshot, this.sessionContexts.get(session)) ?? undefined
      if (record) {
        this.records.set(record.id, record)
        this.recordSessions.set(record.id, session)
        const scopeId = this.sessionScopes.get(session)
        if (scopeId) {
          this.recordScopes.set(record.id, scopeId)
        }
        this.emitUpdate(record)
      }
    }

    const type = normalizeDownloadEventType(payload.type)
    if (!type) return
    this.emitEvent({
      type,
      ...(record ? { snapshot: record } : {}),
      ...(payload.id ? { id: String(payload.id) } : {}),
      changedFields: Array.isArray(payload.changedFields) ? payload.changedFields : [],
      occurredAt: normalizeEpochMs(payload.occurredAt, Date.now()) ?? Date.now(),
    })
  }

  private handleNativeSnapshotRemoved(id: string): void {
    const record = this.records.get(id)
    if (!record || !isTerminalDownload(record)) {
      this.removeLocalRecord(id)
      return
    }

    // Chromium can evict completed native DownloadItems shortly after completion.
    // Keep Radius's terminal snapshot so tray recency, file actions, and explicit
    // clear/remove flows stay controlled by Radius's 24-hour visibility window.
    this.recordSessions.delete(id)
    this.recordItems.delete(id)
  }

  private removeLocalRecord(id: string): void {
    const scopeId = this.recordScopes.get(id) ?? null
    const existed = this.records.delete(id)
    this.recordSessions.delete(id)
    this.recordItems.delete(id)
    this.recordScopes.delete(id)
    if (existed) {
      this.emitRemoved(id, scopeId)
    }
  }

  private emitUpdate(record: DownloadRecord): void {
    const scopeId = this.recordScopes.get(record.id) ?? null
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && this.shouldNotifyWindow(window, scopeId)) {
        window.webContents.send(DOWNLOADS_UPDATED_EVENT, record)
      }
    }

    this.emitServiceChanged(record, scopeId)
  }

  private emitEvent(event: DownloadsEventPayload): void {
    const scopeId = event.snapshot
      ? this.recordScopes.get(event.snapshot.id) ?? null
      : event.id ? this.recordScopes.get(event.id) ?? null : null
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && this.shouldNotifyWindow(window, scopeId)) {
        window.webContents.send(DOWNLOADS_EVENT, event)
      }
    }
  }

  private emitRemoved(id: string, scopeId: string | null): void {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && this.shouldNotifyWindow(window, scopeId)) {
        window.webContents.send(DOWNLOADS_REMOVED_EVENT, { id })
      }
    }

    this.emitServiceChanged(null, scopeId)
  }

  private shouldNotifyWindow(window: BrowserWindow, scopeId: string | null): boolean {
    return !scopeId || this.resolveWindowScope(window) === scopeId
  }

  private emitServiceChanged(record: DownloadRecord | null, scopeId: string | null): void {
    for (const listener of this.updateListeners) {
      try {
        listener(record, scopeId)
      } catch {
        // Listener errors must not interrupt Electron's download lifecycle.
      }
    }
  }

  private createRecord(id: string, item: DownloadItem): DownloadRecord {
    const status = item.isPaused() ? 'paused' : 'progressing'
    const state = snapshotStateFromStatus(status)
    const receivedBytes = item.getReceivedBytes()
    const rawTotalBytes = item.getTotalBytes()
    const totalBytes = rawTotalBytes > 0 ? rawTotalBytes : null
    const progress = {
      receivedBytes,
      totalBytes,
      bytesPerSecond: getCurrentBytesPerSecond(item),
      fraction: totalBytes === null ? null : Math.max(0, Math.min(1, receivedBytes / totalBytes)),
    }

    return {
      id,
      url: item.getURL(),
      filename: deriveDisplayFilename(item, deriveFilename(item)),
      savePath: item.getSavePath() || '',
      state,
      progress,
      capabilities: defaultCapabilitiesForState(state, item.getSavePath() || ''),
      identity: { id, stableId: id },
      source: { url: item.getURL(), finalUrl: item.getURL(), urlChain: [item.getURL()] },
      response: {
        mimeType: item.getMimeType(),
        contentDisposition: typeof item.getContentDisposition === 'function'
          ? item.getContentDisposition()
          : '',
      },
      file: {
        filename: deriveDisplayFilename(item, deriveFilename(item)),
        displayFilename: deriveDisplayFilename(item, deriveFilename(item)),
        savePath: item.getSavePath() || '',
        targetPath: item.getSavePath() || '',
      },
      lifecycle: {
        state,
        paused: item.isPaused(),
        resumable: item.canResume(),
        terminal: false,
      },
      safety: {
        warningKind: 'none',
        promptState: 'none',
        status: 'none',
      },
      lifecycleStage: state === 'paused' ? 'paused' : progress.totalBytes === null ? 'unknown-size' : 'downloading',
      receivedBytes,
      totalBytes: totalBytes ?? 0,
      bytesPerSecond: progress.bytesPerSecond,
      status,
      startedAt: Date.now(),
    }
  }
}

export const downloadService = new DownloadService()
