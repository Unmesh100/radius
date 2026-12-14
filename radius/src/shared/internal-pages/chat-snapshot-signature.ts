import type { ChatPageSnapshot } from './contracts/chat'

type Field = string | number | boolean | null | undefined | symbol
interface MessageSource {
  revision: number
  previous?: number
  start: number
  confirmed: number
  // Only a pending steer has a projection, cached until its inputs change.
  projection?: readonly unknown[]
}

export interface ChatSnapshotSignature {
  source?: MessageSource
  fields: readonly Field[]
  messages: readonly Field[]
  unchangedMessageCount: number
}

function sameFields(left: readonly Field[], right: readonly Field[]): boolean {
  return left === right || (left.length === right.length && left.every((value, index) => value === right[index]))
}

export function sameChatSnapshot(previous: ChatSnapshotSignature | undefined, next: ChatSnapshotSignature): boolean {
  return !!previous && previous.source?.projection === next.source?.projection
    && sameFields(previous.fields, next.fields) && sameFields(previous.messages, next.messages)
}

const OBJECT = Symbol('object')
const ARRAY = Symbol('array')
const END = Symbol('end')
const LAYOUT = Symbol('layout')

// Compare the wire values as we walk them. Allocate a new vector only at
// the first difference. The session can edit text or attachments in place,
// so retaining the original objects would also mutate our comparison base.
function messageSignature(payload: ChatPageSnapshot, prior?: ChatSnapshotSignature, source?: MessageSource) {
  const binding = [
    payload.route.chatId, payload.conversation?.scopeId, payload.context?.identity?.scopeId,
    payload.context?.identity?.sessionId, payload.presentation?.surfaceId,
  ]
  // Only the session writer can vouch for an unchanged prefix. Revisions
  // never cross the wire. A missed publication or rebind forces a full replay.
  if (source) {
    const before = prior?.source
    const bound = before && binding.every((value, i) => prior.messages[i] === value)
    if (bound && before.revision === source.revision && before.projection === source.projection) {
      return { source, messages: prior.messages, unchangedMessageCount: payload.session?.messages?.length ?? 0 }
    }
    const start = bound && before.revision === source.revision ? source.confirmed
      : bound && before.revision === source.previous ? source.start : 0
    return { source, messages: [...binding, source.revision], unchangedMessageCount: start }
  }
  const previous = prior && !prior.source ? prior.messages : []
  let unchangedMessageCount = 0
  let changed: Field[] | undefined
  let index = 0
  function append(value: Field) {
    if (!changed && (index >= previous.length || previous[index] !== value)) changed = previous.slice()
    if (changed) changed[index] = value
    index++
  }
  function visit(value: unknown) {
    if (value === null || typeof value !== 'object') {
      append(value as Field)
    } else if (Array.isArray(value)) {
      append(ARRAY)
      for (const entry of value) visit(entry)
      append(END)
    } else if (value instanceof Date) {
      append(value.toJSON())
    } else {
      append(OBJECT)
      for (const key of Object.keys(value)) {
        const field = (value as Record<string, unknown>)[key]
        append(key)
        // The journal's revision covers the potentially large layout source.
        if (key === 'restoredTurnLayout' && field && typeof field === 'object'
          && 'revision' in field && typeof field.revision === 'string') {
          append(LAYOUT)
          append(field.revision)
          visit('turnId' in field ? field.turnId : undefined)
        } else visit(field)
      }
      append(END)
    }
  }
  for (const value of binding) append(value)
  // Read the fixed message and text-part fields directly. Only extensible
  // metadata and data parts need the structured walk.
  for (const message of payload.session?.messages ?? []) {
    append(message.id)
    append(message.role)
    append(message.createdAt instanceof Date ? message.createdAt.toJSON() : message.createdAt)
    append('content' in message && typeof message.content === 'string' ? message.content : undefined)
    visit(message.metadata)
    append(message.parts?.length ?? 0)
    for (const part of message.parts ?? []) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        append('text')
        append(typeof part.id === 'string' ? part.id : undefined)
        append(part.text)
      } else visit(part)
    }
    if (!changed) unchangedMessageCount++
  }
  if (changed) changed.length = index
  return {
    messages: changed ?? (index === previous.length ? previous : previous.slice(0, index)),
    unchangedMessageCount,
  }
}

export function computeChatSnapshotSignature(payload: ChatPageSnapshot, previous?: ChatSnapshotSignature, source?: MessageSource): ChatSnapshotSignature {
  const s = payload.session
  const g = payload.surface?.git
  const seed = payload.composer?.pendingSeed
  const fields: Field[] = [
    payload.route?.chatId ?? '',
    payload.route?.exists ? 1 : 0,
    payload.route?.label ?? '',
    payload.presentation?.surfaceId, payload.presentation?.surfaceKind,
    payload.presentation?.browserTabId, payload.presentation?.browserViewId,
    s?.isStreaming ? 1 : 0,
    s?.faviconStatus ?? '',
    s?.errorMessage ?? '',
    s?.activeTurnId ?? '',
    s?.activeTurnIndex ?? '',
    s?.lastTurnEnd?.ok, s?.lastTurnEnd?.message,
    payload.composer?.draft, seed?.prompt, seed?.htmlContent,
    seed?.mentionContexts?.length, seed?.imageAttachments?.length,
    payload.surface?.project?.projectPath, g?.currentBranch, g?.status, g?.branches?.length,
    payload.context?.identity?.sessionId, payload.context?.currentBrowserTab?.tabId,
    payload.runtime?.provider, payload.runtime?.model, payload.runtime?.intelligenceLevel,
    payload.runtime?.speed, payload.runtime?.agentExecutionMode, payload.runtime?.chatMode,
    payload.runtime?.permissionMode, payload.runtime?.revision,
    payload.conversation?.label, payload.conversation?.createdAt, payload.conversation?.lastUsedAt,
    payload.conversation?.lastMessageAt,
    payload.context?.openBrowserTabs?.length ?? 0,
  ]
  for (const tab of payload.context?.openBrowserTabs ?? []) {
    fields.push(tab.tabId, tab.browserTabId, tab.title, tab.url, tab.favicon)
  }
  fields.push(payload.composer?.queuedMessages?.length)
  for (const entry of payload.composer?.queuedMessages ?? []) {
    fields.push(entry.id, entry.text, entry.inputText, entry.html, entry.steerError,
      entry.steerBlockedReason, entry.imageAttachments?.length, entry.quoteAttachments?.length,
      entry.mentionContexts?.length, entry.runtime?.provider, entry.runtime?.model)
  }
  return { fields, ...messageSignature(payload, previous, source) }
}
