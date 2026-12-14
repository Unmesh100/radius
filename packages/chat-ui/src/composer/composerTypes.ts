import type { ComposerKeybindings } from '@inspector/chat-core/composer-keybindings'
'use client'

import type * as React from 'react'
import type { Editor, UseEditorOptions } from '@tiptap/react'

export type ChatInputProviderOption = {
  id: string
  label: string
  shortLabel?: string
  icon?: React.ReactNode
  disabled?: boolean
  hidden?: boolean
}

export type ChatInputProviderStatusMap = Record<string, boolean | null | undefined>

export type ChatInputPermissionOption = {
  description?: string
  tone?: 'warning'
  id: string
  label: string
  shortLabel?: string
  icon?: React.ReactNode
  disabled?: boolean
  /** Hover explanation for a disabled row (e.g. why a harness can't honor the mode). */
  disabledReason?: string
  hidden?: boolean
}

export type ChatInputModelOption = {
  id: string
  canonicalModelId?: string
  runtimeModelId?: string
  resolvedModelId?: string
  alias?: boolean
  label: string
  description?: string
  thinking?: boolean
  supportsPrioritySpeed?: boolean
  rank?: string
  available?: boolean
  hidden?: boolean
  provider?: string
  credentialSource?: string
  icon?: React.ReactNode
  disabled?: boolean
}

export type ChatInputModelGroup = {
  id: string
  label: string
  shortLabel?: string
  icon?: React.ReactNode
  description?: string
  defaultModelId?: string
  presentationPolicy?: ChatInputModelPresentationPolicy
  options: ReadonlyArray<ChatInputModelOption>
  disabled?: boolean
  /** Explicit auth state; omitted while connection status is still loading. */
  connected?: boolean
}

export type ChatInputModelPresentationPolicy = {
  maxPrimaryModels?: number
  primaryCanonicalModelIds?: ReadonlyArray<string>
}

export type ChatInputModelSelection = {
  model: string
  provider?: string
  credentialSource?: string
  groupId?: string
}

export type ChatInputEditorContent = {
  text: string
  html: string
  /** Unserialized editor text, when links make the submitted text differ. */
  plainText?: string
  modelSelection?: ChatInputModelSelection
}

export type ChatInputIntelligenceOption = {
  id: string
  label: string
  disabled?: boolean
}

export type ChatInputSpeedOption = {
  id: string
  label: string
  description?: string
  disabled?: boolean
}

export type ChatInputContextWindowState = {
  tokensUsed: number
  tokenLimit: number
  percentageRemaining: number
}

export type ChatInputContextUsageFeature = {
  contextState: ChatInputContextWindowState | null
}

export type ChatInputAttachmentItem = {
  id: string
  kind?: 'image' | 'video' | 'file' | 'page' | 'quote'
  countsForSubmit?: boolean
  previewUrl?: string
  mediaUrl?: string
  alt?: string
  warningText?: string
  title?: string
  subtitle?: string
  actionLabel?: string
  icon?: React.ReactNode
}

export type ChatInputToolbarAction = {
  icon: React.ReactNode
  onClick?: () => void
  disabled?: boolean
  active?: boolean
  hidden?: boolean
  ariaLabel: string
  title?: string
}

export type ChatInputReviewFile = {
  id: string
  name: string
  additions?: number
  deletions?: number
  icon?: React.ReactNode
  openAction?: React.ReactNode
}

export type ChatInputProvidersFeature = {
  value?: string
  defaultValue?: string
  options: ChatInputProviderOption[]
  onChange?: (provider: string) => void
  presentation?: 'dropdown' | 'plan-toggle'
  connectionStatus?: ChatInputProviderStatusMap
  onBeforeOpen?: () => void
  onOpenSettings?: () => void
  settingsLabel?: string
  hideText?: boolean
  shortText?: boolean
  openDirection?: 'up' | 'down'
  isActive?: boolean
  onActivate?: () => void
  enableShortcut?: boolean
}

export type ChatInputPermissionsFeature = {
  value?: string
  defaultValue?: string
  options: ReadonlyArray<ChatInputPermissionOption>
  onChange?: (permissionMode: string) => void
  disabled?: boolean
  hideText?: boolean
  /** With hideText, slide the label open on hover/focus instead of hiding it outright. */
  revealTextOnHover?: boolean
  shortText?: boolean
  openDirection?: 'up' | 'down'
  isActive?: boolean
  onActivate?: () => void
}

export type ChatInputModelsFeature = {
  disabled?: boolean
  keybindings?: ComposerKeybindings
  favorites?: {
    keys: readonly string[]
    ready: boolean
    onChange: (key: string, favorite: boolean) => Promise<void>
  }
  value?: string
  defaultValue?: string
  defaultModel?: string
  options: ReadonlyArray<ChatInputModelOption>
  groups?: ReadonlyArray<ChatInputModelGroup>
  presentationPolicy?: ChatInputModelPresentationPolicy
  onChange?: (model: string, selection?: ChatInputModelSelection) => void
  onDefaultModelChange?: (model: string, selection?: ChatInputModelSelection) => void
  onOpenSettings?: () => void
  /**
   * Connect a disconnected provider group (by group id) from the picker's
   * connect view. Without it the connect button opens settings.
   */
  onConnectProvider?: (provider: string) => void
  settingsLabel?: string
  openDirection?: 'up' | 'down'
  menuBoundarySelector?: string
  onActivate?: () => void
  enableShortcut?: boolean
}

export type ChatInputIntelligenceFeature = {
  value?: string
  defaultValue?: string
  options: ReadonlyArray<ChatInputIntelligenceOption>
  onChange?: (level: string) => void
}

export type ChatInputSpeedFeature = {
  value?: string
  defaultValue?: string
  options: ReadonlyArray<ChatInputSpeedOption>
  onChange?: (speed: string) => void
}

export type ChatInputAttachmentsFeature = {
  items: ChatInputAttachmentItem[]
  isDragOver?: boolean
  imagePicker?: ChatInputToolbarAction
  onRemove?: (id: string) => void
  onOpen?: (id: string) => void
  canUndo?: boolean
  canRedo?: boolean
  lastHistoryMutationAt?: number
  onUndo?: () => boolean
  onRedo?: () => boolean
  onDragEnter?: React.DragEventHandler<HTMLDivElement>
  onDragOver?: React.DragEventHandler<HTMLDivElement>
  onDragLeave?: React.DragEventHandler<HTMLDivElement>
  onDrop?: React.DragEventHandler<HTMLDivElement>
}

export type ChatInputProjectContextItem = {
  id: string
  label: string
  path: string
  locked?: boolean
}

export type ChatInputProjectContextFeature = {
  item?: ChatInputProjectContextItem | null
  picker?: ChatInputToolbarAction
  onRemove?: () => void
}

export type ChatInputReviewFeature = {
  visible: boolean
  onUndoAll?: () => void
  onKeepAll?: () => void
  onStop?: () => void
  fileCount?: number
  files?: ChatInputReviewFile[]
  isProcessing?: boolean
  isStreaming?: boolean
}

export type ChatInputQueuedMessage = {
  id: string
  text: string
  steerBlockedReason?: string
  steerError?: string
}

export type ChatInputPromptHistoryEntry = {
  id: string
  text: string
  html?: string
}

/**
 * Conversation-scoped submitted prompts, ordered from oldest to newest.
 * The composer owns only the temporary navigation cursor and scratch draft.
 */
export type ChatInputPromptHistoryFeature = {
  scopeKey: string
  entries: ReadonlyArray<ChatInputPromptHistoryEntry>
}

export type ChatInputQueueFeature = {
  messages: ChatInputQueuedMessage[]
  onDelete?: (id: string) => void
  onEdit?: (id: string) => void
  onSteer?: (id: string) => void
  onTurnOffQueueing?: () => void
}

export type ChatInputPreSendNoticeOption = {
  id: string
  label: string
  description?: string
}

/**
 * A blocking notice rendered above the composer when a send needs explicit
 * confirmation (e.g. resuming a stale session would burn significant usage
 * limits). Presentational only: the caller owns detection, the held message,
 * and what each option does.
 */
export type ChatInputPreSendNoticeFeature = {
  visible: boolean
  title: string
  description?: string
  options: ChatInputPreSendNoticeOption[]
  onSelect: (id: string) => void
  /** Escape hatch (X / Esc); callers usually treat it as cancel. */
  onDismiss: () => void
}

/**
 * What plain Enter does while a turn is running: hold the message for the
 * next turn (`queue`, the default) or deliver it into the running turn
 * (`steer`). ⌘Enter always performs the other action, and the send button
 * follows the default.
 */
export type ChatInputEnterDuringTurn = 'queue' | 'steer'

export type ChatInputEditorFeature = {
  htmlValue?: string
  onContentChange?: (content: { text: string; html: string }) => void
  onLongTextPaste?: (text: string) => boolean | void
  onSendWithContent?: (content: ChatInputEditorContent) => void
  onQueueWithContent?: (content: ChatInputEditorContent) => void
  onSteerWithContent?: (content: ChatInputEditorContent) => void
  onEditorReady?: (editorRef: React.MutableRefObject<Editor | null>) => void | (() => void)
  workspacePath?: string
  extensions?: UseEditorOptions['extensions']
  onFocus?: () => void
  onBlur?: () => void
  readOnlyMaxHeight?: number
  isSendBlocked?: (editor: Editor | null) => boolean
}

export type ChatInputShortcuts = {
  onNewChatTab?: () => void
  onCloseChatTab?: () => void
}
