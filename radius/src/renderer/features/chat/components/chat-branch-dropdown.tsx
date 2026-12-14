import * as React from 'react'
import { ChevronDown, GitBranch, Info, LoaderCircle, X } from 'lucide-react'
import { toast } from 'sonner'

import type {
  ProjectGitCheckoutBranchRequest,
  ProjectGitCommitAndCheckoutBranchRequest,
  ProjectGitStatusRequest,
  ProjectGitStatusResponse,
} from '@shared/project-git/contracts'
import Tooltip from '@renderer/components/native-tooltip'
import { ProjectGitBlockedCheckoutModal } from '@renderer/features/project-git/components/project-git-blocked-checkout-modal'
import { ProjectGitBranchMenu } from '@renderer/features/project-git/components/project-git-branch-menu'
import { ProjectGitCommitCheckoutModal } from '@renderer/features/project-git/components/project-git-commit-checkout-modal'
import { ProjectGitCreateBranchModal } from '@renderer/features/project-git/components/project-git-create-branch-modal'
import { debugProjectGitBranchSync } from '@renderer/features/project-git/debug/project-git-branch-sync-debug'
import { createProjectGitBlockedCheckout } from '@renderer/features/project-git/lib/blocked-checkout'
import {
  publishProjectGitLiveStatus,
  refreshProjectGitLiveStatus,
  subscribeProjectGitLiveStatus,
} from '@renderer/features/project-git/state/project-git-live-status'
import type { ProjectGitBlockedCheckout, ProjectGitFailure } from '@renderer/features/project-git/types'
import { useBrowserShortcut } from '@renderer/lib/shortcuts/use-browser-shortcut'

interface ChatBranchDropdownProps {
  copyToastContextKey?: string | number | null
  fallbackBranchName?: string | null
  lifecycleStatus?: 'loading' | 'failed'
  projectGit?: ChatBranchProjectGitClient
  projectPath?: string | null
}

export interface ChatBranchProjectGitClient {
  status: (request: ProjectGitStatusRequest) => Promise<ProjectGitStatusResponse>
  checkoutBranch: (request: ProjectGitCheckoutBranchRequest) => Promise<ProjectGitStatusResponse>
  createAndCheckoutBranch: (request: ProjectGitCheckoutBranchRequest) => Promise<ProjectGitStatusResponse>
  commitAndCheckoutBranch: (
    request: ProjectGitCommitAndCheckoutBranchRequest,
  ) => Promise<ProjectGitStatusResponse>
}

const BRANCH_COPY_TOAST_ID = 'browser-shell-chat-copy-branch'
const BRANCH_COPY_TOAST_TIMEOUT_MS = 4200
const BRANCH_TRIGGER_LABEL_FALLBACK = 'Choose a branch'
let branchCopyToastOwnerKey: string | number | null = null
let branchCopyToastVisible = false
let branchCopyToastEmphasis = 0

function markBranchCopyToastHidden(): void {
  branchCopyToastOwnerKey = null
  branchCopyToastVisible = false
}

function dismissBranchCopiedToast(ownerKey: string | number): void {
  if (branchCopyToastOwnerKey !== ownerKey) return
  markBranchCopyToastHidden()
  toast.dismiss(BRANCH_COPY_TOAST_ID)
}

interface BranchCopyToastProps {
  branchName: string
  emphasis: number
  toastId: string | number
}

function BranchCopyToast({
  branchName,
  emphasis,
  toastId,
}: BranchCopyToastProps) {
  const copyToastClassName = [
    'browser-shell-chat-branch-copy-toast',
    emphasis > 0
      ? emphasis % 2 === 0
        ? 'browser-shell-chat-branch-copy-toast--bump-even'
        : 'browser-shell-chat-branch-copy-toast--bump-odd'
      : '',
  ].filter(Boolean).join(' ')

  return (
    <output className={copyToastClassName} data-toast="">
      <Info size={16} strokeWidth={2.1} />
      <div className="browser-shell-chat-branch-copy-toast-content">
        <div className="browser-shell-chat-branch-copy-toast-branch">
          {branchName}
        </div>
        <div className="browser-shell-chat-branch-copy-toast-message">
          Branch name copied to clipboard. Paste it into your favorite git client.
        </div>
      </div>
      <button
        type="button"
        className="browser-shell-chat-branch-copy-toast-close"
        aria-label="Dismiss branch copy notification"
        onClick={() => {
          markBranchCopyToastHidden()
          toast.dismiss(toastId)
        }}
      >
        <X size={16} strokeWidth={2} />
      </button>
    </output>
  )
}

function showBranchCopiedToast(branchName: string, ownerKey: string | number): void {
  const emphasis = branchCopyToastVisible ? branchCopyToastEmphasis + 1 : 0
  branchCopyToastOwnerKey = ownerKey
  branchCopyToastVisible = true
  branchCopyToastEmphasis = emphasis

  toast.custom(
    (toastId) => (
      <BranchCopyToast
        branchName={branchName}
        emphasis={emphasis}
        toastId={toastId}
      />
    ),
    {
      id: BRANCH_COPY_TOAST_ID,
      duration: BRANCH_COPY_TOAST_TIMEOUT_MS,
      position: 'bottom-right',
      unstyled: true,
      className: 'browser-shell-chat-branch-copy-toast-wrapper',
      onAutoClose: markBranchCopyToastHidden,
      onDismiss: markBranchCopyToastHidden,
    },
  )
}

export function ChatBranchDropdown({
  copyToastContextKey,
  fallbackBranchName,
  lifecycleStatus,
  projectGit,
  projectPath,
}: ChatBranchDropdownProps) {
  const [status, setStatus] = React.useState<ProjectGitStatusResponse | null>(null)
  const [isOpen, setIsOpen] = React.useState(false)
  const [pendingBranchName, setPendingBranchName] = React.useState<string | null>(null)
  const [isCreateOpen, setIsCreateOpen] = React.useState(false)
  const [newBranchName, setNewBranchName] = React.useState('')
  const [branchError, setBranchError] = React.useState<string | null>(null)
  const [pendingCreateBranchName, setPendingCreateBranchName] = React.useState<string | null>(null)
  const [blockedCheckout, setBlockedCheckout] = React.useState<ProjectGitBlockedCheckout | null>(null)
  const [isCommitModalOpen, setIsCommitModalOpen] = React.useState(false)
  const [isCommitting, setIsCommitting] = React.useState(false)
  const [commitError, setCommitError] = React.useState<string | null>(null)
  const rootRef = React.useRef<HTMLDivElement | null>(null)
  const branchTriggerRef = React.useRef<HTMLButtonElement | null>(null)
  const requestSeqRef = React.useRef(0)
  const latestStatusRequestIdRef = React.useRef(0)
  const activeOperationRequestIdRef = React.useRef(0)
  const activeOperationProjectPathRef = React.useRef<string | null>(null)
  const pendingBranchProjectPathRef = React.useRef<string | null>(null)
  const copyToastOwnerKey = copyToastContextKey ?? projectPath ?? 'chat-branch-dropdown'
  const copyToastOwnerKeyRef = React.useRef<string | number | null>(copyToastOwnerKey)
  const projectGitClient = projectGit ?? window.browserShell.projectGit
  const usesHostProjectGit = projectGit === undefined

  React.useEffect(() => {
    copyToastOwnerKeyRef.current = copyToastOwnerKey
    return () => {
      copyToastOwnerKeyRef.current = null
      dismissBranchCopiedToast(copyToastOwnerKey)
    }
  }, [copyToastOwnerKey])

  const nextRequestId = React.useCallback(() => {
    requestSeqRef.current += 1
    return requestSeqRef.current
  }, [])

  const closeCreateBranch = React.useCallback(() => {
    setIsCreateOpen(false)
    setNewBranchName('')
    setPendingCreateBranchName(null)
    setPendingBranchName(null)
    pendingBranchProjectPathRef.current = null
    setBranchError(null)
  }, [])

  const refreshStatus = React.useCallback(async () => {
    if (!projectPath) {
      setStatus(null)
      return
    }

    const requestId = nextRequestId()
    latestStatusRequestIdRef.current = requestId
    const nextStatus = usesHostProjectGit
      ? await refreshProjectGitLiveStatus(projectPath)
      : await projectGitClient.status({ projectPath })
    const hasActiveOperationForProject = (
      activeOperationRequestIdRef.current !== 0
      && activeOperationProjectPathRef.current === projectPath
    )
    if (latestStatusRequestIdRef.current !== requestId || hasActiveOperationForProject) return
    setStatus(nextStatus)
    setBranchError(nextStatus.success ? null : nextStatus.error)
  }, [nextRequestId, projectGitClient, projectPath, usesHostProjectGit])

  React.useEffect(() => {
    let disposed = false

    setPendingBranchName(null)
    pendingBranchProjectPathRef.current = null
    setPendingCreateBranchName(null)
    setBlockedCheckout(null)
    setIsCommitModalOpen(false)
    setIsCommitting(false)
    setCommitError(null)
    activeOperationRequestIdRef.current = 0
    activeOperationProjectPathRef.current = null
    setBranchError(null)

    if (!projectPath) {
      setStatus(null)
      setIsOpen(false)
      return undefined
    }

    if (usesHostProjectGit) {
      return subscribeProjectGitLiveStatus(projectPath, ({ response }) => {
        const hasActiveOperationForProject = (
          activeOperationRequestIdRef.current !== 0
          && activeOperationProjectPathRef.current === projectPath
        )
        if (disposed || hasActiveOperationForProject) return
        setStatus(response)
        setBranchError(response.success ? null : response.error)
      })
    }

    const requestId = nextRequestId()
    latestStatusRequestIdRef.current = requestId
    void projectGitClient.status({ projectPath }).then((nextStatus) => {
      const hasActiveOperationForProject = (
        activeOperationRequestIdRef.current !== 0
        && activeOperationProjectPathRef.current === projectPath
      )
      if (disposed || latestStatusRequestIdRef.current !== requestId || hasActiveOperationForProject) return
      setStatus(nextStatus)
      setBranchError(nextStatus.success ? null : nextStatus.error)
    })

    return () => {
      disposed = true
    }
  }, [nextRequestId, projectGitClient, projectPath, usesHostProjectGit])

  React.useEffect(() => {
    if (!isOpen) return

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Node && rootRef.current?.contains(target)) return
      setIsOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return
      if (event.key === 'Escape') setIsOpen(false)
    }

    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)

    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [isOpen])

  const projectBranchStatus = status?.success && status.projectPath === projectPath
    ? status
    : null
  const hasResolvedBranchStatus = projectBranchStatus !== null
  const currentBranch = projectBranchStatus?.currentBranch ?? null
  const fallbackBranch = fallbackBranchName?.trim() || null
  const activePendingBranchName = pendingBranchProjectPathRef.current === projectPath
    ? pendingBranchName
    : null
  const isSwitchingBranch = activePendingBranchName !== null
  // Internal chat pages receive their live branch through the host snapshot;
  // use it until this component receives a newer successful status. Operation
  // responses must then win so a stale host snapshot cannot pin the old label.
  const displayBranch = projectGit !== undefined && fallbackBranchName !== undefined
    ? hasResolvedBranchStatus
      ? currentBranch
      : fallbackBranch
    : currentBranch ?? fallbackBranch
  const triggerLabel = lifecycleStatus === 'loading'
    ? 'Loading'
    : lifecycleStatus === 'failed'
      ? 'Branch unavailable'
      : activePendingBranchName
        ? `Switching to ${activePendingBranchName}…`
        : displayBranch ?? BRANCH_TRIGGER_LABEL_FALLBACK
  const branches = projectBranchStatus?.branches ?? []
  const branchNames = branches.map((branch) => branch.name)

  React.useEffect(() => {
    debugProjectGitBranchSync('dropdown:display-state', {
      copyToastContextKey: copyToastContextKey ?? null,
      projectPath: projectPath ?? null,
      usesHostProjectGit,
      statusSuccess: status?.success ?? null,
      hasResolvedBranchStatus,
      statusBranch: currentBranch,
      fallbackBranch,
      displayBranch,
      pendingBranchName: activePendingBranchName,
    })
  }, [
    copyToastContextKey,
    currentBranch,
    displayBranch,
    fallbackBranch,
    hasResolvedBranchStatus,
    activePendingBranchName,
    projectPath,
    status?.success,
    usesHostProjectGit,
  ])

  const resolveBranchForCopy = React.useCallback(async (): Promise<string | null> => {
    const cachedBranch = displayBranch?.trim()
    if (cachedBranch) return cachedBranch
    if (!projectPath) return null

    const requestId = nextRequestId()
    latestStatusRequestIdRef.current = requestId
    const hasActiveOperationForProject = (
      activeOperationRequestIdRef.current !== 0
      && activeOperationProjectPathRef.current === projectPath
    )
    if (hasActiveOperationForProject) return null
    const nextStatus = await projectGitClient.status({ projectPath })
    const shouldIgnoreStatus = (
      latestStatusRequestIdRef.current !== requestId
      || (
        activeOperationRequestIdRef.current !== 0
        && activeOperationProjectPathRef.current === projectPath
      )
    )
    if (shouldIgnoreStatus) return null
    if (!nextStatus.success) {
      setStatus(nextStatus)
      setBranchError(nextStatus.error)
      return null
    }
    setStatus(nextStatus)
    setBranchError(null)
    return nextStatus.currentBranch?.trim() || null
  }, [displayBranch, nextRequestId, projectGitClient, projectPath])

  const handleCopyCurrentBranch = React.useCallback(() => {
    void (async () => {
      try {
        if (copyToastOwnerKeyRef.current !== copyToastOwnerKey) return
        const branchName = await resolveBranchForCopy()
        const shouldCopyBranch = Boolean(branchName) && copyToastOwnerKeyRef.current === copyToastOwnerKey
        if (!shouldCopyBranch || !branchName) return
        const didCopy = await window.browserShell.writeClipboardText(branchName)
        const shouldShowToast = didCopy && copyToastOwnerKeyRef.current === copyToastOwnerKey
        if (!shouldShowToast && copyToastOwnerKeyRef.current === copyToastOwnerKey) {
          setBranchError('Unable to copy branch name.')
          return
        }
        if (!shouldShowToast) return
        showBranchCopiedToast(branchName, copyToastOwnerKey)
      } catch (error) {
        if (copyToastOwnerKeyRef.current !== copyToastOwnerKey) return
        setBranchError(error instanceof Error ? error.message : 'Unable to copy branch name.')
      }
    })()
  }, [copyToastOwnerKey, resolveBranchForCopy])

  useBrowserShortcut('chat.copy-branch', handleCopyCurrentBranch)

  const handleToggle = React.useCallback(() => {
    if (isSwitchingBranch || lifecycleStatus) return
    setIsOpen((wasOpen) => !wasOpen)
    void refreshStatus()
  }, [isSwitchingBranch, lifecycleStatus, refreshStatus])

  const handleBranchFailure = React.useCallback((branchName: string, response: ProjectGitFailure) => {
    const blocked = createProjectGitBlockedCheckout(branchName, response)
    if (blocked) {
      setBlockedCheckout(blocked)
      setIsCommitModalOpen(false)
      setCommitError(null)
      setBranchError(null)
      return
    }
    setBranchError(response.error)
  }, [])

  const handleSelectBranch = React.useCallback(async (branchName: string) => {
    if (
      !projectPath
      || branchName === currentBranch
      || (
        activeOperationRequestIdRef.current !== 0
        && activeOperationProjectPathRef.current === projectPath
      )
    ) {
      debugProjectGitBranchSync('dropdown:select-noop', {
        projectPath: projectPath ?? null,
        branchName,
        currentBranch,
        activeOperationRequestId: activeOperationRequestIdRef.current,
      })
      setIsOpen(false)
      return
    }

    debugProjectGitBranchSync('dropdown:select-requested', {
      projectPath,
      branchName,
      currentBranch,
      displayBranch,
      usesHostProjectGit,
    })

    setPendingBranchName(branchName)
    pendingBranchProjectPathRef.current = projectPath
    setBranchError(null)
    setIsOpen(false)

    const requestId = nextRequestId()
    activeOperationRequestIdRef.current = requestId
    activeOperationProjectPathRef.current = projectPath
    let nextStatus: ProjectGitStatusResponse
    try {
      nextStatus = await projectGitClient.checkoutBranch({ projectPath, branchName })
    } catch (error) {
      if (activeOperationRequestIdRef.current !== requestId) return
      activeOperationRequestIdRef.current = 0
      activeOperationProjectPathRef.current = null
      setPendingBranchName(null)
      pendingBranchProjectPathRef.current = null
      setBranchError(error instanceof Error ? error.message : 'Unable to switch branches.')
      return
    }
    if (activeOperationRequestIdRef.current !== requestId) return
    activeOperationRequestIdRef.current = 0
    activeOperationProjectPathRef.current = null
    setPendingBranchName(null)
    pendingBranchProjectPathRef.current = null
    debugProjectGitBranchSync('dropdown:select-response', {
      projectPath,
      branchName,
      operationRequestId: requestId,
      bridgeRequestId: nextStatus.requestId ?? null,
      requestKind: nextStatus.requestKind ?? null,
      success: nextStatus.success,
      responseBranch: nextStatus.currentBranch,
      error: nextStatus.success ? null : nextStatus.error,
    })
    if (usesHostProjectGit && nextStatus.success) publishProjectGitLiveStatus(nextStatus)
    if (nextStatus.success) {
      setStatus(nextStatus)
      return
    }
    handleBranchFailure(branchName, nextStatus)
  }, [currentBranch, displayBranch, handleBranchFailure, nextRequestId, projectGitClient, projectPath, usesHostProjectGit])

  const openCreateBranch = React.useCallback(() => {
    setNewBranchName('')
    setBranchError(null)
    setIsOpen(false)
    setIsCreateOpen(true)
  }, [])

  const submitCreateBranch = React.useCallback(async () => {
    const branchName = newBranchName.trim()
    if (!projectPath || !branchName || pendingCreateBranchName) return

    setPendingCreateBranchName(branchName)
    setPendingBranchName(branchName)
    pendingBranchProjectPathRef.current = projectPath
    setBranchError(null)

    const requestId = nextRequestId()
    activeOperationRequestIdRef.current = requestId
    activeOperationProjectPathRef.current = projectPath
    let nextStatus: ProjectGitStatusResponse
    try {
      nextStatus = await projectGitClient.createAndCheckoutBranch({ projectPath, branchName })
    } catch (error) {
      if (activeOperationRequestIdRef.current !== requestId) return
      activeOperationRequestIdRef.current = 0
      activeOperationProjectPathRef.current = null
      setPendingCreateBranchName(null)
      setPendingBranchName(null)
      pendingBranchProjectPathRef.current = null
      setBranchError(error instanceof Error ? error.message : 'Unable to create branch.')
      return
    }
    if (activeOperationRequestIdRef.current !== requestId) return
    activeOperationRequestIdRef.current = 0
    activeOperationProjectPathRef.current = null
    setPendingCreateBranchName(null)
    setPendingBranchName(null)
    pendingBranchProjectPathRef.current = null
    if (usesHostProjectGit && nextStatus.success) publishProjectGitLiveStatus(nextStatus)

    if (nextStatus.success) {
      setStatus(nextStatus)
      setIsCreateOpen(false)
      setNewBranchName('')
      setBranchError(null)
      return
    }

    handleBranchFailure(branchName, nextStatus)
  }, [handleBranchFailure, newBranchName, nextRequestId, pendingCreateBranchName, projectGitClient, projectPath, usesHostProjectGit])

  const openCommitFlow = React.useCallback(() => {
    setBranchError(null)
    setCommitError(null)
    setIsCommitModalOpen(true)
  }, [])

  const closeBlockedCheckout = React.useCallback(() => {
    setBlockedCheckout(null)
    setIsCommitModalOpen(false)
    setIsCommitting(false)
    setCommitError(null)
  }, [])

  const commitAndSwitch = React.useCallback(async (
    message: string,
    options: { includeUnstaged: boolean },
  ) => {
    if (!projectPath || !blockedCheckout) return
    setIsCommitting(true)
    setCommitError(null)
    setBranchError(null)

    const requestId = nextRequestId()
    activeOperationRequestIdRef.current = requestId
    activeOperationProjectPathRef.current = projectPath
    const nextStatus = await projectGitClient.commitAndCheckoutBranch({
      projectPath,
      branchName: blockedCheckout.branchName,
      message,
      includeUnstaged: options.includeUnstaged,
    })

    if (activeOperationRequestIdRef.current !== requestId) return
    activeOperationRequestIdRef.current = 0
    activeOperationProjectPathRef.current = null
    setIsCommitting(false)
    if (usesHostProjectGit && nextStatus.success) publishProjectGitLiveStatus(nextStatus)
    if (nextStatus.success) {
      setStatus(nextStatus)
      setBlockedCheckout(null)
      setIsCommitModalOpen(false)
      setCommitError(null)
      return
    }
    const blocked = createProjectGitBlockedCheckout(blockedCheckout.branchName, nextStatus)
    if (blocked) {
      setBlockedCheckout(blocked)
      setIsCommitModalOpen(false)
      return
    }
    setCommitError(nextStatus.error)
  }, [blockedCheckout, nextRequestId, projectGitClient, projectPath, usesHostProjectGit])

  if (!projectPath && !lifecycleStatus) {
    return null
  }

  const isLoading = lifecycleStatus === 'loading' || isSwitchingBranch

  return (
    <div className="browser-shell-chat-branch" ref={rootRef}>
      <Tooltip
        fullWidth
        title={triggerLabel}
        anchorRef={branchTriggerRef}
        placement="above"
        wrapLongTitle
      >
        <button
          ref={branchTriggerRef}
          type="button"
          className="browser-shell-chat-branch-trigger"
          onClick={handleToggle}
          aria-expanded={isOpen}
          aria-haspopup="menu"
          aria-busy={isLoading || undefined}
          data-worktree-status={lifecycleStatus}
          disabled={Boolean(lifecycleStatus) || isSwitchingBranch}
        >
          <GitBranch size={14} strokeWidth={1.8} />
          <span>{triggerLabel}</span>
          {isLoading ? (
            <LoaderCircle
              className="browser-shell-chat-branch-trigger-spinner"
              size={13}
              strokeWidth={1.8}
              aria-hidden="true"
            />
          ) : lifecycleStatus === 'failed' ? null : (
            <ChevronDown size={13} strokeWidth={1.8} />
          )}
        </button>
      </Tooltip>

      {isOpen ? (
        <ProjectGitBranchMenu
          branches={branches}
          classPrefix="browser-shell-chat-branch"
          currentBranch={displayBranch ?? ''}
          pendingBranchName={pendingBranchName}
          onSelect={handleSelectBranch}
          onCreateBranch={openCreateBranch}
          onClose={() => setIsOpen(false)}
          onRetry={refreshStatus}
        />
      ) : null}

      {branchError && !isCreateOpen ? (
        <div className="browser-shell-chat-branch-error" role="status">
          {branchError}
        </div>
      ) : null}

      {isCreateOpen ? (
        <ProjectGitCreateBranchModal
          branchNames={branchNames}
          classPrefix="browser-shell-chat-branch"
          value={newBranchName}
          error={branchError}
          isCreating={pendingCreateBranchName !== null}
          onChange={setNewBranchName}
          onClose={closeCreateBranch}
          onSubmit={submitCreateBranch}
        />
      ) : null}

      {blockedCheckout && !isCommitModalOpen ? (
        <ProjectGitBlockedCheckoutModal
          branchName={blockedCheckout.branchName}
          classPrefix="browser-shell-chat-branch"
          error={blockedCheckout.error}
          onClose={closeBlockedCheckout}
          onCommitAndSwitch={openCommitFlow}
        />
      ) : null}

      {blockedCheckout && isCommitModalOpen ? (
        <ProjectGitCommitCheckoutModal
          branchName={blockedCheckout.branchName}
          classPrefix="browser-shell-chat-branch"
          error={blockedCheckout.error}
          isCommitting={isCommitting}
          commitError={commitError}
          onClose={closeBlockedCheckout}
          onCommit={commitAndSwitch}
        />
      ) : null}
    </div>
  )
}
