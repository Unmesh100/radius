'use client'

import * as React from 'react'
import '../styles/composer.css'
import '../styles/t3-picker.css'
import { defaultComposerKeybindings } from '@inspector/chat-core/composer-keybindings'
import { T3RuntimePicker } from './t3-picker/T3RuntimePicker'
import { ComposerControlTooltip } from './t3-picker/primitives'
import {
  ArrowUp,
  Lightbulb,
  X,
  Zap,
} from 'lucide-react'

import {
  Button,
  Claude,
  Cursor,
  OpenAI,
  Radius,
  ZLM,
  cn,
} from '@inspector/ui'
import type { Editor } from '@tiptap/react'

import { ImagePreviewCard } from '../components/ImagePreviewCard'
import { FileAttachmentCard } from '../components/FileAttachmentCard'
import { ChatPathIcon } from '../components/ChatPathIcon'
import { PageReferenceCard } from '../components/PageReferenceCard'
import { QuoteReferenceCard } from '../components/QuoteReferenceCard'
import { GeneratingIndicator } from '../components/GeneratingIndicator'
import { ContextUsageIndicatorMini } from '../components/ContextUsageIndicator'
import { ModelSelector } from './ModelSelector'
import { PermissionSelector } from './PermissionSelector'
import { PlanModeToggle } from './PlanModeToggle'
import { ProviderSelector } from './ProviderSelector'
import { PreSendNoticePanel } from './PreSendNoticePanel'
import { QueuedMessagesPanel } from './QueuedMessagesPanel'
import { ReviewActionsPanel } from '../components/ReviewActionsPanel'
import { getEditorTextWithMarkdownLinks } from './pastedLinks'
import { resolvePromptHistoryNavigation } from './promptHistoryNavigation'
import { TipTapEditor } from './TipTapEditor'
import type {
  ChatInputAttachmentsFeature,
  ChatInputAttachmentItem,
  ChatInputContextUsageFeature,
  ChatInputEditorContent,
  ChatInputEditorFeature,
  ChatInputIntelligenceFeature,
  ChatInputModelSelection,
  ChatInputModelsFeature,
  ChatInputPermissionsFeature,
  ChatInputPreSendNoticeFeature,
  ChatInputPromptHistoryEntry,
  ChatInputPromptHistoryFeature,
  ChatInputProjectContextFeature,
  ChatInputProvidersFeature,
  ChatInputQueueFeature,
  ChatInputReviewFeature,
  ChatInputShortcuts,
  ChatInputEnterDuringTurn,
  ChatInputSpeedFeature,
  ChatInputToolbarAction,
} from './composerTypes'

type ChatInputProps = {
  value: string
  onChange: (value: string) => void
  activityContent?: React.ReactNode
  questionContent?: React.ReactNode
  placeholder?: string
  disabled?: boolean
  sendDisabled?: boolean
  isStreaming?: boolean
  /** Plain-Enter behaviour while streaming; ⌘Enter does the opposite. Defaults to `steer`. */
  enterDuringTurn?: ChatInputEnterDuringTurn
  onStop?: () => void
  minimal?: boolean
  providers?: false | ChatInputProvidersFeature
  permissions?: false | ChatInputPermissionsFeature
  models?: false | ChatInputModelsFeature
  intelligence?: false | ChatInputIntelligenceFeature
  speed?: false | ChatInputSpeedFeature
  contextUsage?: false | ChatInputContextUsageFeature
  attachments?: false | ChatInputAttachmentsFeature
  projectContext?: false | ChatInputProjectContextFeature
  review?: false | ChatInputReviewFeature
  queue?: false | ChatInputQueueFeature
  promptHistory?: false | ChatInputPromptHistoryFeature
  preSendNotice?: false | ChatInputPreSendNoticeFeature
  actions?: {
    elementPicker?: ChatInputToolbarAction
    consoleLogs?: ChatInputToolbarAction
    screenshot?: ChatInputToolbarAction
  }
  shellClassName?: string
  editor?: ChatInputEditorFeature
  shortcuts?: ChatInputShortcuts
  focusHint?: string
}

function getProviderIcon(provider: string) {
  switch (provider) {
    case 'Cursor Agent':
      return <Cursor className="size-3.5" />
    case 'Claude':
      return <Claude className="size-3.5" />
    case 'Codex':
      return <OpenAI className="size-3.5" />
    case 'Radius Agent':
    case 'Radius':
      return <Radius className="size-4" />
    case 'Z.AI':
      return <ZLM className="size-3.5" />
    default:
      return <Radius className="size-4" />
  }
}

function renderToolbarAction(action?: ChatInputToolbarAction) {
  if (!action || action.hidden) return null

  return (
    <Button
      key={action.ariaLabel}
      variant="ghost"
      size="icon"
      className="size-8 rounded-full text-[var(--chat-toolbar-icon)] transition-colors hover:bg-[var(--chat-surface-muted)] hover:text-[var(--chat-toolbar-icon-hover)] active:bg-[var(--chat-surface-muted)]"
      disabled={action.disabled || !action.onClick}
      onClick={action.onClick}
      aria-label={action.ariaLabel}
      title={action.title}
    >
      {action.icon}
    </Button>
  )
}

function isUndoShortcut(event: KeyboardEvent) {
  return (
    !event.defaultPrevented
    && !event.isComposing
    && (event.metaKey || event.ctrlKey)
    && !event.altKey
    && !event.shiftKey
    && event.key.toLowerCase() === 'z'
  )
}

function isRedoShortcut(event: KeyboardEvent) {
  const key = event.key.toLowerCase()
  return (
    !event.defaultPrevented
    && !event.isComposing
    && (event.metaKey || event.ctrlKey)
    && !event.altKey
    && (
      (event.shiftKey && key === 'z')
      || (!event.shiftKey && event.ctrlKey && !event.metaKey && key === 'y')
    )
  )
}

function composerHistoryNow(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now()
}

function isPromptHistoryCaretBoundary(
  editor: Editor | null,
  key: 'ArrowUp' | 'ArrowDown',
): boolean {
  if (!editor) return false
  try {
    return editor.view.endOfTextblock(key === 'ArrowUp' ? 'up' : 'down')
  } catch {
    return false
  }
}

function nextSpeedToggleValue(
  value: string,
  options: ReadonlyArray<{ id: string; disabled?: boolean }>,
) {
  const enabledOptions = options.filter((option) => !option.disabled)
  const fastOption = enabledOptions.find((option) => option.id === 'fast')
  const standardOption = enabledOptions.find((option) => option.id !== fastOption?.id)
  if (!fastOption || !standardOption) return null

  return value === fastOption.id ? standardOption.id : fastOption.id
}

/**
 * Local mirror of a feature-driven value that resyncs during render whenever
 * `syncKey` changes (render-phase state adjustment — React re-renders before
 * committing). `next` is the value to sync to, or null to keep the local
 * value (feature absent). Mirrors synced in effects land one commit after
 * the props and paint stale values for a frame.
 */
function useFeatureMirroredValue(
  syncKey: unknown,
  next: string | null,
): [string, React.Dispatch<React.SetStateAction<string>>] {
  const [value, setValue] = React.useState(next ?? '')
  const [prevKey, setPrevKey] = React.useState(syncKey)
  if (prevKey !== syncKey) {
    setPrevKey(syncKey)
    if (next !== null) setValue(next)
  }
  return [value, setValue]
}

function RuntimeSpeedToggle({
  shortcut,
  value,
  options,
  disabled,
  onToggle,
  side,
}: {
  shortcut?: string | null
  value: string
  options: ReadonlyArray<{ id: string; label: string; description?: string; disabled?: boolean }>
  disabled?: boolean
  onToggle?: () => void
  side?: 'top' | 'bottom'
}) {
  const enabledOptions = options.filter((option) => !option.disabled)
  const fastOption = enabledOptions.find((option) => option.id === 'fast')
  const standardOption = enabledOptions.find((option) => option.id !== fastOption?.id)
  const fastEnabled = Boolean(fastOption && value === fastOption.id)
  const previousFastEnabledRef = React.useRef<boolean | null>(null)
  const animateIcon = previousFastEnabledRef.current !== null
    && previousFastEnabledRef.current !== fastEnabled

  React.useLayoutEffect(() => {
    previousFastEnabledRef.current = fastEnabled
  }, [fastEnabled])

  if (!fastOption || !standardOption) return null

  return (
    <ComposerControlTooltip title="Adjust speed (fast costs 2x)" shortcut={shortcut ?? null} disabled={disabled} side={side}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          if (disabled) return
          onToggle?.()
        }}
        className={cn(
          'group t3-composer-control t3-speed-trigger',
          disabled && 'cursor-not-allowed opacity-50',
        )}
        aria-label="Fast"
        aria-pressed={fastEnabled}
      >
        <span
          key={fastEnabled ? 'fast-on' : 'fast-off'}
          data-animate={animateIcon ? 'true' : 'false'}
          className="chat-input-speed-toggle-icon inline-flex size-4 shrink-0 items-center justify-center"
        >
          <Zap
            className={cn(
              'size-3.5 transition-[color,fill,stroke] duration-150 ease-out',
              fastEnabled
                ? 'fill-[var(--chat-input-send-bg)] text-[var(--chat-input-send-bg)]'
                : 'fill-transparent text-[var(--chat-toolbar-icon)] group-hover:text-[var(--chat-toolbar-icon-hover)]',
            )}
            strokeWidth={2}
          />
        </span>
        <span
          aria-hidden="true"
          data-visible={fastEnabled ? 'true' : 'false'}
          className="chat-input-speed-toggle-label whitespace-nowrap text-[13px] font-normal leading-[18px] text-[var(--chat-toolbar-icon-hover)]"
        >
          Fast
        </span>
      </button>
    </ComposerControlTooltip>
  )
}

const PLAN_PROMPT_TRIGGER_PATTERN = /\bplan\b/i

function attachmentCountsForSubmit(item: ChatInputAttachmentItem) {
  return item.countsForSubmit !== false
}

export function ChatInput({
  value,
  onChange,
  activityContent,
  questionContent,
  placeholder = 'Plan, @ for context, / for skills, ...',
  disabled = false,
  sendDisabled = false,
  isStreaming = false,
  enterDuringTurn = 'steer',
  onStop,
  minimal = false,
  providers = false,
  permissions = false,
  models = false,
  intelligence = false,
  speed = false,
  contextUsage = false,
  attachments = false,
  projectContext = false,
  review = false,
  queue = false,
  promptHistory = false,
  preSendNotice = false,
  actions,
  shellClassName,
  editor,
  shortcuts,
  focusHint,
}: ChatInputProps) {
  const containerRef = React.useRef<HTMLDivElement | null>(null)
  const editorRef = React.useRef<Editor | null>(null)
  const lastEditorMutationAtRef = React.useRef(0)
  const providerFeature = providers || undefined
  const providerPresentation = providerFeature?.presentation ?? 'dropdown'
  const permissionFeature = permissions || undefined
  const modelFeature = models || undefined
  const keybindings = modelFeature?.keybindings ?? defaultComposerKeybindings()
  const keybindingsRef = React.useRef(keybindings)
  React.useLayoutEffect(() => { keybindingsRef.current = keybindings }, [keybindings])
  const intelligenceFeature = intelligence || undefined
  const speedFeature = speed || undefined
  const contextUsageFeature = contextUsage || undefined
  const attachmentFeature = attachments || undefined
  const projectContextFeature = projectContext || undefined
  const reviewFeature = review || undefined
  const queueFeature = queue || undefined
  const promptHistoryFeature = promptHistory || undefined
  const preSendNoticeFeature = (preSendNotice && preSendNotice.visible) ? preSendNotice : undefined
  const hasModelFeature = Boolean(modelFeature)
  const modelFeatureValue = modelFeature
    ? modelFeature.value ?? modelFeature.defaultValue ?? modelFeature.options[0]?.id ?? ''
    : ''

  const providerOptions = React.useMemo(() => {
    if (!providerFeature) return []
    return providerFeature.options.map((option) => ({
      ...option,
      icon: option.icon ?? getProviderIcon(option.id),
    }))
  }, [providerFeature])

  // Feature-driven values mirror into local state so the controls can update
  // optimistically on click; the mirrors resync DURING RENDER (render-phase
  // state adjustment), not in effects. Effect-based mirrors update one commit
  // after the props, which paints stale values for a frame whenever the
  // runtime changes from outside — e.g. the thinking-level chip falling back
  // to its first option ("Off") and the model chip rendering an empty label
  // for a frame when the features first materialize on a new tab.
  const [providerValue, setProviderValue] = useFeatureMirroredValue(
    providerFeature,
    providerFeature
      ? providerFeature.value ?? providerFeature.defaultValue ?? providerOptions.find((option) => !option.hidden)?.id ?? ''
      : null,
  )
  const [permissionValue, setPermissionValue] = useFeatureMirroredValue(
    permissionFeature,
    permissionFeature
      ? permissionFeature.value ?? permissionFeature.defaultValue ?? permissionFeature.options[0]?.id ?? ''
      : null,
  )
  const [modelValue, setModelValue] = React.useState(modelFeatureValue)
  const modelSelectionRef = React.useRef<ChatInputModelSelection | null>(null)
  const [prevModelSync, setPrevModelSync] = React.useState({ hasModelFeature, modelFeatureValue })
  if (prevModelSync.hasModelFeature !== hasModelFeature || prevModelSync.modelFeatureValue !== modelFeatureValue) {
    setPrevModelSync({ hasModelFeature, modelFeatureValue })
    if (hasModelFeature) {
      if (modelSelectionRef.current && modelSelectionRef.current.model !== modelFeatureValue) {
        modelSelectionRef.current = null
      }
      setModelValue(modelFeatureValue)
    }
  }
  const [intelligenceValue, setIntelligenceValue] = useFeatureMirroredValue(
    intelligenceFeature,
    intelligenceFeature
      ? intelligenceFeature.value ?? intelligenceFeature.defaultValue ?? intelligenceFeature.options[0]?.id ?? ''
      : null,
  )
  const [speedValue, setSpeedValue] = useFeatureMirroredValue(
    speedFeature,
    speedFeature ? speedFeature.value ?? speedFeature.defaultValue ?? speedFeature.options[0]?.id ?? '' : null,
  )
  const [isEditorFocused, setIsEditorFocused] = React.useState(false)
  const [shortProviderText, setShortProviderText] = React.useState(true)
  const [hideElementPicker, setHideElementPicker] = React.useState(false)
  const [hideConsoleLogs, setHideConsoleLogs] = React.useState(false)
  const [hideScreenshot, setHideScreenshot] = React.useState(false)
  const [hideAgentText, setHideAgentText] = React.useState(false)
  const [compactRuntimeControls, setCompactRuntimeControls] = React.useState(false)
  const [dismissedPlanPromptValue, setDismissedPlanPromptValue] = React.useState<string | null>(null)
  const promptHistoryCursorRef = React.useRef<number | null>(null)
  const promptHistoryScratchRef = React.useRef<ChatInputEditorContent | null>(null)
  const applyingPromptHistoryRef = React.useRef(false)
  const queuedMessageEditActiveRef = React.useRef(false)
  const [isQueuedMessageEditActive, setIsQueuedMessageEditActive] = React.useState(false)

  const resetPromptHistoryNavigation = React.useCallback(() => {
    promptHistoryCursorRef.current = null
    promptHistoryScratchRef.current = null
  }, [])

  const resetQueuedMessageEdit = React.useCallback(() => {
    queuedMessageEditActiveRef.current = false
    setIsQueuedMessageEditActive(false)
  }, [])

  React.useEffect(() => {
    resetPromptHistoryNavigation()
    resetQueuedMessageEdit()
  }, [promptHistoryFeature?.scopeKey, resetPromptHistoryNavigation, resetQueuedMessageEdit])

  React.useEffect(() => {
    const element = containerRef.current
    if (!element) return

    const compute = () => {
      const width = element.clientWidth
      setShortProviderText(width < 400)
      setHideElementPicker(width < 260)
      setHideConsoleLogs(width < 220)
      setHideScreenshot(width < 180)
      setHideAgentText(width < 330)
      setCompactRuntimeControls(width < 330)
    }

    compute()
    const observer = new ResizeObserver(compute)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const attachmentItems = attachmentFeature?.items ?? []
  const queuedMessages = queueFeature?.messages ?? []
  const hasAttachments = attachmentItems.length > 0
  const hasSubmitAttachments = attachmentItems.some(attachmentCountsForSubmit)
  const hasQueuedMessages = queuedMessages.length > 0
  const nextQueuedMessageId = queuedMessages[0]?.id
  const isDragOver = attachmentFeature?.isDragOver ?? false
  const canSend = value.trim().length > 0 || hasSubmitAttachments
  const canSteerQueuedMessage = Boolean(nextQueuedMessageId && queueFeature?.onSteer && !queuedMessages[0]?.steerBlockedReason)
  // While streaming, the send button and plain Enter share one default action
  // (queue or steer, per the Advanced → Chat setting); ⌘Enter is the other one.
  const streamingDefaultHandler = enterDuringTurn === 'steer'
    ? editor?.onSteerWithContent
    : editor?.onQueueWithContent
  const actionSubmitsWhileStreaming = isStreaming && canSend && typeof streamingDefaultHandler === 'function'
  // A locally submitted run can precede its cancellable host turn. Show the
  // running control immediately, enabling Stop once that turn is available.
  const actionIsRunning = isStreaming && !actionSubmitsWhileStreaming
  const actionIsStop = actionIsRunning && typeof onStop === 'function'
  const actionDisabled = actionIsRunning ? !actionIsStop : disabled || sendDisabled || !canSend
  const actionLabel = actionIsStop
    ? 'Stop run'
    : actionIsRunning
      ? 'Starting run'
      : actionSubmitsWhileStreaming
        ? enterDuringTurn === 'steer' ? 'Steer message' : 'Queue message'
        : 'Send message'
  const actionHint = actionIsStop
    ? 'Stop run'
    : actionIsRunning
      ? 'Starting run'
      : actionSubmitsWhileStreaming
        ? enterDuringTurn === 'steer'
          ? `Enter to steer now · ${keybindings.isMac ? '⌘' : 'Ctrl+'} Enter to queue for later`
          : `Enter to queue for later · ${keybindings.isMac ? '⌘' : 'Ctrl+'} Enter to steer now`
        : 'Enter to send'
  const planProviderOption = providerOptions.find((option) => option.id === 'plan' && !option.hidden)
  const agentProviderOption = providerOptions.find((option) => option.id === 'agent' && !option.hidden)
  const canTogglePlanMode =
    providerPresentation === 'plan-toggle'
    && Boolean(planProviderOption && !planProviderOption.disabled)
    && Boolean(agentProviderOption && !agentProviderOption.disabled)
  const showPlanToggle = providerPresentation === 'plan-toggle' && providerValue === 'plan'
  const trimmedValue = value.trim()
  const showPlanPrompt =
    providerPresentation === 'plan-toggle'
    && providerValue !== 'plan'
    && canTogglePlanMode
    && PLAN_PROMPT_TRIGGER_PATTERN.test(trimmedValue)
    && dismissedPlanPromptValue !== trimmedValue
  const groupedModelPicker = Boolean(modelFeature?.groups?.length)

  React.useEffect(() => {
    if (!dismissedPlanPromptValue || PLAN_PROMPT_TRIGGER_PATTERN.test(trimmedValue)) return
    setDismissedPlanPromptValue(null)
  }, [dismissedPlanPromptValue, trimmedValue])

  const cycleProvider = React.useCallback(
    (direction: 1 | -1 = 1) => {
      if (!providerFeature) return
      const availableOptions = providerOptions.filter((option) => !option.hidden && !option.disabled)
      if (!availableOptions.length) return

      const currentIndex = Math.max(
        0,
        availableOptions.findIndex((option) => option.id === providerValue),
      )
      const nextIndex = (currentIndex + direction + availableOptions.length) % availableOptions.length
      const nextProvider = availableOptions[nextIndex]
      setProviderValue(nextProvider.id)
      providerFeature.onChange?.(nextProvider.id)
    },
    [providerFeature, providerOptions, providerValue],
  )

  const handleProviderChange = React.useCallback(
    (nextProvider: string) => {
      setProviderValue(nextProvider)
      providerFeature?.onChange?.(nextProvider)
    },
    [providerFeature],
  )

  const handlePlanModeToggle = React.useCallback(() => {
    if (!providerFeature || providerPresentation !== 'plan-toggle' || disabled || !canTogglePlanMode) return false
    const nextProvider = providerValue === 'plan' ? 'agent' : 'plan'
    const nextOption = providerOptions.find((option) => option.id === nextProvider)
    if (!nextOption || nextOption.hidden || nextOption.disabled) return false

    setProviderValue(nextProvider)
    providerFeature.onActivate?.()
    providerFeature.onChange?.(nextProvider)
    editorRef.current?.commands.focus()
    return true
  }, [canTogglePlanMode, disabled, providerFeature, providerOptions, providerPresentation, providerValue])

  const handlePlanPromptToggle = React.useCallback(() => {
    if (handlePlanModeToggle()) {
      setDismissedPlanPromptValue(null)
    }
  }, [handlePlanModeToggle])

  const handlePermissionChange = React.useCallback(
    (nextPermissionMode: string) => {
      setPermissionValue(nextPermissionMode)
      permissionFeature?.onChange?.(nextPermissionMode)
    },
    [permissionFeature],
  )

  const handleModelChange = React.useCallback(
    (nextModel: string, selection?: Parameters<NonNullable<ChatInputModelsFeature['onChange']>>[1], focusEditor = true) => {
      const nextSelection: ChatInputModelSelection = {
        model: nextModel,
        ...(selection?.provider ? { provider: selection.provider } : {}),
        ...(selection?.credentialSource ? { credentialSource: selection.credentialSource } : {}),
        ...(selection?.groupId ? { groupId: selection.groupId } : {}),
      }
      modelSelectionRef.current = nextSelection
      setModelValue(nextModel)
      modelFeature?.onChange?.(nextModel, nextSelection)
      if (focusEditor) editorRef.current?.commands.focus()
    },
    [modelFeature],
  )

  const handleIntelligenceChange = React.useCallback(
    (nextLevel: string, focusEditor = true) => {
      setIntelligenceValue(nextLevel)
      intelligenceFeature?.onChange?.(nextLevel)
      if (focusEditor) editorRef.current?.commands.focus()
    },
    [intelligenceFeature],
  )

  const enableRuntimeShortcuts = modelFeature?.enableShortcut ?? isEditorFocused

  const handleSpeedChange = React.useCallback(
    (nextSpeed: string) => {
      setSpeedValue(nextSpeed)
      speedFeature?.onChange?.(nextSpeed)
      editorRef.current?.commands.focus()
    },
    [speedFeature],
  )

  const toggleSpeed = React.useCallback(() => {
    if (disabled || !groupedModelPicker || !speedFeature) return false
    const nextSpeed = nextSpeedToggleValue(speedValue, speedFeature.options)
    if (!nextSpeed || nextSpeed === speedValue) return false

    setSpeedValue(nextSpeed)
    speedFeature.onChange?.(nextSpeed)
    editorRef.current?.commands.focus()
    return true
  }, [disabled, groupedModelPicker, speedFeature, speedValue])
  const toggleSpeedRef = React.useRef(toggleSpeed)
  toggleSpeedRef.current = toggleSpeed

  React.useEffect(() => {
    if (!enableRuntimeShortcuts) return undefined

    const handleKeyDown = (event: KeyboardEvent) => {
      if (keybindingsRef.current.matches(event, 'speed-toggle')) {
        if (!toggleSpeedRef.current()) return
        event.preventDefault()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [enableRuntimeShortcuts])

  const handleActionClick = () => {
    if (actionIsStop) {
      onStop?.()
      return
    }

    if (!canSend) return
    if (editor?.isSendBlocked?.(editorRef.current) === true) return

    if (isStreaming) {
      resetPromptHistoryNavigation()
      resetQueuedMessageEdit()
      streamingDefaultHandler?.(getCurrentEditorContent())
      return
    }

    resetPromptHistoryNavigation()
    resetQueuedMessageEdit()
    editor?.onSendWithContent?.(getCurrentEditorContent())
  }

  const getCurrentEditorContent = (): ChatInputEditorContent => {
    const explicitSelection = modelSelectionRef.current
    const visibleSelection = hasModelFeature && modelValue && modelValue !== modelFeatureValue
      ? { model: modelValue }
      : undefined
    const modelSelection = explicitSelection ?? visibleSelection
    const currentEditor = editorRef.current
    const text = currentEditor ? getEditorTextWithMarkdownLinks(currentEditor) : value
    const plainText = currentEditor?.getText() ?? value

    return {
      text,
      html: currentEditor?.getHTML() ?? '',
      ...(plainText !== text ? { plainText } : {}),
      ...(modelSelection ? { modelSelection } : {}),
    }
  }

  const applyPromptHistoryContent = (content: Pick<ChatInputPromptHistoryEntry, 'text' | 'html'>) => {
    const currentEditor = editorRef.current
    applyingPromptHistoryRef.current = true
    try {
      if (currentEditor?.commands?.setContent) {
        currentEditor.commands.setContent(content.html || content.text, { emitUpdate: true })
        currentEditor.commands.focus?.('end')
        return
      }

      onChange(content.text)
      editor?.onContentChange?.({ text: content.text, html: content.html ?? '' })
    } finally {
      applyingPromptHistoryRef.current = false
    }
  }

  const beginQueuedMessageEdit = (id: string): boolean => {
    if (queuedMessageEditActiveRef.current || !queueFeature?.onEdit) return false
    queuedMessageEditActiveRef.current = true
    setIsQueuedMessageEditActive(true)
    resetPromptHistoryNavigation()
    queueFeature.onEdit(id)
    return true
  }

  const handlePromptHistoryKeyDown = (event: KeyboardEvent): boolean => {
    if (
      (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')
      || event.isComposing
      || event.metaKey
      || event.ctrlKey
      || event.altKey
      || event.shiftKey
    ) {
      return false
    }

    if (editor?.isSendBlocked?.(editorRef.current) === true) return false
    if (editorRef.current?.state.selection.empty === false) return false
    if (!isPromptHistoryCaretBoundary(editorRef.current, event.key)) return false

    if (event.key === 'ArrowUp') {
      if (queuedMessageEditActiveRef.current) {
        event.preventDefault()
        event.stopPropagation()
        return true
      }
      const lastQueuedMessage = queuedMessages[queuedMessages.length - 1]
      if (lastQueuedMessage && queueFeature?.onEdit) {
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) beginQueuedMessageEdit(lastQueuedMessage.id)
        return true
      }
    }

    const entries = promptHistoryFeature?.entries ?? []
    if (entries.length === 0) return false

    const navigation = resolvePromptHistoryNavigation(
      event.key,
      entries.length,
      promptHistoryCursorRef.current,
    )
    if (navigation.kind === 'none') return false

    event.preventDefault()
    event.stopPropagation()
    if (navigation.kind === 'entry') {
      if (promptHistoryCursorRef.current === null) {
        promptHistoryScratchRef.current = getCurrentEditorContent()
      }
      promptHistoryCursorRef.current = navigation.cursor
      const entry = entries[navigation.cursor]
      if (entry) applyPromptHistoryContent(entry)
      return true
    }

    const scratch = promptHistoryScratchRef.current ?? { text: '', html: '' }
    resetPromptHistoryNavigation()
    applyPromptHistoryContent(scratch)
    return true
  }

  const handleEditorContentChange = React.useCallback((content: { text: string; html: string }) => {
    lastEditorMutationAtRef.current = composerHistoryNow()
    if (!applyingPromptHistoryRef.current) resetPromptHistoryNavigation()
    editor?.onContentChange?.(content)
  }, [editor, resetPromptHistoryNavigation])

  const canEditorHistory = React.useCallback((direction: 'undo' | 'redo') => {
    const currentEditor = editorRef.current
    if (!currentEditor) return false
    try {
      return direction === 'undo'
        ? currentEditor.can().undo()
        : currentEditor.can().redo()
    } catch {
      return false
    }
  }, [])

  const handleAttachmentHistoryShortcut = React.useCallback((direction: 'undo' | 'redo') => {
    if (!attachmentFeature) return false
    const canUseAttachmentHistory = direction === 'undo'
      ? attachmentFeature.canUndo === true
      : attachmentFeature.canRedo === true
    const handler = direction === 'undo' ? attachmentFeature.onUndo : attachmentFeature.onRedo
    if (!canUseAttachmentHistory || !handler) return false

    const editorHasHistory = canEditorHistory(direction)
    const attachmentMutationAt = attachmentFeature.lastHistoryMutationAt ?? 0
    if (editorHasHistory && attachmentMutationAt < lastEditorMutationAtRef.current) {
      return false
    }

    return handler()
  }, [attachmentFeature, canEditorHistory])

  const handleEditorKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing) return false
    // An approval can disappear between keydown and keyup. Never let a held
    // approval/send key submit the draft after that card releases its scope.
    if (event.key === 'Enter' && event.repeat && !event.shiftKey && !event.altKey) {
      event.preventDefault()
      event.stopPropagation()
      return true
    }
    if (event.key === 'c' && event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && isStreaming && onStop && (keybindings.isMac || editorRef.current?.state.selection.empty !== false)) {
      event.preventDefault()
      onStop()
      return true
    }

    if (isUndoShortcut(event)) {
      if (!handleAttachmentHistoryShortcut('undo')) return false
      event.preventDefault()
      event.stopPropagation()
      return true
    }

    if (isRedoShortcut(event)) {
      if (!handleAttachmentHistoryShortcut('redo')) return false
      event.preventDefault()
      event.stopPropagation()
      return true
    }

    if (keybindingsRef.current.matches(event, 'speed-toggle')) {
      if (!toggleSpeed()) return false
      event.preventDefault()
      event.stopPropagation()
      return true
    }

    if (handlePromptHistoryKeyDown(event)) return true

    if (event.key === 'Tab' && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (providerPresentation === 'plan-toggle') {
        if (!handlePlanModeToggle()) return false
        event.preventDefault()
        return true
      }

      event.preventDefault()
      cycleProvider(-1)
      return true
    }

    if (event.key === '.' && event.metaKey) {
      if (providerPresentation === 'plan-toggle') return false
      event.preventDefault()
      cycleProvider(1)
      return true
    }

    if (event.key === 'n' && (event.metaKey || event.ctrlKey) && !event.shiftKey) {
      event.preventDefault()
      event.stopPropagation()
      shortcuts?.onNewChatTab?.()
      return true
    }

    if (event.key === 'w' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      event.stopPropagation()
      shortcuts?.onCloseChatTab?.()
      return true
    }

    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !disabled &&
      !sendDisabled &&
      isStreaming &&
      (canSend || canSteerQueuedMessage)
    ) {
      if (editor?.isSendBlocked?.(editorRef.current) === true) {
        return false
      }

      // Plain Enter performs the configured default; ⌘Enter the opposite.
      // Ctrl/Alt-modified Enter stays untouched for the editor.
      const plainEnter = !event.metaKey && !event.ctrlKey && !event.altKey
      const metaEnter = !event.altKey && (keybindings.isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
      const steers = enterDuringTurn === 'steer' ? plainEnter : metaEnter
      const queues = enterDuringTurn === 'steer' ? metaEnter : plainEnter

      if (steers) {
        if (canSend && editor?.onSteerWithContent) {
          event.preventDefault()
          resetPromptHistoryNavigation()
          resetQueuedMessageEdit()
          editor.onSteerWithContent(getCurrentEditorContent())
          return true
        }

        if (!canSend && canSteerQueuedMessage && nextQueuedMessageId && queueFeature?.onSteer) {
          event.preventDefault()
          resetQueuedMessageEdit()
          queueFeature.onSteer(nextQueuedMessageId)
          return true
        }
      }

      if (queues && canSend && editor?.onQueueWithContent) {
        event.preventDefault()
        resetPromptHistoryNavigation()
        resetQueuedMessageEdit()
        editor.onQueueWithContent(getCurrentEditorContent())
        return true
      }
    }

    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !disabled &&
      !sendDisabled &&
      !isStreaming &&
      canSend
    ) {
      if (editor?.isSendBlocked?.(editorRef.current) === true) {
        return false
      }

      event.preventDefault()
      resetPromptHistoryNavigation()
      resetQueuedMessageEdit()
      editor?.onSendWithContent?.(getCurrentEditorContent())
      return true
    }

    return false
  }

  const queuePanelFeature = queueFeature
    ? {
        ...queueFeature,
        onEdit: !isQueuedMessageEditActive && queueFeature.onEdit
          ? (id: string) => beginQueuedMessageEdit(id)
          : undefined,
      }
    : undefined
  const queuedMessagesPanel = hasQueuedMessages
    ? <QueuedMessagesPanel queueFeature={queuePanelFeature} />
    : null
  const showGeneratingIndicator = !hasQueuedMessages && !reviewFeature?.visible && isStreaming
  const hasInputOverlayContent = Boolean(
    reviewFeature?.visible || queuedMessagesPanel || showGeneratingIndicator || preSendNoticeFeature,
  )
  const hasAboveComposerContent = Boolean(activityContent || hasInputOverlayContent)
  const showFocusHint = Boolean(focusHint && !isEditorFocused && !value.trim() && !hasAttachments)

  const containerClasses = minimal
    ? 'border-none shadow-none bg-transparent dark:bg-transparent px-2 py-1'
    : 'chat-input-card rounded-[28px] border border-[var(--chat-input-border)] bg-[var(--chat-input-bg)] px-3 pt-2 pb-2 shadow-[var(--chat-input-shadow)] transition-colors duration-[var(--interaction-duration,80ms)]'

  const runtimeControls = (
    <>
      {groupedModelPicker && speedFeature ? (
        <RuntimeSpeedToggle
          shortcut={keybindings.label('speed-toggle')}
          value={speedValue}
          options={speedFeature.options}
          disabled={disabled}
          onToggle={toggleSpeed}
          side={modelFeature?.openDirection === 'down' ? 'bottom' : 'top'}
        />
      ) : null}
      {modelFeature && modelFeature.options.length >= 1 ? groupedModelPicker ? (
        <T3RuntimePicker
          keybindings={keybindings} onToggleSpeed={toggleSpeed}
          value={modelValue} groups={modelFeature.groups!} defaultModel={modelFeature.defaultModel} favorites={modelFeature.favorites}
          effort={intelligenceFeature ? { ...intelligenceFeature, value: intelligenceValue,
            onChange: (level) => handleIntelligenceChange(level, false) } : undefined}
          disabled={disabled || modelFeature.disabled} enableShortcut={modelFeature.enableShortcut ?? isEditorFocused}
          openDirection={modelFeature.openDirection} onActivate={modelFeature.onActivate}
          onChange={(model, selection) => handleModelChange(model, selection, false)}
          onDefaultModelChange={modelFeature.onDefaultModelChange}
          onOpenSettings={modelFeature.onOpenSettings} settingsLabel={modelFeature.settingsLabel}
          onConnectProvider={modelFeature.onConnectProvider}
          onModelSelected={() => editorRef.current?.commands.focus()}
        />
      ) : (
        <div className="min-w-0 shrink">
          <ModelSelector
            value={modelValue}
            options={modelFeature.options}
            groups={modelFeature.groups}
            presentationPolicy={modelFeature.presentationPolicy}
            defaultModel={modelFeature.defaultModel}
            intelligence={
              intelligenceFeature && !groupedModelPicker
                ? {
                    value: intelligenceValue,
                    options: intelligenceFeature.options,
                    onChange: handleIntelligenceChange,
                  }
                : undefined
            }
            speed={
              speedFeature && !groupedModelPicker
                ? {
                    value: speedValue,
                    options: speedFeature.options,
                    onChange: handleSpeedChange,
                  }
                : undefined
            }
            disabled={disabled || modelFeature.disabled}
            onOpenSettings={modelFeature.onOpenSettings}
            settingsLabel={modelFeature.settingsLabel}
            openDirection={modelFeature.openDirection}
            menuBoundarySelector={modelFeature.menuBoundarySelector}
            onActivate={modelFeature.onActivate}
            enableShortcut={modelFeature.enableShortcut ?? isEditorFocused}
            compact={compactRuntimeControls}
            onChange={(model, selection) => handleModelChange(model, selection, !groupedModelPicker)}
            onDefaultModelChange={modelFeature.onDefaultModelChange}
            onModelSelected={() => editorRef.current?.commands.focus()}
          />
        </div>
      ) : null}
      {contextUsageFeature ? (
        <ContextUsageIndicatorMini
          contextState={contextUsageFeature.contextState}
          className="shrink-0"
        />
      ) : null}
    </>
  )

  return (
    <div
      data-chat-input-drop-zone=""
      onDragEnter={attachmentFeature?.onDragEnter}
      onDragOver={attachmentFeature?.onDragOver}
      onDragLeave={attachmentFeature?.onDragLeave}
      onDrop={attachmentFeature?.onDrop}
      className={cn(
        'pointer-events-none relative overflow-visible px-2 transition-all duration-[var(--interaction-duration,80ms)] ease-in-out',
        minimal && !value && !isDragOver ? 'pb-0' : 'pb-0.5',
      )}
    >
      {questionContent ? (
        <div
          data-chat-composer-questions=""
          className="pointer-events-none absolute inset-x-0 bottom-full z-40 px-2 pb-1"
        >
          {questionContent}
        </div>
      ) : null}
      {hasAboveComposerContent ? (
        <div
          data-chat-above-composer-stack=""
          className="pointer-events-none relative z-30 -mx-2"
        >
          <div className="flex flex-col">
            {activityContent ? (
              <div data-chat-composer-activity="">
                {activityContent}
              </div>
            ) : null}
            {hasInputOverlayContent ? (
              <div className="px-2">
                <div className="flex flex-col">
                  {reviewFeature?.visible ? (
                    <ReviewActionsPanel
                      onUndoAll={reviewFeature.onUndoAll}
                      onKeepAll={reviewFeature.onKeepAll}
                      onStop={reviewFeature.onStop}
                      files={reviewFeature.files}
                      fileCount={reviewFeature.fileCount}
                      isProcessing={reviewFeature.isProcessing}
                      isStreaming={reviewFeature.isStreaming}
                    />
                  ) : null}
                  {preSendNoticeFeature ? <PreSendNoticePanel notice={preSendNoticeFeature} /> : null}
                  {queuedMessagesPanel}
                  {showGeneratingIndicator ? (
                    <GeneratingIndicator isStreaming={isStreaming} onStop={onStop} />
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {showPlanPrompt && !hasAboveComposerContent ? (
        <div className="pointer-events-none absolute bottom-full left-0 right-0 z-40 mb-2 flex justify-center px-2">
          <div className="pointer-events-auto inline-flex max-w-full items-center gap-2.5 rounded-2xl border border-[var(--chat-input-border)] bg-[var(--chat-input-bg)] px-3 py-2 text-[13px] leading-5 text-[var(--chat-toolbar-icon-hover)] shadow-[var(--chat-input-shadow)]">
            <Lightbulb className="size-3.5 shrink-0 text-[var(--chat-toolbar-icon)]" strokeWidth={1.9} />
            <span className="shrink-0 font-medium">Tip:</span>
            <span className="shrink-0 rounded-md bg-[var(--chat-surface-muted)] px-1.5 py-0.5 text-[12px] leading-4 text-[var(--chat-toolbar-icon)]">
              Shift + Tab
            </span>
            <button
              type="button"
              className="min-w-0 rounded-md px-0 text-left font-medium text-[var(--chat-toolbar-icon-hover)] underline-offset-4 transition-colors hover:text-[var(--chat-input-send-bg-hover)] hover:underline"
              onClick={handlePlanPromptToggle}
            >
              <span className="truncate">to use Plan Mode</span>
            </button>
            <button
              type="button"
              className="-mr-1 flex size-6 shrink-0 items-center justify-center rounded-full text-[var(--chat-toolbar-icon)] transition-colors hover:bg-[var(--chat-surface-muted)] hover:text-[var(--chat-toolbar-icon-hover)]"
              onClick={() => setDismissedPlanPromptValue(trimmedValue)}
              aria-label="Dismiss plan suggestion"
            >
              <X className="size-3.5" />
            </button>
          </div>
        </div>
      ) : null}

      <div data-chat-input-shell-anchor="" className="relative w-full">
        <div aria-hidden="true" data-chat-input-backing="" className="pointer-events-none absolute" />
        <div
          ref={containerRef}
          data-chat-input-shell=""
          className={cn(
            'pointer-events-auto relative z-30 mt-0 w-full self-start transition-colors',
            containerClasses,
            isDragOver && 'border-[rgb(96_165_250)] dark:border-[rgb(96_165_250)]',
            shellClassName,
          )}
          data-chat-input-drop-active={isDragOver ? 'true' : undefined}
        >
          <div className="flex flex-col">
            <div className="flex flex-col gap-1">
            {attachmentItems.length > 0 ? (
              <div className="-mx-1 flex flex-row items-start gap-2 overflow-x-auto overflow-y-visible rounded-t-2xl px-1 pb-2 pt-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {attachmentItems.map((attachmentItem) => {
                  const removeHandler = attachmentFeature?.onRemove
                    ? () => { attachmentFeature.onRemove?.(attachmentItem.id) }
                    : undefined

                  if (attachmentItem.kind === 'page') {
                    return (
                      <PageReferenceCard
                        key={attachmentItem.id}
                        title={attachmentItem.title ?? 'Page'}
                        subtitle={attachmentItem.subtitle}
                        icon={attachmentItem.icon}
                        elevation="none"
                        onRemove={removeHandler}
                      />
                    )
                  }

                  if (attachmentItem.kind === 'quote') {
                    return (
                      <QuoteReferenceCard
                        key={attachmentItem.id}
                        text={attachmentItem.title ?? ''}
                        onRemove={removeHandler}
                      />
                    )
                  }

                  if (attachmentItem.kind === 'file') {
                    const actionHandler = attachmentItem.actionLabel && attachmentFeature?.onOpen
                      ? () => { attachmentFeature.onOpen?.(attachmentItem.id) }
                      : undefined
                    return (
                      <FileAttachmentCard
                        key={attachmentItem.id}
                        title={attachmentItem.title ?? attachmentItem.alt ?? 'File'}
                        subtitle={attachmentItem.subtitle}
                        actionLabel={attachmentItem.actionLabel}
                        onAction={actionHandler}
                        icon={attachmentItem.icon}
                        warningText={attachmentItem.warningText}
                        onRemove={removeHandler}
                      />
                    )
                  }

                  return (
                    <ImagePreviewCard
                      key={attachmentItem.id}
                      src={attachmentItem.previewUrl ?? ''}
                      alt={attachmentItem.alt}
                      mediaKind={attachmentItem.kind === 'video' ? 'video' : 'image'}
                      mediaSrc={attachmentItem.mediaUrl}
                      warningText={attachmentItem.warningText}
                      onRemove={removeHandler}
                    />
                  )
                })}
              </div>
            ) : null}

            {/* TipTap mounts after the first commit. Reserve its empty 22.5px
                text line + 20px vertical padding immediately, so measuring the
                floating composer cannot move an already painted transcript. */}
            <div data-chat-composer-editor-row="true" data-chat-composer-focus-hint-visible={showFocusHint || undefined} className="relative min-h-[42.5px]">
              {showFocusHint ? (
                <div
                  aria-hidden="true"
                  data-chat-composer-focus-hint=""
                  className="pointer-events-none absolute right-1 top-2.5 z-10 select-none whitespace-nowrap text-[11px] leading-4 text-[var(--chat-input-placeholder)]"
                >
                  {focusHint}
                </div>
              ) : null}
              <TipTapEditor
                value={value}
                onChange={onChange}
                onContentChange={handleEditorContentChange}
                onLongTextPaste={editor?.onLongTextPaste}
                placeholder={placeholder}
                disabled={disabled}
                onKeyDown={handleEditorKeyDown}
                editorRef={editorRef}
                workspacePath={editor?.workspacePath}
                onEditorReady={(nextEditor) => {
                  editorRef.current = nextEditor
                  return editor?.onEditorReady?.(editorRef)
                }}
                htmlValue={editor?.htmlValue}
                onFocus={() => {
                  setIsEditorFocused(true)
                  editor?.onFocus?.()
                }}
                onBlur={() => {
                  setIsEditorFocused(false)
                  editor?.onBlur?.()
                }}
                readOnlyMaxHeight={editor?.readOnlyMaxHeight}
                extensions={editor?.extensions}
              />
            </div>
          </div>

          <div className={`overflow-visible transition-all duration-[var(--interaction-duration,80ms)] ease-in-out ${minimal && !value && !hasAttachments ? 'mt-0 max-h-0 opacity-0' : 'mt-1.5 max-h-10 opacity-100'}`}>
            <div className="chat-input-toolbar flex items-center justify-between gap-3 px-0.5">
              <div className="chat-input-toolbar-leading flex min-w-0 items-center gap-2">
                {renderToolbarAction(attachmentFeature?.imagePicker)}
                {projectContextFeature?.item ? (
                  <div
                    className="flex h-8 min-w-0 max-w-[220px] items-center gap-0.5 rounded-md border border-[var(--chat-input-border)] bg-[var(--chat-surface-muted)] px-2 text-[13px] text-[var(--chat-toolbar-icon-hover)]"
                    title={projectContextFeature.item.path}
                  >
                    <ChatPathIcon path={projectContextFeature.item.path} kind="folder" className="size-3.5" />
                    <span className="truncate">{projectContextFeature.item.label}</span>
                    {!projectContextFeature.item.locked && projectContextFeature.onRemove ? (
                      <button
                        type="button"
                        className="-mr-1 flex size-5 shrink-0 items-center justify-center rounded text-[var(--chat-toolbar-icon)] hover:text-[var(--chat-toolbar-icon-hover)]"
                        onClick={projectContextFeature.onRemove}
                        aria-label="Clear project context"
                        title="Clear project"
                      >
                        <X className="size-3" />
                      </button>
                    ) : null}
                  </div>
                ) : projectContextFeature?.picker ? (
                  <div className="-ml-1 shrink-0">
                    {renderToolbarAction(projectContextFeature.picker)}
                  </div>
                ) : null}

                {permissionFeature ? (
                  <div className="-ml-1 min-w-0 shrink-0">
                    <PermissionSelector
                      value={permissionValue}
                      options={permissionFeature.options}
                      disabled={disabled || permissionFeature.disabled}
                      hideText={permissionFeature.hideText ?? hideAgentText}
                      hideChevron
                      revealTextOnHover={permissionFeature.revealTextOnHover}
                      shortText={permissionFeature.shortText ?? shortProviderText}
                      openDirection={permissionFeature.openDirection}
                      isActive={permissionFeature.isActive}
                      onActivate={permissionFeature.onActivate}
                      onChange={handlePermissionChange}
                    />
                  </div>
                ) : null}

                {providerFeature && (providerPresentation !== 'plan-toggle' || showPlanToggle) ? (
                  <div className="shrink-0">
                    {providerPresentation === 'plan-toggle' ? (
                      <PlanModeToggle
                        active={showPlanToggle}
                        disabled={disabled || !canTogglePlanMode}
                        icon={planProviderOption?.icon}
                        onFocus={providerFeature.onActivate}
                        onToggle={handlePlanModeToggle}
                      />
                    ) : (
                      <ProviderSelector
                        value={providerValue}
                        options={providerOptions}
                        connectionStatus={providerFeature.connectionStatus}
                        onBeforeOpen={providerFeature.onBeforeOpen}
                        onOpenSettings={providerFeature.onOpenSettings}
                        settingsLabel={providerFeature.settingsLabel}
                        disabled={disabled}
                        hideText={providerFeature.hideText ?? hideAgentText}
                        shortText={providerFeature.shortText ?? shortProviderText}
                        openDirection={providerFeature.openDirection}
                        isActive={providerFeature.isActive}
                        onActivate={providerFeature.onActivate}
                        enableShortcut={providerFeature.enableShortcut ?? false}
                        onChange={handleProviderChange}
                      />
                    )}
                  </div>
                ) : null}

              </div>

              <div data-chat-runtime-effort={groupedModelPicker && intelligenceFeature && intelligenceFeature.options.filter((option) => !option.disabled).length > 1 ? 'true' : undefined} className="chat-input-toolbar-trailing flex min-w-0 items-center justify-end gap-1">
                {renderToolbarAction(
                  actions?.elementPicker
                    ? { ...actions.elementPicker, hidden: actions.elementPicker.hidden ?? hideElementPicker }
                    : undefined,
                )}
                {renderToolbarAction(
                  actions?.consoleLogs
                    ? { ...actions.consoleLogs, hidden: actions.consoleLogs.hidden ?? hideConsoleLogs }
                    : undefined,
                )}
                {renderToolbarAction(
                  actions?.screenshot
                    ? { ...actions.screenshot, hidden: actions.screenshot.hidden ?? hideScreenshot }
                    : undefined,
                )}
                {runtimeControls}
                <Button
                  size="icon"
                  className="chat-input-send size-8 shrink-0 rounded-full bg-[var(--chat-input-send-bg)] text-[var(--chat-input-send-fg)] hover:bg-[var(--chat-input-send-bg-hover)] transition-none"
                  disabled={actionDisabled}
                  onClick={handleActionClick}
                  aria-label={actionLabel}
                  title={actionHint}
                >
                  {actionIsRunning ? (
                    <span aria-hidden="true" className="block size-2.5 shrink-0 rounded-[2px] bg-current" />
                  ) : (
                    <ArrowUp className="size-5 stroke-[1.8]" />
                  )}
                </Button>
              </div>
            </div>
            </div>
          </div>
          </div>
        </div>
      </div>
  )
}
