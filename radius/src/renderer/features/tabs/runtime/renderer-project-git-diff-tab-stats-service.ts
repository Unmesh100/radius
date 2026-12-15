import type { NativeBrowserShellTabsSource } from '@renderer/features/native-shell/native-browser-shell-tabs-source'
import {
  CONTENT_VIEW_INTERNAL_PAGE_CHANNEL,
  toInternalPageMessageEnvelope,
} from '@renderer/features/tabs/internal-pages/internal-page-message-envelope'
import type { BrowserTab } from '@renderer/features/tabs/runtime/browser-tab-model'
import type { WebContentsHandle } from '@renderer/features/tabs/runtime/tab-manager'
import {
  clearProjectGitDiffTabStats,
  pruneProjectGitDiffTabStats,
  setProjectGitDiffTabStats,
} from '@renderer/features/tabs/state/project-git-diff-tab-stats-store'
import {
  PROJECT_GIT_DIFF_STATS_CHANGED_CHANNEL,
  type ProjectGitDiffStatsChangedMessage,
} from '@shared/internal-pages/contracts/diffs'
import { parseProjectGitDiffPageUrl, type ProjectGitDiffPageUrlPayload } from '@shared/internal-pages/urls'

type ProjectGitDiffStatsSource = Pick<NativeBrowserShellTabsSource, 'getSnapshot' | 'subscribe'>

type ProjectGitDiffStatsWebContents = WebContentsHandle & {
  internalPages?: {
    onMessage?: (channel: string, handler: (payload: unknown) => void) => () => void
    refreshInfo?: () => Promise<unknown>
    whenReady?: () => Promise<unknown>
  }
  addEventListener?: (type: string, listener: EventListener) => void
  removeEventListener?: (type: string, listener: EventListener) => void
  url?: string
}

interface ProjectGitDiffStatsAttachment {
  cleanup: () => void
  urlKey: string
  webContentsId: number
}

export interface RendererProjectGitDiffTabStatsHost {
  clear: (tabId: number) => void
  prune: (liveTabIds: ReadonlySet<number>) => void
  set: (tabId: number, message: ProjectGitDiffStatsChangedMessage) => void
  wait: (delayMs: number) => Promise<void>
}

type MessagePayload = Record<string, unknown>

const DIFF_STATS_BRIDGE_ATTACH_ATTEMPTS = 40
const DIFF_STATS_BRIDGE_ATTACH_RETRY_MS = 50

function toMessagePayload(value: unknown): MessagePayload {
  return value !== null && typeof value === 'object' ? value as MessagePayload : {}
}

function normalizedNullableString(value: unknown): string | null {
  const normalized = typeof value === 'string' ? value.trim() : ''
  return normalized || null
}

function normalizeDiffStatsMode(value: unknown): ProjectGitDiffStatsChangedMessage['mode'] {
  return value === 'staged' || value === 'unstaged' ? value : 'branch'
}

export function toProjectGitDiffStatsChangedMessage(
  value: unknown,
): ProjectGitDiffStatsChangedMessage | null {
  const record = toMessagePayload(value)
  const projectPath = normalizedNullableString(record.projectPath)
  if (!projectPath) return null
  const additions = Number(record.additions)
  const deletions = Number(record.deletions)
  return {
    projectPath,
    mode: normalizeDiffStatsMode(record.mode),
    baseBranch: normalizedNullableString(record.baseBranch),
    turnId: normalizedNullableString(record.turnId),
    additions: Number.isFinite(additions) ? additions : 0,
    deletions: Number.isFinite(deletions) ? deletions : 0,
    ...(record.partialTotals === true ? { partialTotals: true } : {}),
  }
}

function projectGitDiffTabUrlKey(payload: ProjectGitDiffPageUrlPayload): string {
  return [
    payload.projectPath,
    payload.turnId?.trim() || '',
    payload.mode ?? 'branch',
    payload.baseBranch?.trim() || '',
  ].join('\0')
}

export function projectGitDiffStatsMessageMatchesTarget(
  payload: ProjectGitDiffPageUrlPayload,
  message: ProjectGitDiffStatsChangedMessage,
): boolean {
  if (payload.projectPath !== message.projectPath) return false

  const expectedTurnId = normalizedNullableString(payload.turnId)
  if (expectedTurnId !== normalizedNullableString(message.turnId)) return false
  if (expectedTurnId) return true

  const expectedMode = payload.mode ?? 'branch'
  if (message.mode !== expectedMode) return false
  const expectedBaseBranch = normalizedNullableString(payload.baseBranch)
  return !expectedBaseBranch
    || normalizedNullableString(message.baseBranch) === expectedBaseBranch
}

function webContentsUrl(
  webContents: ProjectGitDiffStatsWebContents,
  fallbackUrl: string | null | undefined,
): string {
  const rawUrl = typeof webContents.url === 'string' ? webContents.url.trim() : ''
  return rawUrl || fallbackUrl || ''
}

const DEFAULT_HOST: RendererProjectGitDiffTabStatsHost = {
  clear: clearProjectGitDiffTabStats,
  prune: pruneProjectGitDiffTabStats,
  set: setProjectGitDiffTabStats,
  wait: (delayMs) => new Promise((resolve) => globalThis.setTimeout(resolve, delayMs)),
}

/** Window-lifetime registry for project-diff page statistics listeners. */
export class RendererProjectGitDiffTabStatsService {
  private owner: object | null = null
  private source: ProjectGitDiffStatsSource | null = null
  private unsubscribeSource: (() => void) | null = null
  private readonly attachments = new Map<number, ProjectGitDiffStatsAttachment>()

  constructor(private readonly host: RendererProjectGitDiffTabStatsHost = DEFAULT_HOST) {}

  bind(owner: object, source: ProjectGitDiffStatsSource): void {
    if (this.owner !== owner || this.source !== source) {
      this.stop()
      this.owner = owner
      this.source = source
      this.unsubscribeSource = source.subscribe(this.reconcile)
    }
    this.reconcile()
  }

  release(owner: object): boolean {
    if (this.owner !== owner) return false
    this.stop()
    return true
  }

  private readonly reconcile = (): void => {
    const source = this.source
    if (!this.owner || !source) return
    const snapshot = source.getSnapshot()
    const liveTabIds = new Set(snapshot.tabs.map((tab) => tab.tabId))
    this.host.prune(liveTabIds)

    const diffTabs = new Map<number, { tab: BrowserTab; urlKey: string }>()
    for (const tab of snapshot.tabs) {
      const target = parseProjectGitDiffPageUrl(tab.url, { includeTurnFiles: false })
      if (target) diffTabs.set(tab.tabId, { tab, urlKey: projectGitDiffTabUrlKey(target) })
    }

    for (const [tabId, attachment] of this.attachments) {
      const diffTab = diffTabs.get(tabId)
      const shouldDetach = !diffTab
        || diffTab.urlKey !== attachment.urlKey
        || diffTab.tab.webContentsId !== attachment.webContentsId
      if (!shouldDetach) continue
      attachment.cleanup()
      this.attachments.delete(tabId)
      this.host.clear(tabId)
    }

    for (const [tabId, diffTab] of diffTabs) {
      if (this.attachments.has(tabId)) continue
      const webContents = snapshot.getWebContentsById(tabId) as ProjectGitDiffStatsWebContents | null
      if (!webContents || webContents.isDestroyed) continue
      const attachment: ProjectGitDiffStatsAttachment = {
        webContentsId: webContents.id,
        urlKey: diffTab.urlKey,
        cleanup: () => undefined,
      }
      attachment.cleanup = this.installListener({
        attachment,
        source,
        tabId,
        webContents,
      })
      this.attachments.set(tabId, attachment)
    }
  }

  private installListener({
    attachment,
    source,
    tabId,
    webContents,
  }: {
    attachment: ProjectGitDiffStatsAttachment
    source: ProjectGitDiffStatsSource
    tabId: number
    webContents: ProjectGitDiffStatsWebContents
  }): () => void {
    let disposed = false
    let internalPageCleanup: (() => void) | null = null

    const handleStatsPayload = (rawPayload: unknown): void => {
      if (disposed || this.attachments.get(tabId) !== attachment) return
      const message = toProjectGitDiffStatsChangedMessage(rawPayload)
      if (!message) return
      const tab = source.getSnapshot().tabs.find((candidate) => candidate.tabId === tabId) ?? null
      const rawUrl = webContentsUrl(webContents, tab?.url)
      const target = parseProjectGitDiffPageUrl(rawUrl, { includeTurnFiles: false })
      if (!target || !projectGitDiffStatsMessageMatchesTarget(target, message)) return
      attachment.urlKey = projectGitDiffTabUrlKey(target)
      this.host.set(tab?.tabId ?? tabId, message)
    }

    const attachInternalPageListener = (): boolean => {
      if (internalPageCleanup) return true
      const onMessage = webContents.internalPages?.onMessage
      if (typeof onMessage !== 'function') return false
      internalPageCleanup = onMessage(
        PROJECT_GIT_DIFF_STATS_CHANGED_CHANNEL,
        handleStatsPayload,
      )
      return true
    }

    const rawIpcListener = ((event: Event) => {
      const rawEvent = event as Event & { channel?: unknown; args?: unknown }
      if (rawEvent.channel !== CONTENT_VIEW_INTERNAL_PAGE_CHANNEL) return
      const envelope = toInternalPageMessageEnvelope(rawEvent.args)
      if (envelope?.channel !== PROJECT_GIT_DIFF_STATS_CHANGED_CHANNEL) return
      handleStatsPayload(envelope.args)
    }) as EventListener

    if (
      typeof webContents.addEventListener === 'function'
      && typeof webContents.removeEventListener === 'function'
    ) {
      webContents.addEventListener('ipc-message', rawIpcListener)
    }

    void (async () => {
      for (let attempt = 0; attempt < DIFF_STATS_BRIDGE_ATTACH_ATTEMPTS; attempt += 1) {
        if (disposed || attachInternalPageListener()) return
        try { await webContents.internalPages?.refreshInfo?.() } catch { /* retry */ }
        if (disposed || attachInternalPageListener()) return
        try { await webContents.internalPages?.whenReady?.() } catch { /* retry */ }
        if (disposed || attachInternalPageListener()) return
        await this.host.wait(DIFF_STATS_BRIDGE_ATTACH_RETRY_MS)
      }
    })()

    return () => {
      disposed = true
      internalPageCleanup?.()
      if (
        typeof webContents.addEventListener === 'function'
        && typeof webContents.removeEventListener === 'function'
      ) {
        webContents.removeEventListener('ipc-message', rawIpcListener)
      }
    }
  }

  private stop(): void {
    this.unsubscribeSource?.()
    this.unsubscribeSource = null
    for (const attachment of this.attachments.values()) attachment.cleanup()
    this.attachments.clear()
    this.owner = null
    this.source = null
  }
}

export const rendererProjectGitDiffTabStatsService =
  new RendererProjectGitDiffTabStatsService()
