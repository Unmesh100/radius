import type { BrowserShellTabExtras } from '@renderer/features/tabs/state/tab-extras-store'
import type {
  BrowserShellBrowserViewContext,
  BrowserShellChatConversationTitleReplacePolicy,
  BrowserShellRuntimeSelection,
} from '@shared/chat/contracts'
import type { ConversationRuntimeStatus } from '@shared/chat/history-contracts'
import type { ProjectRecord } from '@shared/workspaces/project-record'
export type { ProjectRecord } from '@shared/workspaces/project-record'
import {
  migrateChatProjectsState,
} from '../lib/chat-project-domain.ts'


export type ConversationWorkspace =
  | { kind: 'project'; cwdPath: string; projectId: string }
  | { kind: 'scratch'; scratchId: string; cwdPath?: string; persistenceRootPath?: string }

export type BrowserShellChatConversation = {
  id: string
  label: string
  labelSource?: BrowserShellChatConversationLabelSource
  createdAt: number
  lastUsedAt: number
  lastMessageAt?: number
  inputState?: {
    inputValue: string
    inputHtmlValue?: string | undefined
  }
  projectId?: string
  workspace?: ConversationWorkspace
}

export type BrowserShellChatConversationLabelSource =
  | 'default'
  | 'seed'
  | 'radius-generated'
  | 'harness'
  | 'user'

export interface BrowserShellChatConversationLabelUpdateOptions {
  source?: BrowserShellChatConversationLabelSource
  replacePolicy?: BrowserShellChatConversationTitleReplacePolicy
}

export type BrowserShellChatTabExtras = BrowserShellTabExtras

export type EnsureConversationRequest = {
  browserTabId: number
  profileId?: string | null
  projectPath?: string | null
  projectLabel?: string | null
  workspaceKind?: BrowserShellTabExtras['workspaceKind']
  workspaceId?: string
  sourceProjectPath?: string
  browsingSessionId?: string | null
  persistenceRootPath?: string | null
  label?: string
}

export type ActiveConversationIdentity = {
  browserTabId: number
  scopeId: string
  conversation: BrowserShellChatConversation
  browserViewContext?: BrowserShellBrowserViewContext | null
}

export type ChatConversationsState = {
  projectsById: Record<string, ProjectRecord>
  conversationsByScopeId: Record<string, BrowserShellChatConversation[]>
  conversationHistoryByScopeId: Record<string, BrowserShellChatConversation[]>
  activeConversationIdByBrowserTabId: Record<number, string>
  tabExtrasById: Record<number, BrowserShellChatTabExtras>
  runtimeByConversationId: Record<string, Partial<BrowserShellRuntimeSelection>>
  runtimeStatusByConversationId: Record<string, ConversationRuntimeStatus>
  dismissedCurrentTabByConversationId: Record<string, true>
  displayedCurrentTabByConversationId: Record<string, { url: string; title: string; tabId?: string }>
}

const STORAGE_KEY = 'browser-shell.chat.host.v2'

export const MAX_OPEN_CONVERSATIONS_PER_SCOPE = 5

export function createEmptyChatConversationsState(): ChatConversationsState {
  return {
    projectsById: {},
    conversationsByScopeId: {},
    conversationHistoryByScopeId: {},
    activeConversationIdByBrowserTabId: {},
    tabExtrasById: {},
    runtimeByConversationId: {},
    runtimeStatusByConversationId: {},
    dismissedCurrentTabByConversationId: {},
    displayedCurrentTabByConversationId: {},
  }
}

function readObjectRecord<T>(value: unknown): Record<string, T> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, T>
    : {}
}

function readRuntimeSelections(value: unknown): Record<string, Partial<BrowserShellRuntimeSelection>> {
  const record = readObjectRecord<unknown>(value)
  return Object.fromEntries(
    Object.entries(record).filter((entry): entry is [string, Partial<BrowserShellRuntimeSelection>] =>
      Boolean(entry[1] && typeof entry[1] === 'object' && !Array.isArray(entry[1]))
    ),
  )
}

function readRuntimeStatuses(
  value: unknown,
  runtimeByConversationId: Record<string, Partial<BrowserShellRuntimeSelection>>,
  conversationsByScopeId: Record<string, BrowserShellChatConversation[]>,
  conversationHistoryByScopeId: Record<string, BrowserShellChatConversation[]>,
): Record<string, ConversationRuntimeStatus> {
  const record = readObjectRecord<unknown>(value)
  const statuses: Record<string, ConversationRuntimeStatus> = Object.fromEntries(
    Object.entries(record).filter(
      (entry): entry is [string, ConversationRuntimeStatus] =>
        entry[1] === 'inheriting' || entry[1] === 'conversation-scoped',
    ),
  )

  // v2 stored only the runtime patch. Preserve the old effective ownership
  // during migration: conversations that already sent a message, or that had
  // an explicit harness identity, must no longer follow future defaults.
  for (const conversations of [
    ...Object.values(conversationsByScopeId),
    ...Object.values(conversationHistoryByScopeId),
  ]) {
    for (const conversation of conversations) {
      if (conversation.lastMessageAt !== undefined && statuses[conversation.id] === undefined) {
        statuses[conversation.id] = 'conversation-scoped'
      }
    }
  }
  for (const [conversationId, runtime] of Object.entries(runtimeByConversationId)) {
    if (statuses[conversationId] !== undefined) continue
    statuses[conversationId] = runtime.provider || runtime.model
      ? 'conversation-scoped'
      : 'inheriting'
  }
  return statuses
}

function readDismissedCurrentTabState(value: unknown): Record<string, true> {
  const record = readObjectRecord<unknown>(value)
  return Object.fromEntries(
    Object.keys(record).map((key) => [key, true] as const),
  )
}

function readDisplayedCurrentTabState(value: unknown): Record<string, { url: string; title: string; tabId?: string }> {
  const record = readObjectRecord<unknown>(value)
  return Object.fromEntries(
    Object.entries(record)
      .map(([key, snapshot]) => {
        if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null
        const typed = snapshot as Record<string, unknown>
        const url = typeof typed.url === 'string' ? typed.url : ''
        const title = typeof typed.title === 'string' ? typed.title : ''
        const tabId = typeof typed.tabId === 'string' ? typed.tabId : undefined
        return url ? [key, { url, title, ...(tabId ? { tabId } : {}) }] as const : null
      })
      .filter((entry): entry is readonly [string, { url: string; title: string }] => entry !== null),
  )
}

export function generateConversationId(_browserTabId: number): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  return `chat:${random}`
}

export function loadInitialChatConversationsState(): ChatConversationsState {
  if (typeof window === 'undefined') {
    return createEmptyChatConversationsState()
  }

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return createEmptyChatConversationsState()
    }
    const parsed = JSON.parse(raw) as Partial<ChatConversationsState>
    const conversationsByScopeId =
      parsed.conversationsByScopeId && typeof parsed.conversationsByScopeId === 'object'
        ? parsed.conversationsByScopeId
        : {}
    const conversationHistoryByScopeId =
      parsed.conversationHistoryByScopeId && typeof parsed.conversationHistoryByScopeId === 'object'
        ? parsed.conversationHistoryByScopeId
        : {}
    const runtimeByConversationId = readRuntimeSelections(parsed.runtimeByConversationId)
    return migrateChatProjectsState({
      projectsById:
        parsed.projectsById && typeof parsed.projectsById === 'object'
          ? parsed.projectsById
          : {},
      conversationsByScopeId,
      conversationHistoryByScopeId,
      activeConversationIdByBrowserTabId: {},
      tabExtrasById:
        parsed.tabExtrasById && typeof parsed.tabExtrasById === 'object'
          ? Object.fromEntries(
              Object.entries(parsed.tabExtrasById)
                .map(([key, value]) => {
                  const { activeConversationId: _sessionOnlyActiveConversationId, ...rest } = value
                  return [Number(key), rest]
                })
                .filter(([key, value]) => Number.isFinite(key) && typeof value === 'object' && value !== null),
            )
          : {},
      runtimeByConversationId,
      runtimeStatusByConversationId: readRuntimeStatuses(
        parsed.runtimeStatusByConversationId,
        runtimeByConversationId,
        conversationsByScopeId,
        conversationHistoryByScopeId,
      ),
      dismissedCurrentTabByConversationId: readDismissedCurrentTabState(parsed.dismissedCurrentTabByConversationId),
      displayedCurrentTabByConversationId: readDisplayedCurrentTabState(parsed.displayedCurrentTabByConversationId),
    })
  } catch {
    return createEmptyChatConversationsState()
  }
}

export function persistChatConversationsState(state: ChatConversationsState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Persistence is best-effort; chat still works in memory.
  }
}

export function dedupeConversations(
  conversations: BrowserShellChatConversation[],
): BrowserShellChatConversation[] {
  const byId = new Map<string, BrowserShellChatConversation>()
  for (const conversation of conversations) {
    byId.set(conversation.id, { ...byId.get(conversation.id), ...conversation })
  }
  return Array.from(byId.values())
}

export function splitOpenAndHistory(conversations: BrowserShellChatConversation[]): {
  open: BrowserShellChatConversation[]
  overflow: BrowserShellChatConversation[]
} {
  const sorted = dedupeConversations(conversations)
    .slice()
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
  return {
    open: sorted.slice(0, MAX_OPEN_CONVERSATIONS_PER_SCOPE),
    overflow: sorted.slice(MAX_OPEN_CONVERSATIONS_PER_SCOPE),
  }
}
