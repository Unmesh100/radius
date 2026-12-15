import * as React from 'react'
import {
  UserMessage,
  MarkdownMessage,
} from '@inspector/chat-ui'
import type {
  AttachedImageLike,
  ExistingAttachmentEntry,
  UserMessageAttachmentsFeature,
} from '@inspector/chat-ui'
import type {
  ChatInputModelOption,
  ResubmitMessageRequest,
  ChatScrollableTranscriptUserMessageRenderArgs,
} from '@inspector/chat-ui'
import type { ChatAttachment } from '@inspector/contracts'

import { createBrowserShellChatInputExtensions } from '@renderer/features/chat/input/browser-shell-chat-input-extensions'
import {
  blobToDataUrl,
  getStoredImageAttachmentDataUrl,
  useBrowserShellImageAttachments,
  type BrowserShellImageAttachment,
} from '@renderer/features/chat/input/browser-shell-image-attachments'
import {
  isRuntimeProvider,
  modelsForProvider,
  providerOptionsForRuntimeCatalog,
} from '@renderer/features/chat/runtime/browser-shell-runtime-providers'

import type { ProviderConnectionStatus, UserMessageEntry } from './chat-surface.helpers'

export interface UserMessageAdapters {
  /** Map a provider id to the model options that provider exposes. */
  onProviderChange: (provider: string) => ChatInputModelOption[]
  /** Forward a re-submission payload through the page command bridge. */
  onResubmitMessage: (payload: ResubmitMessageRequest) => Promise<void>
  /** Resolve a preview URL for an attachment, with a transparent fallback. */
  resolveAttachmentUrl: (attachment: { id: string; absolutePath?: string; dataUrl?: string }) => string
}

/**
 * Module-shared TipTap extension array for the read-only user-message
 * bubble. We disable live `@`-suggestion + slash-command suggestions
 * (those are composer-only behaviours), but the mention NODE extension
 * is still registered so HTML chips like
 * `<span data-type="mention" class="mention" data-path="browser-tab"
 * data-url="…">…</span>` parse correctly into the
 * `BrowserShellMentionNode` view. Without this the bubble's TipTap
 * silently drops mention nodes and the chip flattens to its label.
 *
 * Built once at module scope (rather than per-render via `useMemo`)
 * because every bubble shares the same read-only configuration.
 */
const READ_ONLY_BUBBLE_EXTENSIONS = createBrowserShellChatInputExtensions({
  enableSlashCommands: false,
  enableBrowserTabMentions: false,
})

function toAttachedImageLike(attachment: BrowserShellImageAttachment): AttachedImageLike {
  return {
    id: attachment.id,
    ...(attachment.file ? { file: attachment.file } : {}),
    ...(attachment.previewUrl ? { previewUrl: attachment.previewUrl } : {}),
    ...(attachment.mediaUrl ? { mediaUrl: attachment.mediaUrl } : {}),
    originalName: attachment.metadata.originalName,
    attachmentKind: attachment.metadata.attachmentKind,
    status: attachment.status,
    metadata: attachment.metadata,
  }
}

async function materializeBrowserShellUserMessageAttachment(
  attachment: ExistingAttachmentEntry | AttachedImageLike,
): Promise<ChatAttachment> {
  const storedDataUrl = attachment.id
    ? await getStoredImageAttachmentDataUrl(attachment.id).catch(() => null)
    : null

  if ('file' in attachment && attachment.file) {
    const metadata = attachment.metadata
    const dataUrl = storedDataUrl
      ?? await blobToDataUrl(attachment.file, attachment.file.type || metadata?.mimeType).catch(() => null)
    return {
      ...metadata,
      id: metadata?.id ?? attachment.id,
      originalName: metadata?.originalName ?? attachment.originalName,
      attachmentKind: metadata?.attachmentKind ?? attachment.attachmentKind,
      mimeType: metadata?.mimeType ?? attachment.file.type,
      size: metadata?.size ?? attachment.file.size,
      createdAt: metadata?.createdAt ?? attachment.file.lastModified,
      ...(dataUrl ? { dataUrl } : {}),
    }
  }

  const existingDataUrl = 'dataUrl' in attachment && typeof attachment.dataUrl === 'string'
    ? attachment.dataUrl
    : undefined

  return {
    ...attachment,
    ...(existingDataUrl || storedDataUrl ? { dataUrl: existingDataUrl ?? storedDataUrl ?? undefined } : {}),
  }
}

interface BrowserShellUserMessageProps {
  entry: UserMessageEntry
  args: ChatScrollableTranscriptUserMessageRenderArgs
  runtime: { provider: string; model: string }
  modelOptions: ChatInputModelOption[]
  providerConnectionStatus: ProviderConnectionStatus
  refreshConnectionStatus: () => void
  workspacePath?: string
  adapters: UserMessageAdapters
}

/**
 * Browser-shell wrapper around the shared `<UserMessage>` so the chat
 * surface only needs to pass per-entry data + the host-level state
 * without re-deriving model options or routing the resubmit/attachment
 * adapters per render.
 *
 * Centralises the per-entry provider + initial-model-options resolution
 * (entry-recorded provider wins; falls back to the runtime selection)
 * so both the layout and tests can rely on a single source of truth.
 */
function BrowserShellUserMessageImpl({
  entry,
  args,
  runtime,
  modelOptions,
  providerConnectionStatus,
  refreshConnectionStatus,
  workspacePath,
  adapters,
}: BrowserShellUserMessageProps) {
  const runtimeProvider = isRuntimeProvider(runtime.provider)
    ? runtime.provider
    : null
  const provider = entry.providerId && isRuntimeProvider(entry.providerId)
    ? entry.providerId
    : runtimeProvider ?? runtime.provider
  const initialModelOptions = isRuntimeProvider(provider)
    ? modelsForProvider(provider)
    : modelOptions
  const providerOptions = providerOptionsForRuntimeCatalog()
  const imageAttachments = useBrowserShellImageAttachments()
  const attachmentsFeature = React.useMemo<UserMessageAttachmentsFeature>(() => ({
    attachments: imageAttachments.attachments.map(toAttachedImageLike),
    readyAttachments: imageAttachments.readyAttachments.map(toAttachedImageLike),
    hasPendingAttachments: imageAttachments.hasPendingAttachments,
    handleRemoveAttachment: imageAttachments.removeAttachment,
    clearAttachments: imageAttachments.clearAttachments,
    isDragOver: imageAttachments.isDragOver,
    handleDragEnter: imageAttachments.handleDragEnter,
    handleDragOver: imageAttachments.handleDragOver,
    handleDragLeave: imageAttachments.handleDragLeave,
    handleDrop: imageAttachments.handleDrop,
    handlePaste: imageAttachments.handlePaste,
    addFiles: imageAttachments.addFiles,
    materializeAttachment: materializeBrowserShellUserMessageAttachment,
  }), [imageAttachments])

  return (
    <UserMessage
      text={entry.htmlContent ?? entry.text ?? ''}
      contentAsHTML={Boolean(entry.htmlContent)}
      enableEditing={!entry.questionReplies}
      readOnlyContent={entry.questionReplies ? <div className="flex min-w-0 flex-col gap-3 text-[15px] leading-6" data-question-replies>
        {entry.questionReplies.map(({ questionItemId, question, answer }) => <div key={questionItemId} className="flex min-w-0 flex-col gap-1">
          <span className="truncate opacity-70" title={question}>{question}</span>
          <MarkdownMessage text={answer} />
        </div>)}
      </div> : undefined}
      messageKey={`user-${entry.key}`}
      messageIndex={args.index}
      historyIndex={entry.messageIndex}
      turnIndex={entry.turnIndex}
      attachments={entry.attachments ?? entry.imageAttachments}
      quoteAttachments={entry.quoteAttachments}
      pageReferences={entry.pageReferences ?? []}
      sentAt={entry.sentAt}
      copyText={args.copyText}
      getCopyText={args.getCopyText}
      providerOptions={providerOptions}
      modelOptions={initialModelOptions}
      defaultProvider={provider}
      defaultModel={entry.modelId ?? runtime.model}
      providerConnectionStatus={providerConnectionStatus}
      refreshConnectionStatus={refreshConnectionStatus}
      onProviderChange={adapters.onProviderChange}
      resolveAttachmentUrl={adapters.resolveAttachmentUrl}
      workspacePath={workspacePath}
      onResubmitMessage={adapters.onResubmitMessage}
      attachmentsFeature={attachmentsFeature}
      visualStyle={args.visualStyle}
      editorExtensions={READ_ONLY_BUBBLE_EXTENSIONS}
    />
  )
}

export const BrowserShellUserMessage = React.memo(
  BrowserShellUserMessageImpl,
  (prev, next) =>
    prev.entry === next.entry &&
    prev.args.index === next.args.index &&
    prev.args.isDimmed === next.args.isDimmed &&
    prev.args.dimOpacity === next.args.dimOpacity &&
    prev.args.visualStyle === next.args.visualStyle &&
    prev.runtime.provider === next.runtime.provider &&
    prev.runtime.model === next.runtime.model &&
    prev.modelOptions === next.modelOptions &&
    prev.providerConnectionStatus === next.providerConnectionStatus &&
    prev.refreshConnectionStatus === next.refreshConnectionStatus &&
    prev.workspacePath === next.workspacePath &&
    prev.adapters === next.adapters,
)
