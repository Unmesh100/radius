/**
 * Pure derivations and constants used by the chat surface.
 *
 * Lifted out of `chat-surface.tsx` so the surface component file stays
 * focused on state, handlers, and JSX wiring.
 */

import { projectTranscriptTools } from '../lib/project-transcript-tools'
import type * as React from 'react'
import * as agentErrorModule from '@inspector/chat-core/agent-error'

import { parseAsyncQuestionReplies, asyncQuestionRepliesDisplayText, type AsyncQuestionReply } from '@shared/chat/async-question-replies'

import type { ChatInputPromptHistoryEntry, PageReferenceLike } from '@inspector/chat-ui'
import type { ChatAttachment, ChatMessage, ChatQuoteAttachment } from '@inspector/contracts'
import type {
  AgentEventItem,
  AgentPlanProposal,
  AgentRunEntry,
  ExploreItem,
  InterleavedExploreItem,
  StreamingSessionLifecycle,
  ThinkingChildItem,
  ThinkingItem,
  ToolItem,
} from '@inspector/chat-core'
import type { BrowserShellAgentAuthStatuses } from '@shared/agent-auth/contracts'
import type { BrowserShellChatEndPayload } from '@shared/chat/contracts'
import { CODEX_BRIDGE_PROVIDER_ID } from '@shared/codex/codex-bridge-runtime'
import { CURSOR_AGENT_PROVIDER_ID } from '@shared/cursor/cursor-agent-runtime'

const { getAgentErrorDetails } = (Reflect.get(agentErrorModule, 'default') ?? agentErrorModule) as typeof agentErrorModule

// 1x1 transparent gif used as a fallback when an attachment preview URL
// can't be resolved (rather than rendering a broken-image icon).
export const TRANSPARENT_IMAGE_PLACEHOLDER =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='

export interface UserMessageEntry {
  key: string
  turnIndex: number
  turnId?: string
  messageIndex: number
  text: string
  questionReplies?: AsyncQuestionReply[]
  htmlContent?: string
  contentAsHTML: boolean
  delivery?: 'steer'
  providerId?: string
  modelId?: string
  sentAt?: number
  attachments?: ChatAttachment[]
  imageAttachments: ChatAttachment[]
  quoteAttachments?: ChatQuoteAttachment[]
  pageReferences?: PageReferenceLike[]
}

export interface UserMessageEntryRecord {
  message: ChatMessage
  entry: UserMessageEntry
}

export function buildChatInputPromptHistoryEntries(
  entries: readonly UserMessageEntry[],
): ChatInputPromptHistoryEntry[] {
  return entries.flatMap((entry): ChatInputPromptHistoryEntry[] => {
    const html = entry.htmlContent?.trim()
    const text = entry.contentAsHTML ? '' : entry.text.trim()
    if ((!html || html === '<p></p>') && !text) return []
    return [{
      id: entry.key,
      text,
      ...(html && html !== '<p></p>' ? { html } : {}),
    }]
  })
}

export interface ModelChangeEvent {
  key: string
  beforeUserMessageKey: string
  fromModelId: string
  toModelId: string
  fromModelLabel: string
  toModelLabel: string
}

export interface PendingPermissionSurface {
  pendingPermissionItem: ToolItem | null
  transcriptAgentRuns: AgentRunEntry[]
}

export interface CompletedPlanSurface {
  item: ToolItem
  proposal: AgentPlanProposal
  markdown: string
  title: string
  turnIndex: number
}

type PlanDocumentPayloadShape = {
  args?: { markdown?: unknown; plan?: unknown }
  result?: { success?: { markdown?: unknown; title?: unknown } }
}

export interface CompletedPlanReplyVisibilityInput {
  isStreaming: boolean
  latestCompletedPlan: CompletedPlanSurface | null
  latestUserTurnIndex: number
  handledPlanKey: string | undefined
  lastTurnEnd?: BrowserShellChatEndPayload | null
}

/**
 * Pull the concatenated text from a message's `parts` array. Used by
 * both the user-message-entry builder and the last-user-text scan;
 * keeping it in one helper means the part-shape narrowing lives in a
 * single place.
 */
function extractTextFromParts(parts: ChatMessage['parts'] | undefined): string {
  return (parts ?? [])
    .filter(
      (part): part is { type: 'text'; text: string } =>
        (part as { type?: unknown })?.type === 'text' &&
        typeof (part as { text?: unknown })?.text === 'string',
    )
    .map((part) => part.text)
    .join('\n')
}

function getMessageHtmlContent(message: ChatMessage): string | undefined {
  return typeof message.metadata?.htmlContent === 'string'
    ? message.metadata.htmlContent
    : undefined
}

function getMessageSentAt(message: ChatMessage): number | undefined {
  const metadataCreatedAt = typeof message.metadata?.createdAt === 'number'
    ? message.metadata.createdAt
    : undefined
  const messageCreatedAt = typeof message.createdAt === 'number'
    ? message.createdAt
    : message.createdAt instanceof Date
      ? message.createdAt.getTime()
      : typeof message.createdAt === 'string'
        ? Date.parse(message.createdAt)
        : undefined
  const sentAt = metadataCreatedAt ?? (
    typeof messageCreatedAt === 'number' && Number.isFinite(messageCreatedAt)
      ? messageCreatedAt
      : undefined
  )
  return sentAt
}

function getMessageProviderId(message: ChatMessage): string | undefined {
  return typeof message.metadata?.provider === 'string'
    ? message.metadata.provider
    : undefined
}

function getMessageModelId(message: ChatMessage): string | undefined {
  return typeof message.metadata?.model === 'string'
    ? message.metadata.model
    : undefined
}

function snapshotAttachment(attachment: ChatAttachment): ChatAttachment {
  return { ...attachment }
}

function getMessageAttachments(message: ChatMessage): ChatAttachment[] {
  const metadata = message.metadata as (ChatMessage['metadata'] & { attachments?: ChatAttachment[] }) | undefined
  return (metadata?.attachments ?? message.metadata?.imageAttachments ?? []).map(snapshotAttachment)
}

function getMessageImageAttachments(message: ChatMessage): ChatAttachment[] {
  return getMessageAttachments(message)
}

function getMessageQuoteAttachments(message: ChatMessage): ChatQuoteAttachment[] {
  const attachments = message.metadata?.quoteAttachments
  if (!Array.isArray(attachments)) return []
  return attachments.flatMap((attachment): ChatQuoteAttachment[] => {
    if (!attachment || typeof attachment !== 'object') return []
    const record = attachment as Partial<ChatQuoteAttachment>
    return typeof record.id === 'string' && typeof record.text === 'string'
      ? [{ id: record.id, text: record.text }]
      : []
  })
}

function getMessageDisplayText(message: ChatMessage, quotes: readonly ChatQuoteAttachment[]): string {
  const htmlContent = getMessageHtmlContent(message)
  if (htmlContent) return htmlContent

  let text = extractTextFromParts(message.parts)
  const questionReplies = parseAsyncQuestionReplies(text)
  if (questionReplies) return asyncQuestionRepliesDisplayText(questionReplies)
  for (const quote of quotes) {
    text = text.replace(
      `<selected_text_context>\n${quote.text}\n</selected_text_context>`,
      '',
    )
  }
  return text.trim() || (quotes.length > 0 ? 'Selected text' : '')
}

function snapshotPageReference(reference: PageReferenceLike): PageReferenceLike {
  return { ...reference }
}

function getMessagePageReferences(message: ChatMessage): PageReferenceLike[] {
  const references = message.metadata?.pageReferences
  if (!Array.isArray(references)) return []
  return references.flatMap((reference): PageReferenceLike[] => {
    if (!reference || typeof reference !== 'object') return []
    const record = reference as Partial<PageReferenceLike>
    if (
      typeof record.id !== 'string' ||
      typeof record.path !== 'string' ||
      typeof record.label !== 'string'
    ) {
      return []
    }
    const kind = record.kind
    return [{
      id: record.id,
      path: record.path,
      label: record.label,
      ...(kind === 'browser-tab' || kind === 'tab-group' || kind === 'all-tabs' || kind === 'web-url'
        ? { kind }
        : {}),
      ...(typeof record.tabId === 'string' ? { tabId: record.tabId } : {}),
      ...(typeof record.workspacePath === 'string' ? { workspacePath: record.workspacePath } : {}),
      ...(typeof record.favicon === 'string' ? { favicon: record.favicon } : {}),
      ...(typeof record.url === 'string' ? { url: record.url } : {}),
    }]
  })
}

function arePageReferencesEqual(
  left: readonly PageReferenceLike[],
  right: readonly PageReferenceLike[],
): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
	  return left.every((reference, index) => {
	    const other = right[index]
	    return (
	      reference.id === other.id
	      && reference.path === other.path
	      && reference.kind === other.kind
	      && reference.tabId === other.tabId
	      && reference.workspacePath === other.workspacePath
	      && reference.label === other.label
	      && reference.favicon === other.favicon
	      && reference.url === other.url
    )
  })
}

function areImageAttachmentsEqual(
  left: readonly ChatAttachment[],
  right: readonly ChatAttachment[],
): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  return left.every((attachment, index) => {
    const other = right[index]
    return (
      attachment.id === other.id
      && attachment.absolutePath === other.absolutePath
      && attachment.relativePath === other.relativePath
      && attachment.materializedPath === other.materializedPath
      && attachment.originalName === other.originalName
      && attachment.attachmentKind === other.attachmentKind
      && attachment.mimeType === other.mimeType
      && attachment.size === other.size
      && attachment.createdAt === other.createdAt
      && attachment.dataUrl === other.dataUrl
    )
  })
}

function areQuoteAttachmentsEqual(
  left: readonly ChatQuoteAttachment[],
  right: readonly ChatQuoteAttachment[],
): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  return left.every((attachment, index) => (
    attachment.id === right[index]?.id && attachment.text === right[index]?.text
  ))
}

function shouldReuseUserMessageEntry(
  message: ChatMessage,
  previousEntry: UserMessageEntry,
  messageIndex: number,
  turnIndex: number,
  turnId: string | undefined,
): boolean {
  const htmlContent = getMessageHtmlContent(message)
  const delivery = isSteeringUserMessage(message) ? 'steer' : undefined
  const providerId = getMessageProviderId(message)
  const modelId = getMessageModelId(message)
  const sentAt = getMessageSentAt(message)
  const attachments = getMessageAttachments(message)
  const quoteAttachments = getMessageQuoteAttachments(message)
  const pageReferences = getMessagePageReferences(message)

  if (
    previousEntry.key !== (getClientMessageId(message) ?? message.id)
    || previousEntry.turnIndex !== turnIndex
    || previousEntry.turnId !== turnId
    || previousEntry.messageIndex !== messageIndex
    || previousEntry.htmlContent !== htmlContent
    || previousEntry.contentAsHTML !== Boolean(htmlContent)
    || previousEntry.delivery !== delivery
    || previousEntry.providerId !== providerId
    || previousEntry.modelId !== modelId
    || previousEntry.sentAt !== sentAt
    || !areImageAttachmentsEqual(previousEntry.attachments ?? previousEntry.imageAttachments, attachments)
    || !areQuoteAttachmentsEqual(previousEntry.quoteAttachments ?? [], quoteAttachments)
    || !arePageReferencesEqual(previousEntry.pageReferences ?? [], pageReferences)
  ) {
    return false
  }

  return previousEntry.text === getMessageDisplayText(message, quoteAttachments)
    && JSON.stringify(previousEntry.questionReplies) === JSON.stringify(parseAsyncQuestionReplies(extractTextFromParts(message.parts)) ?? undefined)
}

function createUserMessageEntry(
  message: ChatMessage,
  messageIndex: number,
  turnIndex: number,
  turnId: string | undefined,
): UserMessageEntry {
  const htmlContent = getMessageHtmlContent(message)
  const attachments = getMessageAttachments(message)
  const quoteAttachments = getMessageQuoteAttachments(message)
  const text = getMessageDisplayText(message, quoteAttachments)

  return {
    // Keep the local echo's React identity when the host accepts the message.
    // A new key remounts the row and replays its entrance animation.
    key: getClientMessageId(message) ?? message.id,
    turnIndex,
    ...(turnId ? { turnId } : {}),
    messageIndex,
    text: htmlContent ?? text,
    questionReplies: parseAsyncQuestionReplies(extractTextFromParts(message.parts)) ?? undefined,
    htmlContent,
    contentAsHTML: Boolean(htmlContent),
    delivery: isSteeringUserMessage(message) ? 'steer' : undefined,
    providerId: getMessageProviderId(message),
    modelId: getMessageModelId(message),
    sentAt: getMessageSentAt(message),
    attachments,
    imageAttachments: getMessageImageAttachments(message),
    quoteAttachments,
    pageReferences: getMessagePageReferences(message).map(snapshotPageReference),
  }
}

function isSteeringUserMessage(message: ChatMessage): boolean {
  return message.metadata?.delivery === 'steer'
}

function getClientMessageId(message: ChatMessage): string | undefined {
  const clientMessageId = message.metadata?.clientMessageId
  return typeof clientMessageId === 'string' && clientMessageId.length > 0
    ? clientMessageId
    : undefined
}

function getMessageActiveTurnIndex(message: ChatMessage): number | undefined {
  const value = (message.metadata as { activeTurnIndex?: unknown } | undefined)?.activeTurnIndex
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : undefined
}

function getMessageTurnId(message: ChatMessage): string | undefined {
  const turnId = (message.metadata as { turnId?: unknown } | undefined)?.turnId
  return typeof turnId === 'string' && turnId.length > 0 ? turnId : undefined
}

/**
 * Authoritative turn lookups derived from the agent runs. Runs carry the host
 * `turnId` and a reconciled `turnIndex` — and that `turnIndex` IS the non-steer
 * user ordinal (the turn store stamps it from `getActiveUserTurnIndex`). So a
 * non-steer user message's ordinal already lands in the runs' index space, and
 * a steer message resolves to its run via the turnId stamped at injection. This
 * replaces counting non-steer messages with a `turnIndex - 1` steer hack, which
 * desynced from the runs whenever steering injected messages mid-turn.
 */
interface TurnOrder {
  /** turnId → turnIndex for runs that carry a turnId. */
  turnIndexByTurnId: Map<string, number>
  /** turnIndex → turnId (first run seen for that turnIndex). */
  turnIdByTurnIndex: Map<number, string>
}

type RunTurn = Pick<AgentRunEntry, 'turnIndex' | 'turnId'>

function buildTurnOrder(agentRuns: readonly RunTurn[]): TurnOrder {
  const turnIndexByTurnId = new Map<string, number>()
  const turnIdByTurnIndex = new Map<number, string>()
  for (const run of agentRuns) {
    if (!run.turnId) continue
    if (!turnIndexByTurnId.has(run.turnId)) turnIndexByTurnId.set(run.turnId, run.turnIndex)
    if (!turnIdByTurnIndex.has(run.turnIndex)) turnIdByTurnIndex.set(run.turnIndex, run.turnId)
  }
  return { turnIndexByTurnId, turnIdByTurnIndex }
}

/**
 * Build the user-message transcript entries from the raw chat messages.
 *
 * Pure derivation extracted from the surface so it can be unit-tested
 * independently and so the surface component doesn't carry the inline
 * 45-line `useMemo`.
 */
export function buildUserMessageEntries(
  messages: readonly ChatMessage[],
  agentRuns: readonly AgentRunEntry[] = [],
): UserMessageEntry[] {
  return buildUserMessageEntryRecords(messages, [], agentRuns).map((record) => record.entry)
}

/**
 * Build user-message transcript entries while preserving entry object identity
 * for unchanged message objects. Follow-up sends append a new user message to
 * the session state; without this cache, every historical user message gets a
 * fresh entry object and the whole transcript is treated as changed.
 */
export function buildUserMessageEntryRecords(
  messages: readonly ChatMessage[],
  previousRecords: readonly UserMessageEntryRecord[] = [],
  agentRuns: readonly RunTurn[] = [],
): readonly UserMessageEntryRecord[] {
  // A streaming run usually changes only assistant items. Validate message
  // content and turn assignments as usual, but reuse the whole user list
  // until the first change so prompt history and model events stay stable.
  let records: UserMessageEntryRecord[] | undefined
  let position = 0
  const turnOrder = buildTurnOrder(agentRuns)
  // Ordinal of the next non-steer user message. The turn store stamps each
  // run's turnIndex from this same ordinal, so it lands in the runs' index
  // space directly — no positional lookup needed.
  let nonSteerCount = 0
  // turnIndex of the most recent non-steer entry — the turn a steer attaches to
  // when its stamped turnId can't be resolved (legacy/persisted steers).
  let currentTurnIndex = 0
  const seenSteeringClientMessageIds = new Set<string>()
  messages.forEach((message, messageIndex) => {
    if (message.role !== 'user') return
    const clientMessageId = getClientMessageId(message)
    const isSteer = isSteeringUserMessage(message)
    if (isSteer) {
      if (clientMessageId && seenSteeringClientMessageIds.has(clientMessageId)) return
      if (clientMessageId) seenSteeringClientMessageIds.add(clientMessageId)
    } else if (clientMessageId && seenSteeringClientMessageIds.has(clientMessageId)) {
      return
    }

    let entryTurnIndex: number
    if (isSteer) {
      // Anchor to the run named by the stamped turnId; fall back to the current
      // (most recent non-steer) turn for steers sent before turnId stamping.
      const stampedTurnId = getMessageTurnId(message)
      const resolved = stampedTurnId ? turnOrder.turnIndexByTurnId.get(stampedTurnId) : undefined
      entryTurnIndex = resolved ?? currentTurnIndex
    } else {
      // Main stamps the index it assigned onto the persisted user message.
      // Prefer it over the local ordinal so entries stay aligned with runs when
      // agent-initiated turns took indexes the renderer never counted.
      const stamped = getMessageActiveTurnIndex(message)
      entryTurnIndex = stamped ?? nonSteerCount
      currentTurnIndex = entryTurnIndex
      nonSteerCount = entryTurnIndex + 1
    }
    const entryTurnId =
      getMessageTurnId(message) ?? turnOrder.turnIdByTurnIndex.get(entryTurnIndex)

    const previous = previousRecords[position]
    if (previous?.message === message &&
        shouldReuseUserMessageEntry(message, previous.entry, messageIndex, entryTurnIndex, entryTurnId)) {
      records?.push(previous)
    } else {
      records ??= previousRecords.slice(0, position)
      records.push({ message, entry: createUserMessageEntry(message, messageIndex, entryTurnIndex, entryTurnId) })
    }
    position++
  })
  if (records) return records
  return position === previousRecords.length ? previousRecords : previousRecords.slice(0, position)
}

function defaultModelLabel(modelId: string): string {
  const modelName = modelId.split('/').pop() || modelId
  return modelName
    .split('-')
    .filter(Boolean)
    .map((part) => {
      if (/^gpt$/i.test(part)) return 'GPT'
      if (/^api$/i.test(part)) return 'API'
      return part.charAt(0).toUpperCase() + part.slice(1)
    })
    .join(' ')
}

export function buildModelChangeEvents(
  entries: readonly UserMessageEntry[],
  resolveModelLabel: (modelId: string) => string = defaultModelLabel,
): ModelChangeEvent[] {
  const events: ModelChangeEvent[] = []
  let previousModelId: string | undefined

  for (const entry of entries) {
    if (entry.delivery === 'steer') continue
    const modelId = entry.modelId?.trim()
    if (!modelId) continue
    if (previousModelId && previousModelId !== modelId) {
      events.push({
        key: `model-change-${entry.key}`,
        beforeUserMessageKey: entry.key,
        fromModelId: previousModelId,
        toModelId: modelId,
        fromModelLabel: resolveModelLabel(previousModelId),
        toModelLabel: resolveModelLabel(modelId),
      })
    }
    previousModelId = modelId
  }

  return events
}

export type ProviderConnectionStatus = Record<string, boolean>

/**
 * Map the agent auth statuses payload to the connection-status shape that
 * the shared `ChatInput` provider dropdown expects. Pi reflects Radius-owned
 * inference provider credentials; runtime harnesses report their own config
 * and auth readiness under their provider ids. Before the first statuses
 * payload arrives, providers read as optimistically connected — the picker
 * only greys out an explicit `false`.
 */
export function buildProviderConnectionStatus(
  statuses: BrowserShellAgentAuthStatuses | null,
): ProviderConnectionStatus {
  if (!statuses) {
    return {
      pi: true,
      [CODEX_BRIDGE_PROVIDER_ID]: true,
      [CURSOR_AGENT_PROVIDER_ID]: true,
    }
  }
  return Object.fromEntries(
    Object.entries(statuses).map(([provider, status]) => [provider, status.connected]),
  )
}

/** Preserve every agent's actual failure, including nested provider JSON. */
export function getPropagatedProviderErrorMessage(message: string | null | undefined): string | null {
  return getAgentErrorDetails(message).message
}

function findCompletedPlanInTool(item: ToolItem, turnIndex: number): CompletedPlanSurface | null {
  const proposal = item.planProposal
  // Return the newest proposal even when it is already resolved. Callers use
  // its state to close the gate; skipping it here could resurrect an older,
  // superseded proposal after journal replay.
  if (!proposal) return null
  if (item.tool?.kind !== 'plan') return null
  const payload = item.payload as PlanDocumentPayloadShape | undefined
  const rawMarkdown = payload?.result?.success?.markdown ?? payload?.args?.markdown ?? payload?.args?.plan
  const markdown = typeof rawMarkdown === 'string'
    ? rawMarkdown
    : rawMarkdown == null
      ? ''
      : String(rawMarkdown)
  if (!markdown.trim()) return null
  const rawTitle = payload?.result?.success?.title
  return {
    item,
    proposal,
    markdown: markdown.trim(),
    title: typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle : item.label || 'Plan',
    turnIndex,
  }
}

function findCompletedPlanInExplore(item: ExploreItem, turnIndex: number): CompletedPlanSurface | null {
  for (let index = item.items.length - 1; index >= 0; index--) {
    const plan = findCompletedPlanInTool(item.items[index], turnIndex)
    if (plan) return plan
  }
  return null
}

function findCompletedPlanInThinking(item: ThinkingItem, turnIndex: number): CompletedPlanSurface | null {
  const children = item.children ?? []
  for (let index = children.length - 1; index >= 0; index--) {
    const child = children[index]
    const plan = child.kind === 'tool'
      ? findCompletedPlanInTool(child, turnIndex)
      : findCompletedPlanInExplore(child, turnIndex)
    if (plan) return plan
  }
  return null
}

function findCompletedPlanInInterleaved(item: InterleavedExploreItem, turnIndex: number): CompletedPlanSurface | null {
  for (let index = item.items.length - 1; index >= 0; index--) {
    const child = item.items[index]
    if (child.kind !== 'tool') continue
    const plan = findCompletedPlanInTool(child, turnIndex)
    if (plan) return plan
  }
  return null
}

function findCompletedPlanInItem(item: AgentEventItem, turnIndex: number): CompletedPlanSurface | null {
  switch (item.kind) {
    case 'tool':
      return findCompletedPlanInTool(item, turnIndex)
    case 'explore':
      return findCompletedPlanInExplore(item, turnIndex)
    case 'thinking':
      return findCompletedPlanInThinking(item, turnIndex)
    case 'interleaved-explore':
      return findCompletedPlanInInterleaved(item, turnIndex)
    default:
      return null
  }
}

export function findLatestCompletedPlanSurface(agentRuns: readonly AgentRunEntry[]): CompletedPlanSurface | null {
  for (let runIndex = agentRuns.length - 1; runIndex >= 0; runIndex--) {
    const run = agentRuns[runIndex]
    for (let itemIndex = run.items.length - 1; itemIndex >= 0; itemIndex--) {
      const plan = findCompletedPlanInItem(run.items[itemIndex], run.turnIndex)
      if (plan) return plan
    }
  }
  return null
}

export function shouldOfferCompletedPlanReply({
  isStreaming,
  latestCompletedPlan,
  latestUserTurnIndex,
  handledPlanKey,
  lastTurnEnd,
}: CompletedPlanReplyVisibilityInput): boolean {
  if (!latestCompletedPlan) return false
  if (latestCompletedPlan.proposal.state !== 'awaiting-response') return false
  if (latestCompletedPlan.turnIndex < latestUserTurnIndex) return false
  if (latestCompletedPlan.proposal.proposalId === handledPlanKey) return false
  if (latestCompletedPlan.proposal.interaction === 'blocking-current-turn') return isStreaming
  if (isStreaming) return false
  if (lastTurnEnd && !lastTurnEnd.ok) return false
  return true
}

const ACTIVE_TOOL_STATUSES = new Set<ToolItem['status']>(['pending', 'started', 'streaming'])

function isActiveToolItem(item: ToolItem): boolean {
  return ACTIVE_TOOL_STATUSES.has(item.status) || Boolean(item.permissionRequest)
}

function hasActiveExploreItem(item: ExploreItem): boolean {
  return item.optimisticActive || item.items.some(isActiveToolItem)
}

function hasActiveThinkingChild(item: ThinkingChildItem): boolean {
  return item.kind === 'tool'
    ? isActiveToolItem(item)
    : hasActiveExploreItem(item)
}

function hasActiveInterleavedExploreItem(item: InterleavedExploreItem): boolean {
  return item.isActive || item.items.some((child) => child.kind === 'tool' && isActiveToolItem(child))
}

function hasActiveAgentItem(item: AgentEventItem): boolean {
  switch (item.kind) {
    case 'tool':
      return isActiveToolItem(item)
    case 'explore':
      return hasActiveExploreItem(item)
    case 'thinking':
      return !item.isComplete || item.children?.some(hasActiveThinkingChild) === true
    case 'interleaved-explore':
      return hasActiveInterleavedExploreItem(item)
    default:
      return false
  }
}

function isFinalAssistantItem(item: AgentEventItem): boolean {
  return item.kind === 'assistant' && item.isFinal && item.text.trim().length > 0
}

export function canSteerActiveAgentRuns(
  agentRuns: readonly AgentRunEntry[],
  activeTurnId?: string | null,
): boolean {
  // Before the new turn's first event, the transcript still ends in the
  // previous turn's final answer. Only the current turn can be settling.
  if (activeTurnId !== undefined) {
    agentRuns = activeTurnId ? agentRuns.filter((run) => run.turnId === activeTurnId) : []
  }
  if (agentRuns.length === 0) return true

  const latestTurnIndex = agentRuns.reduce(
    (latest, run) => Math.max(latest, run.turnIndex),
    Number.NEGATIVE_INFINITY,
  )
  const latestTurnRuns = agentRuns.filter((run) => run.turnIndex === latestTurnIndex)
  if (latestTurnRuns.some((run) => run.items.some(hasActiveAgentItem))) return true

  return !latestTurnRuns.some((run) => run.items.some(isFinalAssistantItem))
}

function transcriptPermissionTool(item: ToolItem): ToolItem | null {
  if (item.permissionRequest?.kind === 'question') {
    // The actionable card lives above the composer; the native request still
    // has an activity row in Working until its answer is received.
    const count = item.permissionRequest.questions?.length ?? 1
    return { ...item, permissionRequest: undefined, label: count === 1 ? 'Asking question' : 'Asking questions' }
  }
  if (item.permissionRequest || item.callId.startsWith('permission-')) return null
  return item
}

/**
 * Move pending tool approval out of the transcript event stream.
 *
 * The agent processor stores permission prompts on pending `ToolItem`s
 * because that keeps runner state provider-agnostic. Radius presents the
 * active prompt in the same anchored-above-composer slot as error/auth
 * banners, so this derivation returns both the latest pending prompt and
 * an immutable transcript view with permission cards stripped out.
 */
export function buildPendingPermissionSurface(
  agentRuns: AgentRunEntry[],
): PendingPermissionSurface {
  let pendingPermissionItem: ToolItem | null = null

  // Visit tools chronologically, including approvals nested inside thinking.
  const transcriptAgentRuns = projectTranscriptTools(agentRuns, tool => {
    if (tool.permissionRequest) pendingPermissionItem = tool
    return transcriptPermissionTool(tool)
  }, { includeThinking: true })

  return { pendingPermissionItem, transcriptAgentRuns }
}

/**
 * Walk `messages` from the end and return the concatenated text from
 * the last user-role message, or `null` if there isn't one.
 *
 * Used by the error-retry path to re-send the previous user turn
 * without depending on the original attachments / mention contexts
 * (the surface no longer holds them at retry time).
 */
export function getLastUserText(messages: readonly ChatMessage[]): { index: number; text: string } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const candidate = messages[i]
    if (candidate.role !== 'user') continue
    return { index: i, text: extractTextFromParts(candidate.parts).trim() }
  }
  return null
}

export function getLastRetryableUserMessageText(messages: readonly ChatMessage[]): { index: number; text: string } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const candidate = messages[i]
    if (candidate.role !== 'user') continue
    if (isSteeringUserMessage(candidate)) continue
    return { index: i, text: extractTextFromParts(candidate.parts).trim() }
  }
  return null
}

/**
 * The pending replacement boundary a resubmit exposes to the surface (via the
 * snapshot's `session.activeTurnIndex` fallback) before its replacement turn
 * exists in the radius turn store.
 *
 * The surface treats an index arriving without an active turn id as a
 * destructive command: prune every locally-reduced run at/after that index.
 * So this may only be non-null in the window where that command is genuinely
 * meant — a resubmit that has not started streaming yet:
 *
 * - `kind: 'send'` never qualifies: an ordinary send replaces nothing, and its
 *   lifecycle still carries the new turn's own index.
 * - Once streaming, the radius turn store publishes id+index atomically, so the
 *   fallback adds nothing — and at turn end it is actively dangerous: `endTurn`
 *   nulls the store's id while this lifecycle can still read 'streaming', and
 *   surfacing the index in that window makes the surface prune the turn that
 *   just finished (the "streamed message goes blank" bug).
 * - `phase: 'error'` keeps its index; surfacing it would prune the resting
 *   failed run (the "Failed" card).
 */
export function resolvePendingReplacementIndex(
  lifecycle: StreamingSessionLifecycle | null | undefined,
): number | null {
  if (!lifecycle || lifecycle.kind !== 'resubmit') return null
  if (lifecycle.phase !== 'preflighting' && lifecycle.phase !== 'submitted') return null
  return lifecycle.activeTurnIndex ?? null
}

/**
 * Hide runs that a streaming send/resubmit has already superseded, for the brief
 * window before the surface reducer prunes them itself.
 *
 * When a retry/resubmit starts, the host snapshot flips `isStreaming` true and
 * publishes the replacement `activeTurnIndex` synchronously, but the surface
 * reducer only prunes the stale failed run in a follow-up effect. For that one
 * render the failed run is still the last run AND `isStreaming` is true, so the
 * transcript paints it as an active "Working for 1s" block before flipping to
 * "Thinking". Dropping runs at/after the replacement boundary during render —
 * keeping only the genuinely-active turn — removes that flash deterministically.
 */
export function filterReplacedAgentRuns(
  runs: readonly AgentRunEntry[],
  options: {
    isStreaming: boolean
    activeTurnIndex: number | null | undefined
    activeTurnId: string | null | undefined
  },
): AgentRunEntry[] {
  if (!options.isStreaming) return runs as AgentRunEntry[]
  const boundary = options.activeTurnIndex
  if (boundary == null || !Number.isFinite(boundary)) return runs as AgentRunEntry[]
  const activeTurnId = options.activeTurnId ?? null
  let filtered: AgentRunEntry[] | undefined
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i]
    if (run.turnIndex >= boundary && run.turnId !== activeTurnId) {
      filtered ??= runs.slice(0, i)
    } else {
      filtered?.push(run)
    }
  }
  return filtered ?? runs as AgentRunEntry[]
}

/**
 * Error-banner retry replaces the failed root turn instead of appending a new
 * follow-up. If a failure happened after one or more mid-turn steers, anchor the
 * retry at the original non-steer user message for that turn; replaying only the
 * steer text as a brand-new turn would lose the turn context that failed.
 */
export function findErrorRetryUserMessageEntry(
  entries: readonly UserMessageEntry[],
  confirmedMessageCount = Number.POSITIVE_INFINITY,
): UserMessageEntry | null {
  const eligible = entries.filter((entry) =>
    entry.messageIndex >= 0 && entry.messageIndex < confirmedMessageCount,
  )

  for (let i = eligible.length - 1; i >= 0; i--) {
    const candidate = eligible[i]
    if (candidate.delivery !== 'steer') return candidate

    for (let j = i - 1; j >= 0; j--) {
      const sameTurn = eligible[j]
      if (sameTurn.turnIndex !== candidate.turnIndex) break
      if (sameTurn.delivery !== 'steer') return sameTurn
    }
  }

  return null
}

function isAttachmentNoteImage(attachment: {
  originalName: string
  attachmentKind?: string
  mimeType?: string
}): boolean {
  return attachment.attachmentKind === 'image'
    || attachment.mimeType?.startsWith('image/') === true
    || /\.(?:avif|bmp|gif|heic|heif|jpe?g|png|svg|webp)$/i.test(attachment.originalName)
}

/**
 * Build the trailing attachment note appended to the user's message body.
 */
export function buildAttachmentNote(attachments: Array<{
  originalName: string
  attachmentKind?: string
  mimeType?: string
}>): string {
  if (attachments.length === 0) return ''
  const noun = attachments.every(isAttachmentNoteImage) ? 'image' : 'file'
  return [
    `Attached ${noun}${attachments.length > 1 ? 's' : ''}:`,
    ...attachments.map((attachment, index) => `${index + 1}. ${attachment.originalName}`),
  ].join('\n')
}

/**
 * Build the CSS custom-property bag that paints the chat surface's
 * accent glow + send-button background. The renderer used to mint
 * these inline via a `React.useMemo` over `chatSubmitAccent`; lifting
 * it out keeps the surface component focused on JSX wiring and lets
 * the math be unit-tested without rendering React.
 *
 * The keys mirror the variables consumed by `browser-shell.css`:
 * `--chat-input-send-bg`, `--chat-input-send-bg-hover`,
 * `--chat-page-glow-primary-{start,mid}` and the `-secondary-` variants.
 * Dark surfaces intentionally keep the page background flat, so their glow
 * variables resolve to transparent while the send-button accent stays tinted.
 */
export function buildChatSurfaceAccentStyle(accent: string): React.CSSProperties {
  return {
    ['--chat-input-send-bg' as string]: accent,
    ['--chat-input-send-bg-hover' as string]: accent,
    ['--chat-user-bubble-bg' as string]: 'color-mix(in srgb, var(--chat-input-send-bg) 24%, var(--chat-canvas, #ffffff))',
    ['--chat-user-bubble-text' as string]: 'var(--theme-fg-primary)',
    ['--chat-inline-bubble-read-bg' as string]: 'var(--chat-user-bubble-bg)',
    ['--chat-inline-bubble-read-text' as string]: 'var(--chat-user-bubble-text)',
    ['--chat-page-glow-primary-start' as string]: `color-mix(in srgb, ${accent} 4%, transparent)`,
    ['--chat-page-glow-primary-mid' as string]: `color-mix(in srgb, ${accent} 1%, transparent)`,
    ['--chat-page-glow-secondary-start' as string]: `color-mix(in srgb, ${accent} 5%, transparent)`,
    ['--chat-page-glow-secondary-mid' as string]: `color-mix(in srgb, ${accent} 1%, transparent)`,
    ['--chat-page-glow-primary-start-dark' as string]: 'transparent',
    ['--chat-page-glow-primary-mid-dark' as string]: 'transparent',
    ['--chat-page-glow-secondary-start-dark' as string]: 'transparent',
    ['--chat-page-glow-secondary-mid-dark' as string]: 'transparent',
  }
}

/**
 * Human-friendly provider label for use in error / status copy.
 *
 * The classifier may report a free-form provider id (extracted from
 * `[provider:...]` prefixes); fall back to that string when it doesn't
 * match one of the known browser-shell runtime providers.
 */
export function getProviderLabel(provider: string | undefined): string | null {
  if (!provider) return null
  switch (provider) {
    case 'pi':
      return 'Inference provider'
    case 'cerebras':
      return 'Cerebras'
    case 'cursor':
      return 'Cursor'
    case 'gemini-cli':
      return 'Gemini CLI'
    case 'antigravity':
      return 'Antigravity'
    default:
      return provider
  }
}
