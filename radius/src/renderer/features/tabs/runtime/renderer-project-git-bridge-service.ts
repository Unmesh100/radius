import { rendererProjectCommandService } from './renderer-project-command-service'
import type { NativeBrowserShellTabsSource } from '@renderer/features/native-shell/native-browser-shell-tabs-source'
import {
  postProjectBranchesToNewtabPage,
} from '@renderer/features/tabs/internal-pages/newtab-host-bridge'
import type { NewtabHostWebContents } from '@renderer/features/tabs/internal-pages/newtab-host-bridge-helpers'
import {
  subscribeToNewtabReady,
  type NewtabReadyRequest,
} from '@renderer/features/tabs/internal-pages/newtab-events'
import {
  cacheProjectGitSurfaceStatus,
} from '@renderer/features/tabs/internal-pages/project-git-surface-state'
import {
  browserShellTabExtrasStore,
  type BrowserShellTabExtras,
} from '@renderer/features/tabs/state/tab-extras-store'
import { NEWTAB_ATTACHED_PROJECT_PLACEHOLDER_PATH } from '@shared/internal-pages/contracts/chat'
import type {
  ProjectGitCheckoutBranchRequest,
  ProjectGitCommitAndCheckoutBranchRequest,
  ProjectGitRequestKind,
  ProjectGitStatusRequest,
  ProjectGitStatusResponse,
} from '@shared/project-git/contracts'

type ProjectGitBridgeSource = Pick<NativeBrowserShellTabsSource, 'getSnapshot' | 'subscribe'>

interface ProjectGitRequestMetadata {
  requestId?: number
  requestKind?: ProjectGitRequestKind
}

type ProjectGitBridgePayload = Record<string, unknown>

interface ProjectGitBridgeRecord {
  cleanup: Array<() => void>
  pathRevision: number
  projectPath: string | null
  tabId: number
  webContents: NewtabHostWebContents
}

export interface RendererProjectGitBridgeEvents {
  available: () => boolean
  subscribeReady: (listener: (request: NewtabReadyRequest) => void) => () => void
}

export interface RendererProjectGitBridgeHost {
  attachWorktree: (tabId: number, path: string) => Promise<void>
  cache: (response: ProjectGitStatusResponse) => void
  checkoutBranch: (request: ProjectGitCheckoutBranchRequest) => Promise<ProjectGitStatusResponse>
  commitAndCheckoutBranch: (
    request: ProjectGitCommitAndCheckoutBranchRequest,
  ) => Promise<ProjectGitStatusResponse>
  createAndCheckoutBranch: (
    request: ProjectGitCheckoutBranchRequest,
  ) => Promise<ProjectGitStatusResponse>
  post: (webContents: NewtabHostWebContents, response: ProjectGitStatusResponse) => void
  status: (request: ProjectGitStatusRequest) => Promise<ProjectGitStatusResponse>
}

export interface RendererProjectGitBridgeTabExtrasSource {
  getExtras: (tabId: number) => BrowserShellTabExtras | undefined
  subscribe: (listener: () => void) => () => void
}

const MISSING_PROJECT_PATH_ERROR = 'Project path is unavailable. Reattach the project and try again.'

function emptyBranchState(projectPath: string): ProjectGitStatusResponse {
  return {
    success: true,
    projectPath,
    isGitRepository: false,
    currentBranch: null,
    defaultBranch: null,
    dirtyFileCount: 0,
    branches: [],
  }
}

function toProjectGitBridgePayload(payload: unknown): ProjectGitBridgePayload {
  return payload !== null && typeof payload === 'object' ? payload as ProjectGitBridgePayload : {}
}

function optionalPayloadString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error || 'Project git request failed.')
}

function projectGitBridgeFailure(
  projectPath: string | null,
  error: unknown,
): ProjectGitStatusResponse {
  return {
    success: false,
    projectPath: projectPath ?? '',
    isGitRepository: false,
    currentBranch: null,
    defaultBranch: null,
    dirtyFileCount: 0,
    branches: [],
    error: getErrorMessage(error),
    errorType: 'git-command-failed',
  }
}

export function resolveProjectGitBridgePath(
  currentProjectPath: string | null,
  requestedProjectPath?: string | null,
): string | null {
  const current = currentProjectPath?.trim() || null
  const requestedValue = requestedProjectPath?.trim() || null
  const requested = requestedValue === NEWTAB_ATTACHED_PROJECT_PLACEHOLDER_PATH
    ? null
    : requestedValue
  if (current && requested && requested !== current) return current
  return requested ?? current
}

function metadataFromPayload(
  rawPayload: unknown,
  requestKind: ProjectGitRequestKind,
): ProjectGitRequestMetadata {
  const payload = toProjectGitBridgePayload(rawPayload)
  const requestId = Number(payload.requestId)
  return {
    requestKind: typeof payload.requestKind === 'string'
      ? payload.requestKind as ProjectGitRequestKind
      : requestKind,
    ...(Number.isFinite(requestId) ? { requestId } : {}),
  }
}

function withRequestMetadata(
  response: ProjectGitStatusResponse,
  metadata: ProjectGitRequestMetadata,
): ProjectGitStatusResponse {
  return { ...response, ...metadata }
}

/** Window-lifetime owner of project branch commands from internal pages. */
export class RendererProjectGitBridgeService {
  private owner: object | null = null
  private source: ProjectGitBridgeSource | null = null
  private record: ProjectGitBridgeRecord | null = null
  private unsubscribeSource: (() => void) | null = null
  private unsubscribeExtras: (() => void) | null = null
  private unsubscribeReady: (() => void) | null = null

  constructor(
    private readonly extras: RendererProjectGitBridgeTabExtrasSource = browserShellTabExtrasStore,
    private readonly host: RendererProjectGitBridgeHost = {
      attachWorktree: async (tabId, path) => {
        const result = await rendererProjectCommandService.attachProjectToBrowserTabAndGroup(tabId, path)
        if (result.status !== 'completed') {
          throw new Error(result.status === 'rejected' ? result.message : 'Worktree switch was cancelled.')
        }
      },
      cache: cacheProjectGitSurfaceStatus,
      checkoutBranch: (request) => window.browserShell.projectGit.checkoutBranch(request),
      commitAndCheckoutBranch: (request) => (
        window.browserShell.projectGit.commitAndCheckoutBranch(request)
      ),
      createAndCheckoutBranch: (request) => (
        window.browserShell.projectGit.createAndCheckoutBranch(request)
      ),
      post: postProjectBranchesToNewtabPage,
      status: (request) => window.browserShell.projectGit.status(request),
    },
    private readonly events: RendererProjectGitBridgeEvents = {
      available: () => typeof window !== 'undefined',
      subscribeReady: subscribeToNewtabReady,
    },
  ) {}

  bind(owner: object, source: ProjectGitBridgeSource): void {
    if (this.owner !== owner || this.source !== source) this.stop()
    this.owner = owner
    this.source = source
    if (!this.events.available()) return
    if (!this.unsubscribeSource) this.unsubscribeSource = source.subscribe(this.refresh)
    if (!this.unsubscribeExtras) this.unsubscribeExtras = this.extras.subscribe(this.refresh)
    if (!this.unsubscribeReady) {
      this.unsubscribeReady = this.events.subscribeReady(({ browserTabId }) => {
        const record = this.record
        if (!record || record.webContents.id !== browserTabId) return
        void this.refreshProjectBranches(record)
      })
    }
    this.refresh()
  }

  release(owner: object): boolean {
    if (this.owner !== owner) return false
    this.stop()
    return true
  }

  private readonly refresh = (): void => {
    const snapshot = this.source?.getSnapshot()
    const activeTab = snapshot?.activeTabId === null
      ? snapshot.tabs.find((tab) => tab.active) ?? null
      : snapshot?.tabs.find((tab) => tab.tabId === snapshot.activeTabId) ?? null
    const webContents = activeTab
      ? snapshot?.getWebContentsById(activeTab.tabId) as NewtabHostWebContents | null
      : null
    if (!activeTab || !webContents) {
      this.releaseRecord()
      return
    }
    const projectPath = this.extras.getExtras(activeTab.tabId)?.projectPath?.trim() || null
    if (this.record?.webContents !== webContents) {
      this.releaseRecord()
      const record: ProjectGitBridgeRecord = {
        cleanup: [],
        pathRevision: 0,
        projectPath,
        tabId: activeTab.tabId,
        webContents,
      }
      this.record = record
      void this.refreshProjectBranches(record)
      void this.install(record)
      return
    }
    if (this.record.projectPath === projectPath) return
    this.record.projectPath = projectPath
    this.record.pathRevision += 1
    void this.refreshProjectBranches(this.record)
  }

  private async install(record: ProjectGitBridgeRecord): Promise<void> {
    try {
      await record.webContents.internalPages?.refreshInfo?.()
    } catch {
      // Non-internal pages do not need branch handlers.
    }
    try {
      await record.webContents.internalPages?.whenReady?.()
    } catch {
      // Older ContentView builds may not expose whenReady; install anyway.
    }
    if (this.record !== record) return
    const onMessage = record.webContents.internalPages?.onMessage
    if (!onMessage) return

    record.cleanup = [
      onMessage('chat:project-branches-refresh', (payload) => {
        void this.handleRefresh(record, payload)
      }),
      onMessage('newtab:project-branches-refresh', (payload) => {
        void this.handleRefresh(record, payload)
      }),
      onMessage('chat:project-branch-checkout', (payload) => {
        void this.handleCheckout(record, payload, 'checkout')
      }),
      onMessage('newtab:project-branch-checkout', (payload) => {
        void this.handleCheckout(record, payload, 'checkout')
      }),
      onMessage('chat:project-branch-create-checkout', (payload) => {
        void this.handleCheckout(record, payload, 'create-checkout')
      }),
      onMessage('newtab:project-branch-create-checkout', (payload) => {
        void this.handleCheckout(record, payload, 'create-checkout')
      }),
      onMessage('chat:project-branch-commit-checkout', (payload) => {
        void this.handleCheckout(record, payload, 'commit-checkout')
      }),
      onMessage('newtab:project-branch-commit-checkout', (payload) => {
        void this.handleCheckout(record, payload, 'commit-checkout')
      }),
    ]
  }

  private async handleRefresh(record: ProjectGitBridgeRecord, rawPayload: unknown): Promise<void> {
    const payload = toProjectGitBridgePayload(rawPayload)
    const path = resolveProjectGitBridgePath(
      record.projectPath,
      optionalPayloadString(payload.projectPath),
    )
    await this.refreshProjectBranches(record, metadataFromPayload(rawPayload, 'refresh'), path)
  }

  private async handleCheckout(
    record: ProjectGitBridgeRecord,
    rawPayload: unknown,
    kind: 'checkout' | 'create-checkout' | 'commit-checkout',
  ): Promise<void> {
    const payload = toProjectGitBridgePayload(rawPayload)
    const path = resolveProjectGitBridgePath(
      record.projectPath,
      optionalPayloadString(payload.projectPath),
    )
    const branchName = String(payload.branchName ?? '').trim()
    const metadata = metadataFromPayload(rawPayload, kind)
    const pathRevision = record.pathRevision
    if (!path) {
      this.postFailure(record, path, new Error(MISSING_PROJECT_PATH_ERROR), metadata)
      return
    }
    if (!branchName) {
      this.postFailure(record, path, new Error('Branch name is required.'), metadata)
      return
    }

    try {
      const response = kind === 'checkout'
        ? await this.host.checkoutBranch({ projectPath: path, branchName })
        : kind === 'create-checkout'
          ? await this.host.createAndCheckoutBranch({ projectPath: path, branchName })
          : await this.host.commitAndCheckoutBranch({
              projectPath: path,
              branchName,
              message: String(payload.message ?? '').trim(),
              includeUnstaged: payload.includeUnstaged !== false,
            })
      if (!response.success && response.errorType === 'branch-in-other-worktree' && response.worktreePath) {
        if (this.record !== record || record.pathRevision !== pathRevision) return
        const target = await this.host.status({ projectPath: response.worktreePath })
        if (this.record !== record || record.pathRevision !== pathRevision) return
        if (!target.success || target.projectPath !== response.worktreePath || target.currentBranch !== branchName) {
          throw new Error('The selected branch is no longer available in that worktree.')
        }
        await this.host.attachWorktree(record.tabId, target.projectPath)
        // Attachment can publish the destination path before its promise resolves.
        if (record.pathRevision === pathRevision || record.projectPath === target.projectPath) {
          this.postResponse(record, target, metadata)
        }
        return
      }
      this.postResponse(record, response, metadata, pathRevision)
    } catch (error) {
      this.postFailure(record, path, error, metadata, pathRevision)
    }
  }

  private async refreshProjectBranches(
    record: ProjectGitBridgeRecord,
    metadata: ProjectGitRequestMetadata = {},
    projectPath = record.projectPath,
  ): Promise<void> {
    const pathRevision = record.pathRevision
    if (!projectPath) {
      this.postResponse(record, emptyBranchState(''), metadata, pathRevision)
      return
    }
    try {
      this.postResponse(
        record,
        await this.host.status({ projectPath }),
        metadata,
        pathRevision,
      )
    } catch (error) {
      this.postFailure(record, projectPath, error, metadata, pathRevision)
    }
  }

  private postFailure(
    record: ProjectGitBridgeRecord,
    projectPath: string | null,
    error: unknown,
    metadata: ProjectGitRequestMetadata,
    pathRevision = record.pathRevision,
  ): void {
    this.postResponse(
      record,
      projectGitBridgeFailure(projectPath, error),
      metadata,
      pathRevision,
    )
  }

  private postResponse(
    record: ProjectGitBridgeRecord,
    response: ProjectGitStatusResponse,
    metadata: ProjectGitRequestMetadata,
    pathRevision = record.pathRevision,
  ): void {
    if (this.record !== record || record.pathRevision !== pathRevision) return
    const nextResponse = withRequestMetadata(response, metadata)
    this.host.cache(nextResponse)
    this.host.post(record.webContents, nextResponse)
  }

  private releaseRecord(): void {
    const record = this.record
    this.record = null
    if (!record) return
    for (const cleanup of record.cleanup.splice(0)) cleanup()
  }

  private stop(): void {
    this.releaseRecord()
    this.unsubscribeSource?.()
    this.unsubscribeExtras?.()
    this.unsubscribeReady?.()
    this.unsubscribeSource = null
    this.unsubscribeExtras = null
    this.unsubscribeReady = null
    this.owner = null
    this.source = null
  }
}

export const rendererProjectGitBridgeService = new RendererProjectGitBridgeService()
