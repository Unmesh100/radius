import { recordChatCreationSeedCheck } from './creation-monitoring'
import { chatCreationSeed } from './creation-bootstrap'
import { creationBranchLabel, chatCreationScopeKey } from '@shared/chat/chat-creation-seed'
import { WorktreeCreationFailure } from '../newtab/components/worktree-creation-failure'
import React from 'react'
import { ChevronDown, GitBranch, LoaderCircle, Plus } from 'lucide-react'
import {
  NEWTAB_ATTACHED_PROJECT_PLACEHOLDER_PATH, type ChatPageSnapshot,
  type NewtabProjectGitRequestMetadata, type NewtabTabSnapshot,
} from '@shared/internal-pages/contracts/chat'
import {
  type NewtabArchivedProject, type NewtabRecentProject,
} from '@shared/internal-pages/newtab-commands'
import {
  sendChatSurfaceAttachProject, sendChatSurfaceArchiveRecentProject,
  sendChatSurfaceDeleteArchivedProject, sendChatSurfaceRemoveProject,
  sendChatSurfaceRestoreArchivedProject, sendChatSurfaceSelectRecentProject,
} from '@shared/internal-pages/chat-surface-commands'
import type {
  ProjectGitCheckoutBranchRequest,
  ProjectGitCommitAndCheckoutBranchRequest,
  ProjectGitRequestKind,
  ProjectGitStatusRequest,
  ProjectGitStatusResponse,
} from '@shared/project-git/contracts'
import { debugProjectGitBranchSync } from '@renderer/features/project-git/debug/project-git-branch-sync-debug'
import type { ChatComposerController } from '@renderer/features/chat/components/chat-surface'
import Tooltip from '@renderer/components/native-tooltip'
import { ProjectGitBlockedCheckoutModal } from '@renderer/features/project-git/components/project-git-blocked-checkout-modal'
import { ProjectGitCommitCheckoutModal } from '@renderer/features/project-git/components/project-git-commit-checkout-modal'
import { ProjectGitCreateBranchModal } from '@renderer/features/project-git/components/project-git-create-branch-modal'
import { WorkspaceIcon } from '@renderer/features/workspaces/components/workspace-icon'
import { resolveSurfaceWorktreeStatus } from '@renderer/features/tabs/lib/workspace-tab-descriptor'
import {
  toRecentProjectWorkspaceOptions,
  workspaceMetadataWithFallback,
} from '@renderer/features/workspaces/lib/workspace-metadata'
import { ProjectDropdown } from '../newtab/components/project-dropdown'
import {
  ArchiveWorktreeConfirmationModal,
  DeleteArchivedWorktreeConfirmationModal,
} from '../newtab/components/archive-worktree-confirmation-modal'
import { ProjectGitBranchMenuPortal } from '../newtab/components/project-git-branch-menu-portal'
import { logNewtabSplitDebug, summarizeDebugElement } from '../newtab/debug-log'
import { useProjectBranchWorkflow } from '../shared/use-project-branch-workflow'
import type { ChatPageBridge } from './use-chat-page-bridge'
import type { ChatFocus } from './use-chat-focus'
import type { ChatComposerState } from './use-chat-composer-state'
import type { ChatRuntimeSelection } from './use-chat-runtime-selection'
import type { ChatHistory } from './use-chat-history'

const PROJECT_TRIGGER_LABEL_FALLBACK = 'Work in a project'

const BRANCH_TRIGGER_LABEL_FALLBACK = 'Choose a branch'

const INTERNAL_CHAT_BRANCH_BRIDGE_REQUEST_ID_BASE = 1_000_000

const INTERNAL_CHAT_BRANCH_BRIDGE_TIMEOUT_MS = 30_000

interface PendingInternalChatBranchRequest {
  requestKind: ProjectGitRequestKind
  resolve: (response: ProjectGitStatusResponse) => void
  timeoutId: number
}

function internalChatBranchOperationFailure(
  projectPath: string,
  requestId: number,
  requestKind: ProjectGitRequestKind,
  error: string,
): ProjectGitStatusResponse {
  return {
    success: false,
    projectPath,
    isGitRepository: false,
    currentBranch: null,
    defaultBranch: null,
    dirtyFileCount: 0,
    branches: [],
    error,
    errorType: 'git-command-failed',
    requestId,
    requestKind,
  }
}

type ChatProjectAttachment = NewtabTabSnapshot['projectAttachment']

function getProjectLabel(projectPath: string): string {
  const normalized = projectPath.replace(/[\\/]+$/, '')
  return normalized.split(/[\\/]/).pop() || projectPath
}

function hasProjectAttachment(attachment: ChatProjectAttachment | null | undefined): boolean {
  return Boolean(attachment?.projectPath || attachment?.projectLabel)
}

function projectAttachmentFromChatContext(
  context: ChatPageSnapshot['context'] | null | undefined,
): ChatProjectAttachment | null {
  const identity = context?.identity
  const projectPath = identity?.projectPath?.trim() || null
  const projectLabel = identity?.projectLabel?.trim() || null
  if (!projectPath && !projectLabel) return null
  return {
    projectPath,
    projectLabel,
    workspaceKind: null,
    workspaceId: null,
    sourceProjectPath: null,
  }
}

export type ChatProject = ReturnType<typeof useChatProject>

export function useChatProject({ bridge, focus, composerState, selection, history }: {
  bridge: ChatPageBridge
  focus: ChatFocus
  composerState: Pick<ChatComposerState, 'fileInputRef'>
  selection: Pick<ChatRuntimeSelection, 'capabilities'>
  history: Pick<ChatHistory, 'shouldRenderStartComposerControls'>
}) {
  const {
    branchDropdownBranchesUpdatedRef, post, context, snapshot, newtabTabSnapshot,
    newtabGlobalSnapshot, projectBranchesUpdatedRef, conversationId, setProjectAttachment,
  } = bridge
  const {
    activeMenu, portalOwnerId, projectTriggerRef, closeMenu, toggleMenu, greetingProjectTriggerRef,
    branchTriggerRef,
  } = focus
  const { fileInputRef } = composerState
  const { capabilities } = selection
  const { shouldRenderStartComposerControls } = history

  const [worktreePendingArchive, setWorktreePendingArchive] =
    React.useState<NewtabRecentProject | null>(null)
  const [worktreePendingDelete, setWorktreePendingDelete] =
    React.useState<NewtabArchivedProject | null>(null)

  const branchDropdownRequestIdRef = React.useRef(INTERNAL_CHAT_BRANCH_BRIDGE_REQUEST_ID_BASE)
  const pendingBranchDropdownRequestsRef =
    React.useRef<Map<number, PendingInternalChatBranchRequest> | null>(null)
  if (pendingBranchDropdownRequestsRef.current === null) {
    pendingBranchDropdownRequestsRef.current = new Map()
  }
  const pendingBranchDropdownRequests = pendingBranchDropdownRequestsRef.current

  branchDropdownBranchesUpdatedRef.current = (payload) => {
    const requestId = payload.requestId
    if (typeof requestId !== 'number') return
    const pending = pendingBranchDropdownRequests.get(requestId)
    if (!pending || payload.requestKind !== pending.requestKind) return
    window.clearTimeout(pending.timeoutId)
    pendingBranchDropdownRequests.delete(requestId)
    pending.resolve(payload)
  }

  const logProjectTriggerEvent = React.useCallback((
    event: React.MouseEvent<HTMLButtonElement> | React.PointerEvent<HTMLButtonElement>,
  ) => {
    logNewtabSplitDebug('internal-chat-project-trigger', 'H9', event.type, {
      activeMenu,
      portalOwnerId,
      button: 'button' in event ? event.button : null,
      clientX: Math.round(event.clientX),
      clientY: Math.round(event.clientY),
      isTrusted: event.nativeEvent.isTrusted,
      target: summarizeDebugElement(event.target),
      currentTarget: summarizeDebugElement(event.currentTarget),
      elementFromPoint: summarizeDebugElement(document.elementFromPoint(event.clientX, event.clientY)),
      trigger: summarizeDebugElement(projectTriggerRef.current),
    })
  }, [activeMenu, portalOwnerId, projectTriggerRef])

  const requestBranchDropdownProjectGit = React.useCallback((
    projectPath: string,
    requestKind: ProjectGitRequestKind,
    dispatch: (metadata: NewtabProjectGitRequestMetadata) => void,
  ): Promise<ProjectGitStatusResponse> => {
    const requestId = branchDropdownRequestIdRef.current + 1
    branchDropdownRequestIdRef.current = requestId

    return new Promise((resolve) => {
      const timeoutId = window.setTimeout(() => {
        pendingBranchDropdownRequests.delete(requestId)
        resolve(internalChatBranchOperationFailure(
          projectPath,
          requestId,
          requestKind,
          'Timed out waiting for branch operation.',
        ))
      }, INTERNAL_CHAT_BRANCH_BRIDGE_TIMEOUT_MS)

      pendingBranchDropdownRequests.set(requestId, {
        requestKind,
        resolve,
        timeoutId,
      })

      try {
        dispatch({ requestId, requestKind })
      } catch (error) {
        window.clearTimeout(timeoutId)
        pendingBranchDropdownRequests.delete(requestId)
        resolve(internalChatBranchOperationFailure(
          projectPath,
          requestId,
          requestKind,
          error instanceof Error ? error.message : 'Unable to send branch operation.',
        ))
      }
    })
  }, [pendingBranchDropdownRequests])

  React.useEffect(() => () => {
    for (const pending of pendingBranchDropdownRequests.values()) {
      window.clearTimeout(pending.timeoutId)
    }
    pendingBranchDropdownRequests.clear()
  }, [pendingBranchDropdownRequests])

  const branchDropdownProjectGit = React.useMemo<NonNullable<ChatComposerController['branchProjectGit']>>(() => ({
    status: (request: ProjectGitStatusRequest) =>
      requestBranchDropdownProjectGit(request.projectPath, 'refresh', (metadata) => {
        post('chat:project-branches-refresh', {
          projectPath: request.projectPath,
          ...metadata,
        })
      }),
    checkoutBranch: (request: ProjectGitCheckoutBranchRequest) =>
      requestBranchDropdownProjectGit(request.projectPath, 'checkout', (metadata) => {
        post('chat:project-branch-checkout', {
          projectPath: request.projectPath,
          branchName: request.branchName,
          ...metadata,
        })
      }),
    createAndCheckoutBranch: (request: ProjectGitCheckoutBranchRequest) =>
      requestBranchDropdownProjectGit(request.projectPath, 'create-checkout', (metadata) => {
        post('chat:project-branch-create-checkout', {
          projectPath: request.projectPath,
          branchName: request.branchName,
          ...metadata,
        })
      }),
    commitAndCheckoutBranch: (request: ProjectGitCommitAndCheckoutBranchRequest) =>
      requestBranchDropdownProjectGit(request.projectPath, 'commit-checkout', (metadata) => {
        post('chat:project-branch-commit-checkout', {
          projectPath: request.projectPath,
          branchName: request.branchName,
          message: request.message,
          ...(typeof request.includeUnstaged === 'boolean'
            ? { includeUnstaged: request.includeUnstaged }
            : {}),
          ...metadata,
        })
      }),
  }), [post, requestBranchDropdownProjectGit])

  const contextProjectAttachment = React.useMemo(
    () => projectAttachmentFromChatContext(context),
    [context],
  )
  const surfaceProjectAttachment = React.useMemo<ChatProjectAttachment | null>(() => {
    const project = snapshot?.surface?.project
    if (!project || !hasProjectAttachment(project)) return null
    return project
  }, [snapshot?.surface?.project])
  const projectAttachment = React.useMemo<ChatProjectAttachment>(
    () => surfaceProjectAttachment
      ?? (hasProjectAttachment(newtabTabSnapshot.projectAttachment)
      ? newtabTabSnapshot.projectAttachment
      : contextProjectAttachment ?? newtabTabSnapshot.projectAttachment),
    [contextProjectAttachment, newtabTabSnapshot.projectAttachment, surfaceProjectAttachment],
  )
  const surfaceGit = snapshot?.surface?.git
  const recentProjects = newtabGlobalSnapshot.recentProjects
  const archivedProjects = newtabGlobalSnapshot.archivedProjects
  const hasAttachedProject = hasProjectAttachment(projectAttachment)
  const projectAttachmentPath = projectAttachment.projectPath === NEWTAB_ATTACHED_PROJECT_PLACEHOLDER_PATH
    ? null
    : projectAttachment.projectPath
  const attachedRecentProject = React.useMemo(
    () => recentProjects.find((project) => project.path === projectAttachmentPath) ?? null,
    [projectAttachmentPath, recentProjects],
  )
  const composerProjectPath = projectAttachmentPath ?? context?.identity.projectPath ?? null
  const matchesCreationProject = Boolean(chatCreationSeed?.project && (
    projectAttachment.projectPath === NEWTAB_ATTACHED_PROJECT_PLACEHOLDER_PATH
    || (composerProjectPath && chatCreationScopeKey(composerProjectPath) === chatCreationSeed.project.scopeKey)
  ))
  const worktreeStatus = resolveSurfaceWorktreeStatus(
    projectAttachment.worktreeStatus,
    attachedRecentProject?.worktreeStatus,
    projectAttachment.worktreeRetrying,
  )
  const worktreeError = projectAttachment.worktreeError?.trim() || null
  const isWorktreeCreating = projectAttachment.workspaceKind === 'worktree' && worktreeStatus === 'creating'
  const isWorktreeFailed = projectAttachment.workspaceKind === 'worktree' && worktreeStatus === 'failed'
  const isWorktreeUnavailable = isWorktreeCreating || isWorktreeFailed
  // The attachment placeholder is presentation only. Starting a workflow for
  // it accepts the bridge's initial empty-path reset as a resolved Git result.
  const branchWorkflowProjectPath = isWorktreeUnavailable
    ? null
    : composerProjectPath
  const {
    branchOptions,
    branchNames,
    pendingBranchName,
    branchError,
    createBranchOpen,
    newBranchName,
    blockedCheckout,
    isCommitModalOpen,
    isCommitting,
    commitError,
    hasResolvedBranchStatus,
    currentBranch,
    isSwitchingBranch,
    isCreatingBranch,
    setNewBranchName,
    handleProjectBranchesUpdated,
    resetProjectBranches,
    refreshBranches,
    selectBranch,
    openCreateBranch,
    closeCreateBranch,
    submitCreateBranch,
    openCommitFlow,
    closeBlockedCheckout,
    commitAndSwitchBranch,
  } = useProjectBranchWorkflow({
    projectPath: branchWorkflowProjectPath,
    post,
    isBranchMenuOpen: activeMenu === 'branch',
    closeMenu,
    surface: 'chat',
  })
  projectBranchesUpdatedRef.current = handleProjectBranchesUpdated

  const projectAttachmentWorkspace = React.useMemo(
    () => workspaceMetadataWithFallback(projectAttachment, workspaceMetadataWithFallback(
      attachedRecentProject, matchesCreationProject ? chatCreationSeed?.project : null,
    )),
    [attachedRecentProject, projectAttachment, matchesCreationProject],
  )
  const composerProjectLabel = projectAttachment.projectLabel
    ?? context?.identity.projectLabel
    ?? (composerProjectPath ? getProjectLabel(composerProjectPath) : null)
  const projectPath = composerProjectPath
  const projectLabel = composerProjectLabel ?? (projectPath ? undefined : 'Home')

  const projectTriggerLabel = composerProjectLabel ?? PROJECT_TRIGGER_LABEL_FALLBACK
  // Git and attachment snapshots arrive independently. A ready Git snapshot
  // cannot retire the creation seed until it belongs to this destination.
  const hasResolvedSurfaceBranch = surfaceGit?.status === 'ready' && (
    composerProjectPath ? surfaceGit.projectPath === composerProjectPath
      : Boolean(matchesCreationProject && surfaceGit.projectPath
        && chatCreationScopeKey(surfaceGit.projectPath) === chatCreationSeed?.project?.scopeKey)
  )
  const composerBranchName = hasResolvedBranchStatus
    ? currentBranch
    : hasResolvedSurfaceBranch
      ? surfaceGit.currentBranch
      : null
  const branchTriggerLabel = pendingBranchName
    ? `Switching to ${pendingBranchName}…`
    : isWorktreeCreating
      ? 'Loading'
      : isWorktreeFailed
        ? 'Branch unavailable'
        : branchError
          ? 'Branch unavailable'
          : composerBranchName ?? (!hasResolvedBranchStatus && !hasResolvedSurfaceBranch && matchesCreationProject
            ? creationBranchLabel(chatCreationSeed) : null) ?? BRANCH_TRIGGER_LABEL_FALLBACK
  React.useEffect(() => {
    if (!chatCreationSeed || newtabTabSnapshot.browserTabId === null
      || projectAttachment.projectPath === NEWTAB_ATTACHED_PROJECT_PLACEHOLDER_PATH) return
    recordChatCreationSeedCheck('scope', chatCreationSeed.project
      ? Boolean(composerProjectPath && chatCreationScopeKey(composerProjectPath) === chatCreationSeed.project.scopeKey)
      : !hasAttachedProject)
    if (hasResolvedBranchStatus || hasResolvedSurfaceBranch) {
      recordChatCreationSeedCheck('branch', chatCreationSeed.branch === null ? null
        : chatCreationSeed.branch === composerBranchName)
    }
  }, [newtabTabSnapshot.browserTabId, projectAttachment.projectPath, composerProjectPath,
    hasAttachedProject, hasResolvedBranchStatus, hasResolvedSurfaceBranch, composerBranchName])
  const isBranchControlLoading = isWorktreeCreating
  const isBranchControlDisabled = isWorktreeUnavailable || isSwitchingBranch
  const showBranchControl = hasAttachedProject

  React.useEffect(() => {
    debugProjectGitBranchSync('chat-page:branch-label-state', {
      chatId: conversationId,
      projectPath,
      surfaceGitStatus: surfaceGit?.status ?? null,
      surfaceBranch: surfaceGit?.currentBranch ?? null,
      hasResolvedBranchStatus,
      workflowBranch: currentBranch,
      pendingBranchName,
      isSwitchingBranch,
      composerBranchName,
      branchTriggerLabel,
    })
  }, [
    branchTriggerLabel,
    composerBranchName,
    conversationId,
    currentBranch,
    hasResolvedBranchStatus,
    isSwitchingBranch,
    pendingBranchName,
    projectPath,
    surfaceGit?.currentBranch,
    surfaceGit?.status,
  ])

  const handleAttachProject = React.useCallback(() => {
    sendChatSurfaceAttachProject(post)
    closeMenu()
  }, [closeMenu, post])

  const handleRemoveProject = React.useCallback(() => {
    setProjectAttachment({
      projectPath: null,
      projectLabel: null,
      workspaceKind: null,
      workspaceId: null,
      sourceProjectPath: null,
    })
    resetProjectBranches({ closeCreateBranch: true })
    sendChatSurfaceRemoveProject(post)
    closeMenu()
  }, [closeMenu, post, resetProjectBranches, setProjectAttachment])

  const handleSelectRecentProject = React.useCallback(
    (project: NewtabRecentProject) => {
      const workspaceOptions = toRecentProjectWorkspaceOptions(project)
      setProjectAttachment({
        projectPath: project.path,
        projectLabel: project.name,
        workspaceKind: workspaceOptions.kind ?? null,
        workspaceId: workspaceOptions.workspaceId ?? null,
        sourceProjectPath: workspaceOptions.sourceProjectPath ?? null,
      })
      sendChatSurfaceSelectRecentProject(post, {
        path: project.path,
        label: project.name,
        ...workspaceOptions,
      })
      closeMenu()
    },
    [closeMenu, post, setProjectAttachment],
  )

  const handleRequestArchiveRecentProject = React.useCallback(
    (project: NewtabRecentProject) => {
      closeMenu()
      setWorktreePendingArchive(project)
    },
    [closeMenu],
  )

  const handleConfirmArchiveRecentProject = React.useCallback(() => {
    if (!worktreePendingArchive) return
    sendChatSurfaceArchiveRecentProject(post, worktreePendingArchive.path)
    setWorktreePendingArchive(null)
  }, [post, worktreePendingArchive])

  const handleRestoreArchivedProject = React.useCallback(
    (project: NewtabArchivedProject) => {
      sendChatSurfaceRestoreArchivedProject(post, project.path)
    },
    [post],
  )

  const handleRequestDeleteArchivedProject = React.useCallback(
    (project: NewtabArchivedProject) => {
      closeMenu()
      setWorktreePendingDelete(project)
    },
    [closeMenu],
  )

  const handleConfirmDeleteArchivedProject = React.useCallback(() => {
    if (!worktreePendingDelete) return
    sendChatSurfaceDeleteArchivedProject(post, worktreePendingDelete.path)
    setWorktreePendingDelete(null)
  }, [post, worktreePendingDelete])

  const toggleBranchMenu = React.useCallback(() => {
    if (isSwitchingBranch) return
    refreshBranches()
    toggleMenu('branch')
  }, [isSwitchingBranch, refreshBranches, toggleMenu])

  const projectContextFeature = React.useMemo(
    () => ({
      picker: {
        icon: <Plus className="size-4" />,
        onClick: () => fileInputRef.current?.click(),
        ariaLabel: 'Add context',
        title: 'Add context',
        disabled: capabilities.images === false,
      },
    }),
    [capabilities.images, fileInputRef],
  )

  const startComposerProjectControls = shouldRenderStartComposerControls ? (
    <>
      <div className="newtab-controls chat-input-project-strip">
        <div className="newtab-menu-anchor">
          <button
            ref={projectTriggerRef}
            type="button"
            className="newtab-bottom-control newtab-project-control"
            disabled={isWorktreeCreating}
            onPointerDown={logProjectTriggerEvent}
            onMouseDown={logProjectTriggerEvent}
            onClick={(event) => {
              logProjectTriggerEvent(event)
              toggleMenu('project')
            }}
            aria-expanded={activeMenu === 'project'}
            aria-haspopup="menu"
            title={projectTriggerLabel}
          >
            <WorkspaceIcon
              fallback={hasAttachedProject ? 'folder' : 'folder-plus'}
              size={14}
              strokeWidth={1.8}
              workspace={projectAttachmentWorkspace}
            />
            <span className="newtab-control-label">{projectTriggerLabel}</span>
            <ChevronDown size={14} strokeWidth={1.8} />
          </button>
          <ProjectDropdown
            key={activeMenu === 'greeting-project' ? 'greeting-project' : 'project'}
            placement={activeMenu === 'greeting-project' ? 'below' : 'above'}
            isOpen={activeMenu === 'project' || activeMenu === 'greeting-project'}
            triggerRef={activeMenu === 'greeting-project' ? greetingProjectTriggerRef : projectTriggerRef}
            recentProjects={recentProjects}
            archivedProjects={archivedProjects}
            attachedProjectPath={composerProjectPath}
            attachedProjectLabel={composerProjectLabel}
            menuId={activeMenu === 'greeting-project' ? 'greeting-project' : 'project'}
            portalOwnerId={portalOwnerId}
            onRequestArchiveRecentProject={handleRequestArchiveRecentProject}
            onRestoreArchivedProject={handleRestoreArchivedProject}
            onRequestDeleteArchivedProject={handleRequestDeleteArchivedProject}
            onSelectRecentProject={handleSelectRecentProject}
            onPickProject={handleAttachProject}
            onClearAttachedProject={handleRemoveProject}
            onDismiss={closeMenu}
          />
        </div>

        {showBranchControl ? (
          <div className="newtab-menu-anchor">
            <Tooltip
              fullWidth
              title={branchTriggerLabel}
              anchorRef={branchTriggerRef}
              placement="above"
              wrapLongTitle
            >
              <button
                ref={branchTriggerRef}
                type="button"
                className="newtab-bottom-control newtab-branch-control"
                onClick={toggleBranchMenu}
                aria-expanded={activeMenu === 'branch'}
                aria-haspopup="menu"
                aria-busy={(isBranchControlLoading || isSwitchingBranch) || undefined}
                data-worktree-status={isWorktreeUnavailable ? worktreeStatus : undefined}
                disabled={isBranchControlDisabled}
              >
                <GitBranch size={15} strokeWidth={1.8} />
                <span>{branchTriggerLabel}</span>
                {isBranchControlLoading || isSwitchingBranch ? (
                  <LoaderCircle
                    className="newtab-branch-control-spinner"
                    size={14}
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                ) : isWorktreeFailed ? null : (
                  <ChevronDown size={14} strokeWidth={1.8} />
                )}
              </button>
            </Tooltip>
            <ProjectGitBranchMenuPortal
              isOpen={activeMenu === 'branch'}
              triggerRef={branchTriggerRef}
              branches={branchOptions}
              classPrefix="newtab-branch"
              currentBranch={composerBranchName ?? ''}
              pendingBranchName={pendingBranchName}
              menuId="branch"
              placement="above"
              portalOwnerId={portalOwnerId}
              onSelect={selectBranch}
              onCreateBranch={openCreateBranch}
              onClose={closeMenu}
              onRetry={refreshBranches}
            />
          </div>
        ) : null}
      </div>

      {branchError && !createBranchOpen && !blockedCheckout ? (
        <div className="newtab-branch-error" role="status">
          {branchError}
        </div>
      ) : null}

      {createBranchOpen ? (
        <ProjectGitCreateBranchModal
          branchNames={branchNames}
          classPrefix="newtab-branch"
          value={newBranchName}
          error={branchError}
          isCreating={isCreatingBranch}
          onChange={setNewBranchName}
          onClose={closeCreateBranch}
          onSubmit={submitCreateBranch}
        />
      ) : null}

      {blockedCheckout && !isCommitModalOpen ? (
        <ProjectGitBlockedCheckoutModal
          branchName={blockedCheckout.branchName}
          classPrefix="newtab-branch"
          error={blockedCheckout.error}
          onClose={closeBlockedCheckout}
          onCommitAndSwitch={openCommitFlow}
        />
      ) : null}

      {blockedCheckout && isCommitModalOpen ? (
        <ProjectGitCommitCheckoutModal
          branchName={blockedCheckout.branchName}
          classPrefix="newtab-branch"
          error={blockedCheckout.error}
          isCommitting={isCommitting}
          commitError={commitError}
          onClose={closeBlockedCheckout}
          onCommit={commitAndSwitchBranch}
        />
      ) : null}

      {worktreePendingArchive ? (
        <ArchiveWorktreeConfirmationModal
          worktreeName={worktreePendingArchive.name}
          onCancel={() => setWorktreePendingArchive(null)}
          onConfirm={handleConfirmArchiveRecentProject}
        />
      ) : null}

      {worktreePendingDelete ? (
        <DeleteArchivedWorktreeConfirmationModal
          worktreeName={worktreePendingDelete.name}
          onCancel={() => setWorktreePendingDelete(null)}
          onConfirm={handleConfirmDeleteArchivedProject}
        />
      ) : null}
    </>
  ) : null

  const worktreeFailureMessage = isWorktreeFailed ? (
    <WorktreeCreationFailure
      key={`${projectAttachment.workspaceId}:${worktreeError}`}
      name={projectTriggerLabel}
      error={worktreeError}
      workspaceId={projectAttachment.workspaceId ?? ''}
      onAction={(payload) => post('chat:worktree-failure-action', payload)}
    />
  ) : null

  return {
    branchDropdownProjectGit, projectAttachment, hasAttachedProject, composerProjectPath,
    isWorktreeCreating, isWorktreeFailed, isWorktreeUnavailable, projectPath, projectLabel,
    projectTriggerLabel, composerBranchName, projectContextFeature, startComposerProjectControls,
    worktreeFailureMessage,
  }
}
