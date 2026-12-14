import React from 'react'
import { WorktreeCreationFailure } from './components/worktree-creation-failure'
import './components/worktree-creation-failure.css'
import {
  ArrowUp,
  ChevronDown,
  Cpu,
  FileText,
  GitBranch,
  Hand,
  LoaderCircle,
  PenLine,
  Plus,
  ShieldCheck,
  ShieldOff,
  ShieldQuestion,
  X,
  Zap,
} from 'lucide-react'
import { ImagePreviewCard, PageReferenceCard } from '@inspector/chat-ui/components'
import { PlanModeToggle, TipTapEditor } from '@inspector/chat-ui/composer'
import type { ChatAttachment } from '@inspector/contracts'
import type { BrowserShellRuntimeProvider } from '@shared/chat/contracts'
import { resolveChatLinkNavigationTarget } from '@shared/chat/link-navigation'

import {
  CHAT_PAGE,
  NEWTAB_ATTACHED_PROJECT_PLACEHOLDER_PATH,
  type NewtabGlobalSnapshot,
  type NewtabTabSnapshot,
} from '@shared/internal-pages/contracts/chat'
import { buildRadiusCoreTerminalPopoutPageUrl } from '@shared/internal-pages/urls'
import { createBrowserShellChatInputExtensions } from '@renderer/features/chat/input/browser-shell-chat-input-extensions'
import { exitBrowserShellComposerSuggestions } from '@renderer/features/chat/input/browser-shell-editor-suggestions'
import {
  clampPermissionModeForRuntimeProvider,
  modelPickerIdForRuntimeModel,
} from '@renderer/features/chat/runtime/browser-shell-runtime-provider-data'
import { permissionOptionsForRuntimeProvider } from '@renderer/features/chat/runtime/permission-options'
import { extractMentionContextsFromJSON } from '@renderer/features/chat/input/browser-shell-mention-context'
import { connectPageFocus, pageFocus } from '../shared/page-focus'
import {
  createImageAttachmentMetadata,
  isSupportedAttachmentFile,
} from '@renderer/features/chat/input/browser-shell-image-attachments'
import { createVideoThumbnailDataUrl } from '@renderer/features/chat/input/browser-shell-video-thumbnail'
import {
  createSkillSlashCommandSuggestion,
  isBrowserShellSkillSuggestionSendBlocked,
} from '@renderer/features/chat/input/browser-shell-skill-suggestion'
import { ProjectGitBlockedCheckoutModal } from '@renderer/features/project-git/components/project-git-blocked-checkout-modal'
import { ProjectGitCommitCheckoutModal } from '@renderer/features/project-git/components/project-git-commit-checkout-modal'
import { ProjectGitCreateBranchModal } from '@renderer/features/project-git/components/project-git-create-branch-modal'
import {
  NEWTAB_AUTH_COMPLETED_CHANNEL,
  NEWTAB_AUTH_COMPLETED_DOM_EVENT,
  NEWTAB_GLOBAL_SNAPSHOT_CHANNEL,
  NEWTAB_TAB_SNAPSHOT_CHANNEL,
  sendNewtabAttachFiles,
  sendNewtabAttachProject,
  sendNewtabArchiveRecentProject,
  sendNewtabDeleteArchivedProject,
  sendNewtabDefaultBrowserStatusRequest,
  sendNewtabOpenUrlInSplit,
  sendNewtabRemoveProject,
  sendNewtabRestoreArchivedProject,
  sendNewtabSelectRecentProject,
  sendNewtabSetDefaultBrowser,
  sendNewtabSetDefaultChatPermissions,
  sendNewtabStartChat,
  type NewtabArchivedProject,
  type NewtabRecentProject,
} from '@shared/internal-pages/newtab-commands'
import Tooltip from '@renderer/components/native-tooltip'
import {
  ProjectTerminalDock,
  type ProjectTerminalDockHandle,
  type ProjectTerminalSplitOptions,
} from '@renderer/features/terminal/project-terminal-dock'
import { useTerminalFocusIntent } from '@renderer/features/terminal/use-terminal-focus-intent'
import { usePageInputFocus } from '../shared/use-page-input-focus'
import { NativeOmnibarPageFocusLease } from '@renderer/features/navigation/lib/native-omnibar-page-focus'
import { blurPageEditor, focusPageEditor } from '../shared/page-editor-focus'
import { WorkspaceIcon } from '@renderer/features/workspaces/components/workspace-icon'
import {
  toRecentProjectWorkspaceOptions,
  workspaceMetadataWithFallback,
} from '@renderer/features/workspaces/lib/workspace-metadata'
import { applyInternalPageAppearance } from '@renderer/lib/internal-pages/theme'
import { dragEventContainsFiles, isDragEventInsideCurrentTarget } from '@renderer/shared/lib/drag-event-files'
import { useContentViewPage } from '@renderer/lib/internal-pages/use-content-view-page'
import { resolveSurfaceWorktreeStatus } from '@renderer/features/tabs/lib/workspace-tab-descriptor'
import { NewtabMenuAnchor } from './components/newtab-menu-anchor'
import { NewtabModelMenu } from './components/newtab-model-menu'
import {
  ArchiveWorktreeConfirmationModal,
  DeleteArchivedWorktreeConfirmationModal,
} from './components/archive-worktree-confirmation-modal'
import { ProjectDropdown } from './components/project-dropdown'
import { ProjectGitBranchMenuPortal } from './components/project-git-branch-menu-portal'
import { RadiusLogoMark } from './components/RadiusLogoMark'
import { WorktreeSetupStatus } from './components/worktree-setup-status'
import { logNewtabSplitDebug, summarizeDebugElement } from './debug-log'
import {
  ANTIGRAVITY_PERMISSION_OPTIONS,
  PERMISSION_OPTIONS,
  chatModeForLabel,
  clampIntelligenceForModelId,
  clampSpeedForModelId,
  compactModelLabel,
  defaultNewtabModelOption,
  fastNewtabModelOptions,
  intelligenceLabelForId,
  intelligenceOptionsForModelId,
  isPlanModeAvailableForRuntimeModel,
  newtabModelOptionForRuntimeModelId,
  newtabModelOptions,
  newtabProviderForSelection,
  newtabRuntimeModelId,
  otherNewtabModelOptions,
  permissionLabelForSetting,
  permissionModeForLabel,
  permissionPickMatchesSetting,
  primaryNewtabModelOptions,
  providerForRuntimeModelId,
  shouldShowIntelligenceForModelId,
  speedOptionsForModelId,
  type IntelligenceOption,
  type ModeOption,
  type ModelOption,
  type PermissionOption,
  type SpeedOption,
} from './helpers/control-options'
import { withMenuClose } from './helpers/menu-callbacks'
import { useNewtabMenuState } from './use-newtab-menu-state'
import { handleNewtabAccentUpdate } from './use-newtab-accent-sync'
import { useNewtabSnapshot } from './use-newtab-snapshot'
import { useProjectBranchWorkflow } from '../shared/use-project-branch-workflow'

const DEFAULT_BROWSER_PROMPT_DEBUG_LOGS =
  import.meta.env.VITE_DEFAULT_BROWSER_PROMPT_DEBUG_LOGS === '1'

function logDefaultBrowserPromptDebug(message: string, detail?: unknown): void {
  if (!DEFAULT_BROWSER_PROMPT_DEBUG_LOGS) return
  if (detail === undefined) {
    console.info(message)
    return
  }
  console.info(message, detail)
}

const PROJECT_TRIGGER_LABEL_FALLBACK = 'Work in a project'
const NEWTAB_INPUT_PLACEHOLDER = 'Ask anything. / for skills, @ for plugins or files'
const NEWTAB_TERMINAL_HEIGHT_PX = 280

type NewtabAttachedFile = {
  id: string
  name: string
  previewUrl?: string
  previewObjectUrl?: boolean
  mediaUrl?: string
  mediaObjectUrl?: boolean
  imageAttachment?: ChatAttachment
}

type NewtabEditorHandle = {
  view?: { dom?: HTMLElement; focus?: () => void }
  commands: {
    focus: () => unknown
    blur?: () => unknown
  }
  getHTML: () => string
  getJSON: () => unknown
  getText: () => string
  state: unknown
}

type DefaultBrowserPromptState = 'visible' | 'pending' | 'dismissed'

type NewtabSnapshotHandlers = {
  applyGlobalSnapshot: (snapshot: NewtabGlobalSnapshot | null | undefined) => void
  applyTabSnapshot: (snapshot: NewtabTabSnapshot | null | undefined) => void
}

function readNewtabModelCatalog(
  provider: BrowserShellRuntimeProvider,
  _overridesIdentity: NewtabGlobalSnapshot['piRuntimeModelOverrides'],
  _agentHarnessRuntimeCatalogIdentity: NewtabGlobalSnapshot['agentHarnessRuntimeCatalogs'],
  _agentHarnessCatalogIdentity: NewtabGlobalSnapshot['agentHarnessModelCatalogs'],
) {
  return {
    defaultModelOption: defaultNewtabModelOption(provider),
    modelOptions: newtabModelOptions(provider),
    primaryModelOptions: primaryNewtabModelOptions(provider),
    otherModelOptions: otherNewtabModelOptions(provider),
    fastModelOptions: fastNewtabModelOptions(provider),
  }
}

function createAttachedFileId(): string {
  return `newtab-file-${crypto.randomUUID()}`
}

function getProjectLabel(projectPath: string): string {
  const normalized = projectPath.replace(/[\\/]+$/, '')
  return normalized.split(/[\\/]/).pop() || projectPath
}

function createAttachedFilesFromNames(fileNames: string[]): NewtabAttachedFile[] {
  return fileNames
    .filter((fileName) => fileName.length > 0)
    .map((fileName) => ({
      id: createAttachedFileId(),
      name: fileName,
    }))
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result)
        return
      }
      reject(new Error('Failed to read dropped image attachment'))
    }
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read dropped image attachment'))
    reader.readAsDataURL(file)
  })
}

async function createDroppedAttachment(file: File): Promise<ChatAttachment | null> {
  try {
    const metadata = createImageAttachmentMetadata(file, 'drop')
    if (metadata.attachmentKind === 'video') {
      const thumbnailDataUrl = await createVideoThumbnailDataUrl(file)
      return {
        ...metadata,
        ...(thumbnailDataUrl ? { thumbnailDataUrl } : {}),
      }
    }
    if (metadata.absolutePath && metadata.attachmentKind !== 'image') {
      return metadata
    }
    return {
      ...metadata,
      dataUrl: await readFileAsDataUrl(file),
    }
  } catch (error) {
    console.warn('[newtab] failed to prepare dropped attachment', file.name, error)
    return null
  }
}

async function createAttachedFilesFromDrop(fileList: FileList): Promise<NewtabAttachedFile[]> {
  const supportedFiles = Array.from(fileList).filter(isSupportedAttachmentFile)
  const attachments = await Promise.all(
    supportedFiles.map(async (file) => {
      const imageAttachment = await createDroppedAttachment(file)
      if (!imageAttachment) return null
      const isImage = imageAttachment.attachmentKind === 'image'
      const isVideo = imageAttachment.attachmentKind === 'video'
      const thumbnailDataUrl = imageAttachment.thumbnailDataUrl
      const mediaUrl = isVideo ? URL.createObjectURL(file) : undefined
      return {
        id: imageAttachment.id ?? createAttachedFileId(),
        name: file.name,
        ...(isImage ? {
          previewUrl: URL.createObjectURL(file),
          previewObjectUrl: true,
        } : thumbnailDataUrl ? { previewUrl: thumbnailDataUrl } : {}),
        ...(mediaUrl ? { mediaUrl, mediaObjectUrl: true } : {}),
        imageAttachment,
      }
    }),
  )
  return attachments.filter((attachment): attachment is NonNullable<typeof attachment> => Boolean(attachment))
}

async function createAttachedFilesFromImageAttachments(
  imageAttachments: ChatAttachment[],
  fileNames: string[],
): Promise<NewtabAttachedFile[]> {
  const imageNameCounts = new Map<string, number>()
  const imageCards = await Promise.all(imageAttachments.map(async (attachment) => {
    const name = attachment.originalName || attachment.absolutePath?.split(/[\\/]/).pop() || 'image'
    imageNameCounts.set(name, (imageNameCounts.get(name) ?? 0) + 1)
    const videoPath = attachment.attachmentKind === 'video'
      ? attachment.materializedPath ?? attachment.absolutePath
      : undefined
    const videoResponse = videoPath
      ? await window.browserShell.readTextFile({ path: videoPath }).catch(() => null)
      : null
    const mediaUrl = videoResponse?.success && videoResponse.previewKind === 'video'
      ? videoResponse.previewUrl
      : undefined
    return {
      id: attachment.id ?? createAttachedFileId(),
      name,
      previewUrl: attachment.dataUrl ?? attachment.thumbnailDataUrl,
      ...(mediaUrl ? { mediaUrl } : {}),
      imageAttachment: attachment,
    }
  }))

  const remainingFileNames = fileNames.filter((fileName) => {
    const count = imageNameCounts.get(fileName) ?? 0
    if (count <= 0) return true
    imageNameCounts.set(fileName, count - 1)
    return false
  })
  return [...imageCards, ...createAttachedFilesFromNames(remainingFileNames)]
}

function revokeAttachedFilePreview(attachment: NewtabAttachedFile): void {
  if (attachment.previewObjectUrl && attachment.previewUrl) {
    URL.revokeObjectURL(attachment.previewUrl)
  }
  if (attachment.mediaObjectUrl && attachment.mediaUrl) {
    URL.revokeObjectURL(attachment.mediaUrl)
  }
}

function renderPermissionOptionIcon(option: PermissionOption): React.ReactNode {
  switch (permissionModeForLabel(option)) {
    case 'default':
      return <Hand size={14} strokeWidth={1.8} />
    case 'ask':
      return <ShieldQuestion size={14} strokeWidth={1.8} />
    case 'auto-approve':
      return <ShieldCheck size={14} strokeWidth={1.8} />
    case 'auto-accept-edits':
      return <PenLine size={14} strokeWidth={1.8} />
    case 'bypass':
      return <ShieldOff size={14} strokeWidth={1.8} />
  }
}

export default function NewTab() {
  const snapshotHandlersRef = React.useRef<NewtabSnapshotHandlers | null>(null)
  const terminalDockRef = React.useRef<ProjectTerminalDockHandle | null>(null)
  const terminalFocusedRef = React.useRef(false)
  const inputRef = React.useRef<NewtabEditorHandle | null>(null)
  const omnibarFocusLeaseRef = React.useRef(new NativeOmnibarPageFocusLease())
  const pendingInputFocusRef = React.useRef(false)
  const {
    cancelTerminalFocus,
    requestTerminalFocus,
    terminalFocusRequestId,
  } = useTerminalFocusIntent()
  const focusInput = React.useCallback(() => {
    if (!pageFocus.canFocus()) return false
    cancelTerminalFocus()
    if (omnibarFocusLeaseRef.current.isActive()) {
      pendingInputFocusRef.current = true
      return false
    }
    pendingInputFocusRef.current = !focusPageEditor(inputRef.current)
    return !pendingInputFocusRef.current
  }, [cancelTerminalFocus])
  const restorePageInputFocus = usePageInputFocus({
    focusDefault: focusInput,
    isBlocked: () => omnibarFocusLeaseRef.current.isActive(),
    cancelPendingFocus: () => {
      pendingInputFocusRef.current = false
      cancelTerminalFocus()
    },
  })

  React.useEffect(() => {
    connectPageFocus()
    return pageFocus.bind(focusInput)
  }, [focusInput])
  const { info, post } = useContentViewPage(CHAT_PAGE, {
    'theme:changed': (appearance) => {
      applyInternalPageAppearance(appearance)
    },
    'profiles:updated': ({ colorHex, offTheRecord }) => {
      handleNewtabAccentUpdate({ colorHex, offTheRecord })
    },
    'newtab:focus-input': (payload) => {
      if (payload?.restore === true) restorePageInputFocus()
      else focusInput()
    },
    'newtab:omnibar-focus-changed': (payload) => {
      const wasActive = omnibarFocusLeaseRef.current.isActive()
      const active = omnibarFocusLeaseRef.current.update(payload)
      if (active) {
        blurPageEditor(inputRef.current)
      } else if (wasActive && pendingInputFocusRef.current) {
        focusInput()
      }
    },
    'newtab:toggle-terminal': (payload) => {
      toggleTerminal({ focusIfOpen: payload.focusIfOpen === true })
    },
    'terminal:new-tab': () => {
      terminalDockRef.current?.newTerminal()
    },
    'terminal:close-tab': () => {
      terminalDockRef.current?.closeActiveTerminalTab()
    },
    'terminal:interrupt-command': () => {
      terminalDockRef.current?.interruptActiveTerminalCommand()
    },
    'file-attachment:updated': ({ fileNames, imageAttachments }) => {
      void createAttachedFilesFromImageAttachments(imageAttachments ?? [], fileNames)
        .then(replaceAttachedFiles)
    },
    'project-branches:updated': (payload) => {
      handleProjectBranchesUpdated(payload)
    },
    'newtab:default-browser-status': ({ isDefault, canPrompt }) => {
      logDefaultBrowserPromptDebug('[newtab:default-browser] status', { isDefault, canPrompt })
      setDefaultBrowserPromptState((current) => {
        if (isDefault || !canPrompt) return 'dismissed'
        if (current === 'pending') return 'visible'
        return current
      })
    },
    [NEWTAB_GLOBAL_SNAPSHOT_CHANNEL]: (payload) => {
      snapshotHandlersRef.current?.applyGlobalSnapshot(payload)
    },
    [NEWTAB_TAB_SNAPSHOT_CHANNEL]: (payload) => {
      snapshotHandlersRef.current?.applyTabSnapshot(payload)
    },
    [NEWTAB_AUTH_COMPLETED_CHANNEL]: (payload) => {
      window.dispatchEvent(new CustomEvent(NEWTAB_AUTH_COMPLETED_DOM_EVENT, {
        detail: payload,
      }))
    },
  })

  const {
    global,
    tab,
    setProjectAttachment,
    suggestionLoader,
    applyGlobalSnapshot,
    applyTabSnapshot,
  } = useNewtabSnapshot(info)
  snapshotHandlersRef.current = { applyGlobalSnapshot, applyTabSnapshot }
  const projectAttachment = tab.projectAttachment
  const recentProjects = global.recentProjects
  const archivedProjects = global.archivedProjects
  const defaultRuntimeSelection = global.defaultRuntimeSelection
  const [query, setQuery] = React.useState('')
  const [attachedFiles, setAttachedFiles] = React.useState<NewtabAttachedFile[]>([])
  // One permission pick applies to every provider. Null keeps following the
  // shared Settings default until the user overrides this new chat.
  const [permissionPick, setPermissionPick] = React.useState<PermissionOption | null>(null)
  // Selection state starts null and defers to the host-resolved
  // `defaultRuntimeSelection` seed (last-used model) until the user picks.
  const [selectedRuntimeModelId, setSelectedRuntimeModelId] = React.useState<string | null>(null)
  const [intelligenceLevel, setIntelligenceLevel] =
    React.useState<IntelligenceOption | null>(null)
  const [speed, setSpeed] = React.useState<SpeedOption | null>(null)
  const [modeLabel, setModeLabel] = React.useState<ModeOption>('Agent')
  const [isFileDragOver, setIsFileDragOver] = React.useState(false)
  const [isTerminalOpen, setIsTerminalOpen] = React.useState(false)
  const isTerminalOpenRef = React.useRef(isTerminalOpen)
  isTerminalOpenRef.current = isTerminalOpen
  const [terminalHeightPx, setTerminalHeightPx] = React.useState(NEWTAB_TERMINAL_HEIGHT_PX)
  const [defaultBrowserPromptState, setDefaultBrowserPromptState] =
    React.useState<DefaultBrowserPromptState>('visible')
  const [worktreePendingArchive, setWorktreePendingArchive] =
    React.useState<NewtabRecentProject | null>(null)
  const [worktreePendingDelete, setWorktreePendingDelete] =
    React.useState<NewtabArchivedProject | null>(null)
  const [fallbackTerminalId] = React.useState(() => `newtab-terminal-${crypto.randomUUID()}`)
  const attachedFilesRef = React.useRef<NewtabAttachedFile[]>([])
  // Memoize the provider's model lists so they keep stable identities across
  // renders (the model menu props and the derived effectiveModelLabel depend on
  // them). The runtime catalog is mutated in place when settings override a
  // provider's models; global.piRuntimeModelOverrides changes identity on each
  // host snapshot, which is exactly when that catalog can change.
  // The provider whose catalog the newtab lists/validates against: the user's
  // pick when it maps to a registered catalog, else the host-declared seed's
  // provider (~/.radius/settings.toml), else the bundled default. Resolving this
  // from the model id is what lets a declared non-Claude default (codex-bridge,
  // cursor) actually drive the newtab surface instead of falling back to Claude.
  const newtabProvider = React.useMemo(
    () => newtabProviderForSelection(selectedRuntimeModelId, defaultRuntimeSelection.model),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- catalog identities bust the module-level catalog read inside enabledProviderForModel
    [
      defaultRuntimeSelection.model,
      global.agentHarnessRuntimeCatalogs,
      global.agentHarnessModelCatalogs,
      global.piRuntimeModelOverrides,
      selectedRuntimeModelId,
    ],
  )
  const {
    defaultModelOption,
    modelOptions,
    primaryModelOptions,
    otherModelOptions,
    fastModelOptions,
  } = React.useMemo(
    () => readNewtabModelCatalog(
      newtabProvider,
      global.piRuntimeModelOverrides,
      global.agentHarnessRuntimeCatalogs,
      global.agentHarnessModelCatalogs,
    ),
    [
      newtabProvider,
      global.agentHarnessRuntimeCatalogs,
      global.agentHarnessModelCatalogs,
      global.piRuntimeModelOverrides,
    ],
  )
  // Store the canonical runtime model id, not the display label. The catalog
  // identities are deps so a settings-driven catalog update (which mutates the
  // module-level catalog just before the snapshot lands) re-validates the pick
  // instead of reading a stale membership result.
  const runtimeModelId = React.useMemo(
    () => newtabRuntimeModelId(newtabProvider, selectedRuntimeModelId, defaultRuntimeSelection.model),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- catalog identities bust the module-level catalog read
    [
      newtabProvider,
      defaultRuntimeSelection.model,
      global.agentHarnessRuntimeCatalogs,
      global.agentHarnessModelCatalogs,
      global.piRuntimeModelOverrides,
      selectedRuntimeModelId,
    ],
  )
  const isPlanModeAvailable = isPlanModeAvailableForRuntimeModel(runtimeModelId)
  // Plan mode falls back to Agent when the active model can't plan. Derived
  // during render rather than corrected via effect, so there is no stale frame.
  const effectiveModeLabel: ModeOption = isPlanModeAvailable ? modeLabel : 'Agent'
  const effectiveModelOption = React.useMemo(
    () => newtabModelOptionForRuntimeModelId(newtabProvider, runtimeModelId)
      ?? defaultModelOption
      ?? modelOptions[0],
    [defaultModelOption, modelOptions, newtabProvider, runtimeModelId],
  )
  const effectiveModelLabel = effectiveModelOption.label
  const pickerModelId = modelPickerIdForRuntimeModel(runtimeModelId)
  const intelligenceOptions = React.useMemo(
    () => intelligenceOptionsForModelId(pickerModelId),
    [pickerModelId],
  )
  const speedOptions = React.useMemo(
    () => speedOptionsForModelId(pickerModelId),
    [pickerModelId],
  )
  const showIntelligence = shouldShowIntelligenceForModelId(runtimeModelId)
  const showSpeed = speedOptions.some((option) => option.id === 'fast')
  const selectedModelSupportsFastMode = effectiveModelOption.supportsPrioritySpeed === true
  // Intelligence/speed are clamped to whatever the active model supports.
  // Derived during render so a model change can't leave an out-of-range value
  // on screen for a frame; the select handlers and submit clamp on write too.
  // Untouched (null) state follows the host seed's last-used values.
  const effectiveIntelligenceLevel = clampIntelligenceForModelId(
    runtimeModelId,
    intelligenceLevel ?? defaultRuntimeSelection.intelligenceLevel,
  )
  const effectiveSpeed = clampSpeedForModelId(runtimeModelId, speed ?? defaultRuntimeSelection.speed)
  const requestedPermissionLabel = permissionPick
    ?? permissionLabelForSetting(global.permissions)
  const requestedPermissionMode = permissionModeForLabel(requestedPermissionLabel)
  const antigravityOptions = newtabProvider === 'antigravity'
    ? permissionOptionsForRuntimeProvider(newtabProvider)
    : undefined
  const permissionOptions = antigravityOptions
    ? ANTIGRAVITY_PERMISSION_OPTIONS.filter(label => antigravityOptions.some(option => option.label === label))
    : PERMISSION_OPTIONS
  const permissionMode = antigravityOptions || requestedPermissionMode === 'auto-accept-edits'
    ? clampPermissionModeForRuntimeProvider(newtabProvider, requestedPermissionMode)
    : requestedPermissionMode
  const effectivePermissionLabel = permissionOptions.find(label => permissionModeForLabel(label) === permissionMode)
    ?? permissionOptions[0]
  const permissionIcon = (label: PermissionOption) =>
    antigravityOptions?.find(option => option.label === label)?.icon ?? renderPermissionOptionIcon(label)
  React.useEffect(() => {
    if (!permissionPickMatchesSetting(permissionPick, global.permissions)) return
    setPermissionPick(null)
  }, [global.permissions, permissionPick])
  React.useEffect(() => {
    attachedFilesRef.current = attachedFiles
  }, [attachedFiles])
  React.useEffect(() => {
    return () => {
      attachedFilesRef.current.forEach(revokeAttachedFilePreview)
    }
  }, [])
  const logoRef = React.useRef<HTMLHeadingElement | null>(null)
  const projectTriggerRef = React.useRef<HTMLButtonElement | null>(null)
  const branchTriggerRef = React.useRef<HTMLButtonElement | null>(null)
  const [modelMenuFocusRequest, setModelMenuFocusRequest] = React.useState(0)
  const { activeMenu, cardRef, portalOwnerId, toggleMenu, closeMenu } = useNewtabMenuState()
  const hasAttachedProject = Boolean(projectAttachment.projectLabel || projectAttachment.projectPath)
  const projectAttachmentPath = projectAttachment.projectPath === NEWTAB_ATTACHED_PROJECT_PLACEHOLDER_PATH
    ? null
    : projectAttachment.projectPath
  const attachedRecentProject = React.useMemo(
    () => recentProjects.find((project) => project.path === projectAttachmentPath) ?? null,
    [projectAttachmentPath, recentProjects],
  )
  const worktreeStatus = resolveSurfaceWorktreeStatus(
    projectAttachment.worktreeStatus,
    attachedRecentProject?.worktreeStatus,
    projectAttachment.worktreeRetrying,
  )
  const worktreeError = projectAttachment.worktreeError?.trim() || null
  const isWorktreeCreating = projectAttachment.workspaceKind === 'worktree' && worktreeStatus === 'creating'
  const isWorktreeFailed = projectAttachment.workspaceKind === 'worktree' && worktreeStatus === 'failed'
  const isWorktreeUnavailable = isWorktreeCreating || isWorktreeFailed
  const handleOpenComposerLink = React.useCallback((href: string): boolean => {
    const target = resolveChatLinkNavigationTarget(href, {
      workspacePath: projectAttachmentPath ?? undefined,
    })
    if (!target) return false

    if (target.kind === 'web') {
      post('newtab:open-url-in-tab', { url: target.url })
    } else {
      sendNewtabOpenUrlInSplit(post, target.url)
    }
    return true
  }, [post, projectAttachmentPath])
  const branchWorkflowProjectPath = isWorktreeUnavailable
    ? null
    : projectAttachmentPath ?? (hasAttachedProject ? NEWTAB_ATTACHED_PROJECT_PLACEHOLDER_PATH : null)
  const logProjectTriggerEvent = React.useCallback((
    event: React.MouseEvent<HTMLButtonElement> | React.PointerEvent<HTMLButtonElement>,
  ) => {
    logNewtabSplitDebug('project-trigger', 'H9', event.type, {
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
  }, [activeMenu, portalOwnerId])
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
  })

  React.useEffect(() => {
    post('newtab:ready', { url: info?.url ?? null })
    logDefaultBrowserPromptDebug('[newtab:default-browser] request-status', {
      url: info?.url ?? null,
    })
    sendNewtabDefaultBrowserStatusRequest(post)
  }, [info, post])

  const trimmedQuery = query.trim()
  const hasTyped = trimmedQuery.length > 0
  const mentionWorkspaceRootsRef = React.useRef<Array<{ path: string; label?: string }>>([])
  React.useEffect(() => {
    mentionWorkspaceRootsRef.current = !isWorktreeUnavailable && projectAttachmentPath
      ? [{ path: projectAttachmentPath, label: projectAttachment.projectLabel ?? undefined }]
      : []
  }, [isWorktreeUnavailable, projectAttachment.projectLabel, projectAttachmentPath])
  const editorExtensions = React.useMemo(() => createBrowserShellChatInputExtensions({
    placeholder: NEWTAB_INPUT_PLACEHOLDER,
    slashCommandSuggestion: createSkillSlashCommandSuggestion(suggestionLoader),
    enableBrowserTabMentions: false,
    getMentionWorkspaceRoots: () => mentionWorkspaceRootsRef.current,
    enableSlashCommands: true,
  }), [suggestionLoader])
  const hasAttachedFiles = attachedFiles.length > 0
  const projectAttachmentWorkspace = React.useMemo(
    () => workspaceMetadataWithFallback(projectAttachment, attachedRecentProject),
    [attachedRecentProject, projectAttachment],
  )
  const projectTriggerLabel = projectAttachment.projectLabel ?? PROJECT_TRIGGER_LABEL_FALLBACK
  const terminalProjectPath = isWorktreeUnavailable ? null : projectAttachment.projectPath ?? null
  const terminalProjectLabel = projectAttachment.projectLabel
    ?? (projectAttachment.projectPath ? getProjectLabel(projectAttachment.projectPath) : 'Home')
  const autoSetupWorkspaceRef = React.useRef<string | null>(null)
  const startPendingWorktreeSetup = React.useCallback(async (workspaceId: string) => {
    const response = await window.browserShell.worktrees.runSetup({
      workspaceId,
      automationContext: {
        ...(tab.automationGroupId ? { groupId: tab.automationGroupId } : {}),
        ...(tab.browserTabId !== null ? { tabId: `tab_${tab.browserTabId}` } : {}),
      },
    })
    if (!response.success) throw new Error(response.error)
    autoSetupWorkspaceRef.current = workspaceId
  }, [tab.automationGroupId, tab.browserTabId])
  const newtabTerminalId = tab.browserTabId !== null
    ? `newtab-terminal-tab-${tab.browserTabId}`
    : fallbackTerminalId
  const showBranchControl = hasAttachedProject
  const isBranchControlLoading = isWorktreeCreating
  const branchTriggerLabel = pendingBranchName
    ? `Switching to ${pendingBranchName}…`
    : isWorktreeCreating
      ? 'Loading'
      : isWorktreeFailed
        ? 'Branch unavailable'
        : branchError
          ? 'Branch unavailable'
          : currentBranch ?? 'Choose a branch'
  const isBranchControlDisabled = isWorktreeUnavailable || isSwitchingBranch

  React.useEffect(() => {
    const workspaceId = projectAttachment.workspaceId?.trim()
    if (
      projectAttachment.workspaceKind !== 'worktree' ||
      !workspaceId ||
      isWorktreeUnavailable ||
      attachedRecentProject?.setupStatus !== 'pending' ||
      autoSetupWorkspaceRef.current === workspaceId
    ) return
    let disposed = false
    autoSetupWorkspaceRef.current = workspaceId
    void (async () => {
      await startPendingWorktreeSetup(workspaceId)
    })().catch((error: unknown) => {
      if (!disposed && autoSetupWorkspaceRef.current === workspaceId) {
        autoSetupWorkspaceRef.current = null
      }
      console.warn('[worktrees] failed to start the setup script:', error)
    })
    return () => {
      disposed = true
    }
  }, [
    attachedRecentProject?.setupStatus,
    isWorktreeUnavailable,
    projectAttachment.workspaceId,
    projectAttachment.workspaceKind,
    startPendingWorktreeSetup,
  ])

  // The newtab prompt always seeds a chat. URL navigation belongs to the
  // address bar at the top of the window — routing it from here too caused
  // the input to fire both a chat and a Google search for the same submit.
  const togglePlanMode = React.useCallback(() => {
    if (!isPlanModeAvailable) return false
    setModeLabel((current) => (current === 'Plan' ? 'Agent' : 'Plan'))
    closeMenu()
    return true
  }, [closeMenu, isPlanModeAvailable])

  const prepareLogoExitAnimation = React.useCallback(() => {
    const logo = logoRef.current
    const logoMark = logo?.querySelector<HTMLElement>('.newtab-title-logo')
    if (!logo || !logoMark) return () => {}

    const rect = logoMark.getBoundingClientRect()
    const ghost = document.createElement('div')
    const clone = logoMark.cloneNode(true) as HTMLElement
    const computedStyle = window.getComputedStyle(logoMark)

    ghost.className = 'newtab-title-logo-ghost'
    ghost.style.left = `${rect.left}px`
    ghost.style.top = `${rect.top}px`
    ghost.style.width = `${rect.width}px`
    ghost.style.height = `${rect.height}px`
    ghost.style.color = computedStyle.color
    clone.setAttribute('aria-hidden', 'true')
    ghost.appendChild(clone)
    document.body.appendChild(ghost)
    logo.style.opacity = '0'

    const removeGhost = () => ghost.remove()
    return () => {
      ghost.addEventListener('animationend', removeGhost, { once: true })
      ghost.classList.add('newtab-title-logo-ghost--running')
      window.setTimeout(removeGhost, 700)
    }
  }, [])

  const handleSubmit = React.useCallback(
    (event?: React.FormEvent) => {
      event?.preventDefault()
      if (isWorktreeUnavailable) return
      const editor = inputRef.current
      exitBrowserShellComposerSuggestions(editor)
      const prompt = (editor?.getText() ?? query).trim()
      const mentionContexts = editor ? extractMentionContextsFromJSON(editor.getJSON()) : []
      const htmlContent = editor?.getHTML()
      const imageAttachments = attachedFiles
        .map((attachment) => attachment.imageAttachment)
        .filter((attachment): attachment is ChatAttachment => Boolean(attachment))
      if (!prompt && mentionContexts.length === 0) return
      const composerRect = cardRef.current?.getBoundingClientRect()
      if (composerRect) {
        const activeComposerTop = window.innerHeight - composerRect.height - 4
        const dropDistance = Math.max(0, Math.round(activeComposerTop - composerRect.top))
        document.documentElement.setAttribute('data-chat-input-drop-animation', 'true')
        document.documentElement.style.setProperty('--browser-shell-chat-input-drop-distance', `${dropDistance}px`)
        window.setTimeout(() => {
          document.documentElement.removeAttribute('data-chat-input-drop-animation')
          document.documentElement.style.removeProperty('--browser-shell-chat-input-drop-distance')
        }, 900)
      }
      const startLogoExitAnimation = prepareLogoExitAnimation()
      sendNewtabStartChat(post, prompt, {
        // Derive the provider from the selected model so a Claude model routes to
        // the Claude Code harness instead of the hardcoded newtab default.
        provider: providerForRuntimeModelId(runtimeModelId),
        model: runtimeModelId,
        intelligenceLevel: effectiveIntelligenceLevel,
        speed: effectiveSpeed,
        permissionMode: permissionModeForLabel(effectivePermissionLabel),
        chatMode: chatModeForLabel(effectiveModeLabel),
      }, mentionContexts, htmlContent, imageAttachments)
      window.requestAnimationFrame(startLogoExitAnimation)
    },
    [
      attachedFiles,
      cardRef,
      effectiveIntelligenceLevel,
      effectiveModeLabel,
      effectivePermissionLabel,
      effectiveSpeed,
      isWorktreeUnavailable,
      post,
      prepareLogoExitAnimation,
      query,
      runtimeModelId,
    ],
  )

  const handleEditorBlur = React.useCallback(() => {
    exitBrowserShellComposerSuggestions(inputRef.current)
  }, [])

  const handleEditorKeyDown = React.useCallback((event: KeyboardEvent) => {
    if (event.key === 'Tab' && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (!togglePlanMode()) return false
      event.preventDefault()
      event.stopPropagation()
      return true
    }

    if (event.key !== 'Enter' || event.shiftKey) return false
    // If the `/` skill suggestion menu is open, let the suggestion
    // plugin handle Enter (insert the highlighted skill). Otherwise
    // we'd intercept Enter via editorProps.handleKeyDown before the
    // plugin sees it and submit a stray `/` as the prompt.
    if (isBrowserShellSkillSuggestionSendBlocked(inputRef.current)) return false
    event.preventDefault()
    handleSubmit()
    return true
  }, [handleSubmit, togglePlanMode])

  const handleAttachProject = React.useCallback(() => {
    sendNewtabAttachProject(post)
    closeMenu()
  }, [closeMenu, post])

  const handleRemoveProject = React.useCallback(() => {
    setProjectAttachment({
      projectPath: null,
      projectLabel: null,
      workspaceKind: null,
      workspaceId: null,
      sourceProjectPath: null,
      worktreeStatus: null,
    })
    resetProjectBranches({ closeCreateBranch: true })
    sendNewtabRemoveProject(post)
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
        worktreeStatus: project.worktreeStatus ?? null,
      })
      sendNewtabSelectRecentProject(post, {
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
    sendNewtabArchiveRecentProject(post, worktreePendingArchive.path)
    setWorktreePendingArchive(null)
  }, [post, worktreePendingArchive])

  const handleRestoreArchivedProject = React.useCallback(
    (project: NewtabArchivedProject) => {
      sendNewtabRestoreArchivedProject(post, project.path)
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
    sendNewtabDeleteArchivedProject(post, worktreePendingDelete.path)
    setWorktreePendingDelete(null)
  }, [post, worktreePendingDelete])

  const handleFileAttachClick = React.useCallback(() => {
    sendNewtabAttachFiles(post)
  }, [post])

  const handleSetDefaultBrowserClick = React.useCallback(() => {
    logDefaultBrowserPromptDebug('[newtab:default-browser] set-default-click', {
      bridgeReady: Boolean(info),
      internalPageUrl: info?.url ?? null,
      promptState: defaultBrowserPromptState,
    })
    setDefaultBrowserPromptState('pending')
    sendNewtabSetDefaultBrowser(post)
  }, [defaultBrowserPromptState, info, post])

  const closeTerminalAndFocusInput = React.useCallback(() => {
    terminalFocusedRef.current = false
    isTerminalOpenRef.current = false
    setIsTerminalOpen(false)
    focusInput()
  }, [focusInput])

  const toggleTerminal = React.useCallback((options: { focusIfOpen?: boolean } = {}) => {
    if (isWorktreeUnavailable) return
    pageFocus.cancelPending()
    closeMenu()
    if (isTerminalOpenRef.current) {
      if (options.focusIfOpen === true && !terminalFocusedRef.current) {
        requestTerminalFocus()
        return
      }
      terminalFocusedRef.current = false
      isTerminalOpenRef.current = false
      setIsTerminalOpen(false)
      focusInput()
      return
    }

    isTerminalOpenRef.current = true
    setIsTerminalOpen(true)
    requestTerminalFocus()
  }, [closeMenu, focusInput, isWorktreeUnavailable, requestTerminalFocus])

  React.useEffect(() => {
    const handleToggleTerminalEvent = () => {
      toggleTerminal()
    }
    window.addEventListener('newtab:toggle-terminal', handleToggleTerminalEvent)
    return () => {
      window.removeEventListener('newtab:toggle-terminal', handleToggleTerminalEvent)
    }
  }, [toggleTerminal])

  const buildTerminalPopoutUrl = React.useCallback((
    terminalInstanceId: string,
    options?: ProjectTerminalSplitOptions,
  ) => (
    buildRadiusCoreTerminalPopoutPageUrl({
      scopeId: newtabTerminalId,
      conversationId: newtabTerminalId,
      terminalInstanceId,
      projectPath: terminalProjectPath,
      projectLabel: terminalProjectLabel,
      allowHomeDirectory: true,
      terminalTabs: options?.terminalTabs,
      transferTerminalTabs: options?.transferTerminalTabs,
    })
  ), [
    newtabTerminalId,
    terminalProjectLabel,
    terminalProjectPath,
  ])

  const handleOpenTerminalInSplit = React.useCallback((
    terminalInstanceId: string,
    options?: ProjectTerminalSplitOptions,
  ) => {
    sendNewtabOpenUrlInSplit(post, buildTerminalPopoutUrl(terminalInstanceId, options))
  }, [
    buildTerminalPopoutUrl,
    post,
  ])

  const handleTerminalFocusChange = React.useCallback((focused: boolean) => {
    terminalFocusedRef.current = focused
    if (!focused) cancelTerminalFocus()
    post('terminal:focus-changed', { focused })
  }, [cancelTerminalFocus, post])

  const replaceAttachedFiles = React.useCallback((nextAttachments: NewtabAttachedFile[]) => {
    attachedFilesRef.current.forEach(revokeAttachedFilePreview)
    attachedFilesRef.current = nextAttachments
    setAttachedFiles(nextAttachments)
  }, [])

  const removeAttachedFile = React.useCallback((attachmentId: string) => {
    setAttachedFiles((current) => {
      const attachment = current.find((candidate) => candidate.id === attachmentId)
      if (attachment) {
        revokeAttachedFilePreview(attachment)
      }
      const nextAttachments = current.filter((candidate) => candidate.id !== attachmentId)
      attachedFilesRef.current = nextAttachments
      return nextAttachments
    })
  }, [])

  const handleFileDragEnter = React.useCallback((event: React.DragEvent<HTMLElement>) => {
    if (!dragEventContainsFiles(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
    closeMenu()
    setIsFileDragOver(true)
  }, [closeMenu])

  const handleFileDragOver = React.useCallback((event: React.DragEvent<HTMLElement>) => {
    if (!dragEventContainsFiles(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
    setIsFileDragOver(true)
  }, [])

  const handleFileDragLeave = React.useCallback((event: React.DragEvent<HTMLElement>) => {
    if (!dragEventContainsFiles(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    if (!isDragEventInsideCurrentTarget(event)) {
      setIsFileDragOver(false)
    }
  }, [])

  const handleFileDrop = React.useCallback((event: React.DragEvent<HTMLElement>) => {
    if (!dragEventContainsFiles(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    const fileList = event.dataTransfer.files
    setIsFileDragOver(false)
    void createAttachedFilesFromDrop(fileList).then((nextAttachments) => {
      if (nextAttachments.length > 0) {
        replaceAttachedFiles(nextAttachments)
      }
    })
  }, [replaceAttachedFiles])

  const selectPermission = React.useCallback((next: PermissionOption) => {
    setPermissionPick(next)
    closeMenu()
    sendNewtabSetDefaultChatPermissions(post, permissionModeForLabel(next))
  }, [closeMenu, post])
  const selectModel = React.useCallback((next: ModelOption) => {
    setSelectedRuntimeModelId(next.runtimeModelId)
    // Untouched (null) levels stay null so they keep following the host seed.
    setIntelligenceLevel((current) => (
      current === null ? null : clampIntelligenceForModelId(next.runtimeModelId, current)
    ))
    setSpeed((current) => (
      current === null ? null : clampSpeedForModelId(next.runtimeModelId, current)
    ))
    closeMenu()
  }, [closeMenu])
  const selectIntelligence = React.useCallback((next: string) => {
    const effort = clampIntelligenceForModelId(runtimeModelId, next)
    // Keep the draft pick local, including when it equals the profile default.
    // Other open pages must not inherit a change made in this composer.
    setIntelligenceLevel(effort)
    closeMenu()
  }, [closeMenu, runtimeModelId])
  const selectSpeed = React.useCallback((next: SpeedOption) => {
    withMenuClose(setSpeed, closeMenu)(clampSpeedForModelId(runtimeModelId, next))
  }, [closeMenu, runtimeModelId])

  const openModelMenuForKeyboard = React.useCallback(() => {
    if (activeMenu !== 'model') toggleMenu('model')
    setModelMenuFocusRequest((request) => request + 1)
  }, [activeMenu, toggleMenu])

  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return
      if (event.key.toLowerCase() !== 'm') return

      event.preventDefault()
      openModelMenuForKeyboard()
    }

    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [openModelMenuForKeyboard])

  const toggleBranchMenu = React.useCallback(() => {
    refreshBranches()
    toggleMenu('branch')
  }, [refreshBranches, toggleMenu])

  const modelTriggerLabel = compactModelLabel(effectiveModelLabel)
  const intelligenceTriggerLabel = intelligenceLabelForId(effectiveIntelligenceLevel)
  const showIntelligenceTriggerLabel = showIntelligence && effectiveIntelligenceLevel !== 'off'
  const newtabCardClassName = [
    'newtab-card',
    hasAttachedFiles ? 'newtab-card--has-attachments' : null,
  ].filter(Boolean).join(' ')
  const newtabRootClassName = [
    'newtab-root',
    isTerminalOpen ? 'newtab-root--terminal-open' : null,
  ].filter(Boolean).join(' ')

  return (
    <main
      className={newtabRootClassName}
      style={{
        '--newtab-terminal-height': `${terminalHeightPx}px`,
      } as React.CSSProperties}
    >
      <div className="newtab-stack">
        <h1 ref={logoRef} className="newtab-title newtab-title--logo" aria-label="Radius">
          <RadiusLogoMark className="newtab-title-logo" />
        </h1>

        <form className="newtab-card-wrap" onSubmit={handleSubmit}>
          {defaultBrowserPromptState !== 'dismissed' && !isTerminalOpen ? (
            <section className="newtab-default-browser-prompt" aria-label="Default browser suggestion">
              <div className="newtab-default-browser-copy">
                <span className="newtab-default-browser-copy-full">Radius works best as your default browser</span>
                <span className="newtab-default-browser-copy-compact">Make Radius your default</span>
              </div>
              <div className="newtab-default-browser-actions">
                <button
                  type="button"
                  className="newtab-default-browser-secondary"
                  onClick={handleSetDefaultBrowserClick}
                  disabled={defaultBrowserPromptState === 'pending'}
                >
                  Try for 7 days
                </button>
                <button
                  type="button"
                  className="newtab-default-browser-primary"
                  onClick={handleSetDefaultBrowserClick}
                  disabled={defaultBrowserPromptState === 'pending'}
                >
                  Set default
                </button>
                <button
                  type="button"
                  className="newtab-default-browser-dismiss"
                  onClick={() => setDefaultBrowserPromptState('dismissed')}
                  aria-label="Dismiss default browser suggestion"
                >
                  <X size={16} strokeWidth={1.8} />
                </button>
              </div>
            </section>
          ) : null}
          <div className="newtab-halo" aria-hidden="true" />
          <div ref={cardRef} className={newtabCardClassName}>
            <div
              className="newtab-composer-shell"
              data-newtab-file-drop-active={isFileDragOver ? 'true' : undefined}
              onDragEnter={handleFileDragEnter}
              onDragOver={handleFileDragOver}
              onDragLeave={handleFileDragLeave}
              onDrop={handleFileDrop}
            >
              {hasAttachedFiles ? (
                <div className="newtab-attachment-strip" data-newtab-attachment-cards="">
                  {attachedFiles.map((attachment) => (
                    attachment.previewUrl ? (
                      <ImagePreviewCard
                        key={attachment.id}
                        src={attachment.previewUrl}
                        alt={attachment.name}
                        mediaKind={attachment.imageAttachment?.attachmentKind === 'video' ? 'video' : 'image'}
                        mediaSrc={attachment.mediaUrl}
                        onRemove={() => removeAttachedFile(attachment.id)}
                      />
                    ) : (
                      <PageReferenceCard
                        key={attachment.id}
                        title={attachment.name}
                        subtitle="File attachment"
                        icon={<FileText size={18} strokeWidth={1.8} />}
                        onRemove={() => removeAttachedFile(attachment.id)}
                      />
                    )
                  ))}
                </div>
              ) : null}

              <div className="newtab-input-row">
                <div className="newtab-tiptap-wrap">
                  <TipTapEditor
                    extensions={editorExtensions}
                    value={query}
                    onChange={setQuery}
                    onFocus={cancelTerminalFocus}
                    onKeyDown={handleEditorKeyDown}
                    onBlur={handleEditorBlur}
                    onOpenLink={handleOpenComposerLink}
                    onEditorReady={(editor) => {
                      inputRef.current = editor as NewtabEditorHandle
                      pageFocus.flush()
                    }}
                    placeholder={NEWTAB_INPUT_PLACEHOLDER}
                    className="newtab-input newtab-tiptap-editor"
                  />
                </div>
              </div>

              <div className="newtab-input-controls">
                <div className="newtab-input-controls-left">
                  <button
                    type="button"
                    className="newtab-icon-button newtab-context-button"
                    onClick={handleFileAttachClick}
                    aria-label={hasAttachedFiles ? 'Add more files' : 'Add context'}
                  >
                    <Plus size={17} strokeWidth={1.8} />
                  </button>

                  <NewtabMenuAnchor
                    isOpen={activeMenu === 'permissions'}
                    options={permissionOptions}
                    selectedValue={effectivePermissionLabel}
                    menuId="permissions"
                    portalOwnerId={portalOwnerId}
                    getOptionIcon={permissionIcon}
                    onSelect={selectPermission}
                  >
                    <button
                      type="button"
                      className="newtab-control-pill newtab-permission-pill"
                      onClick={() => toggleMenu('permissions')}
                      aria-expanded={activeMenu === 'permissions'}
                    >
                      {permissionIcon(effectivePermissionLabel)}
                      <span className="newtab-control-label">{effectivePermissionLabel}</span>
                      <ChevronDown size={14} strokeWidth={1.8} />
                    </button>
                  </NewtabMenuAnchor>
                </div>

                <div className="newtab-input-controls-right">
                  {effectiveModeLabel === 'Plan' ? (
                    <PlanModeToggle
                      active
                      disabled={!isPlanModeAvailable}
                      className="newtab-plan-toggle-pill"
                      onToggle={togglePlanMode}
                    />
                  ) : null}

                  <NewtabModelMenu
                    isOpen={activeMenu === 'model'}
                    modelOption={effectiveModelOption}
                    primaryModelOptions={primaryModelOptions}
                    otherModelOptions={otherModelOptions}
                    fastModelOptions={fastModelOptions}
                    intelligenceLevel={effectiveIntelligenceLevel}
                    intelligenceOptions={intelligenceOptions}
                    showIntelligence={showIntelligence}
                    speed={effectiveSpeed}
                    speedOptions={speedOptions}
                    showSpeed={showSpeed}
                    onSelectModel={selectModel}
                    onSelectIntelligence={selectIntelligence}
                    onSelectSpeed={selectSpeed}
                    focusRequest={modelMenuFocusRequest}
                  >
                    <Tooltip title="Select model" shortcut="⌃⇧M" placement="above">
                      <button
                        type="button"
                        className="newtab-model-pill newtab-model-selector-pill"
                        onClick={() => toggleMenu('model')}
                        onKeyDown={(event) => {
                          if (event.key !== 'ArrowDown' && event.key !== 'Enter' && event.key !== ' ') return
                          event.preventDefault()
                          openModelMenuForKeyboard()
                        }}
                        aria-expanded={activeMenu === 'model'}
                        aria-keyshortcuts="Control+Shift+M"
                      >
                        {selectedModelSupportsFastMode ? (
                          <Zap size={15} strokeWidth={2.1} fill="currentColor" />
                        ) : (
                          <Cpu size={15} strokeWidth={2} />
                        )}
                        <span>{modelTriggerLabel}</span>
                        {showIntelligenceTriggerLabel ? (
                          <span className="newtab-model-intelligence-label">{intelligenceTriggerLabel}</span>
                        ) : null}
                        <ChevronDown size={14} strokeWidth={1.8} />
                      </button>
                    </Tooltip>
                  </NewtabModelMenu>

                  <button
                    type="submit"
                    className="newtab-submit"
                    disabled={!hasTyped || isWorktreeUnavailable}
                    aria-label="Submit"
                  >
                    <ArrowUp size={20} strokeWidth={2.2} />
                  </button>
                </div>
              </div>
            </div>
            <div className="newtab-controls">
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
                  placement="above"
                  isOpen={activeMenu === 'project'}
                  triggerRef={projectTriggerRef}
                  recentProjects={recentProjects}
                  archivedProjects={archivedProjects}
                  attachedProjectPath={projectAttachment.projectPath}
                  attachedProjectLabel={projectAttachment.projectLabel}
                  menuId="project"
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

              {!isWorktreeUnavailable ? (
                <WorktreeSetupStatus
                  project={attachedRecentProject}
                  automationContext={{
                    ...(tab.automationGroupId ? { groupId: tab.automationGroupId } : {}),
                    ...(tab.browserTabId !== null ? { tabId: `tab_${tab.browserTabId}` } : {}),
                  }}
                />
              ) : null}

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
                    currentBranch={currentBranch ?? ''}
                    pendingBranchName={pendingBranchName}
                    menuId="branch"
                    portalOwnerId={portalOwnerId}
                    onSelect={selectBranch}
                    onCreateBranch={openCreateBranch}
                    onClose={closeMenu}
                    onRetry={refreshBranches}
                  />
                </div>
              ) : null}
            </div>
          </div>
        </form>

        {isWorktreeFailed ? (
          <WorktreeCreationFailure
            key={`${projectAttachment.workspaceId}:${worktreeError}`}
            name={projectTriggerLabel}
            error={worktreeError}
            workspaceId={projectAttachment.workspaceId ?? ''}
            onAction={(payload) => post('newtab:worktree-failure-action', payload)}
          />
        ) : null}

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
      </div>
      <ProjectTerminalDock
        ref={terminalDockRef}
        allowHomeDirectory
        automationGroupId={tab.automationGroupId}
        browserTabId={tab.browserTabId ?? undefined}
        conversationId={newtabTerminalId}
        focusRequestId={terminalFocusRequestId}
        height={terminalHeightPx}
        isOpen={isTerminalOpen}
        onClose={closeTerminalAndFocusInput}
        onHeightChange={setTerminalHeightPx}
        onOpenTerminalInSplit={handleOpenTerminalInSplit}
        onTerminalFocusChange={handleTerminalFocusChange}
        projectLabel={terminalProjectLabel}
        projectPath={terminalProjectPath}
        scopeId={newtabTerminalId}
      />
    </main>
  )
}
