import * as React from 'react'
import type { ChatInspectorApi, ChatInspectorRequest, ChatInspectorSnapshot, InspectorReviewSelection } from '@shared/chat/inspector'

export const readHostChatInspector: ChatInspectorApi = request => window.browserShell.chatInspector(request)
export interface InspectorClientState { snapshot: ChatInspectorSnapshot | null; error: string | null; loading: boolean }
const EMPTY: InspectorClientState = { snapshot: null, error: null, loading: false }
type Entry = { conversationId: string; state: InspectorClientState; listeners: Set<() => void>; pending?: Promise<void>; refresh?: () => Promise<void>; timer?: ReturnType<typeof setTimeout>; releaseFocus?: () => void }
const clients = new WeakMap<ChatInspectorApi, Map<string, Entry>>()

/**
 * Re-read a chat in every client that is showing it. The panel and the sidebar
 * badges key their clients differently (the panel knows the workspace path),
 * and a chat page reaches the host through its own client, so a change made in
 * one place is otherwise unseen by the others until their next poll.
 */
export function refreshChatInspector(api: ChatInspectorApi, conversationId: string, except?: object): void {
  for (const entry of clients.get(api)?.values() ?? []) {
    if (entry === except || entry.conversationId !== conversationId || !entry.listeners.size) continue
    // A read already under way may have been answered before the change.
    void Promise.resolve(entry.pending).then(() => entry.refresh?.())
  }
}

export function inspectorClient(api: ChatInspectorApi, conversationId: string, workspacePath?: string | null, review?: InspectorReviewSelection) {
  let entries = clients.get(api)
  if (!entries) { entries = new Map(); clients.set(api, entries) }
  const key = JSON.stringify([conversationId, workspacePath ?? null, review ?? null])
  let entry = entries.get(key)
  if (!entry) {
    // Keep idle entries briefly in this bounded registry. StrictMode resubscribes
    // the same memoized client; deleting it on cleanup would split one chat into
    // two independent stores when another surface subsequently subscribes.
    if (entries.size >= 128) {
      const idle = [...entries].find(([, value]) => !value.listeners.size && !value.pending)
      if (idle) entries.delete(idle[0])
    }
    entry = { conversationId, state: EMPTY, listeners: new Set() }; entries.set(key, entry)
  }
  const current = entry
  const publish = (state: InspectorClientState) => { current.state = state; current.listeners.forEach(listener => listener()) }
  const refresh = (force = false): Promise<void> => {
    if (current.pending) return current.pending
    publish({ ...current.state, loading: true })
    current.pending = api({ action: 'get', identityOnly: true, conversationId, workspacePath, review, refresh: force }).then(snapshot => {
      publish({ snapshot, error: null, loading: false })
    }).catch(error => {
      const snapshot = current.state.snapshot
      publish({
        snapshot: snapshot ? {
          ...snapshot,
          pullRequests: snapshot.pullRequests.map(pr => ({ ...pr, stale: true })),
          discoveredPullRequests: snapshot.discoveredPullRequests?.map(pr => ({ ...pr, stale: true })),
        } : null,
        loading: false,
        error: error instanceof Error ? error.message : 'Could not load chat details.',
      })
    })
      .finally(() => { current.pending = undefined })
    return current.pending
  }
  current.refresh = refresh
  return {
    getSnapshot: () => current.state,
    refresh,
    subscribe(listener: () => void) {
      current.listeners.add(listener)
      if (current.listeners.size === 1) {
        let stopped = false
        const tick = async () => {
          if (!document.hidden) await refresh()
          if (!stopped && current.listeners.size) current.timer = setTimeout(() => { void tick() }, 15_000)
        }
        const focused = () => { if (!document.hidden) void refresh() }
        window.addEventListener('focus', focused)
        document.addEventListener('visibilitychange', focused)
        current.releaseFocus = () => { stopped = true; window.removeEventListener('focus', focused); document.removeEventListener('visibilitychange', focused) }
        void tick()
      }
      return () => {
        current.listeners.delete(listener)
        if (!current.listeners.size) { clearTimeout(current.timer); current.releaseFocus?.() }
      }
    },
    openWorktree(key: string) {
      return api({ action: 'open-worktree', conversationId, workspacePath, key })
    },
    async mutate(action: Omit<Extract<ChatInspectorRequest, { action: 'attach' }>, 'conversationId'> | Omit<Extract<ChatInspectorRequest, { action: 'detach' }>, 'conversationId'> | Omit<Extract<ChatInspectorRequest, { action: 'primary' }>, 'conversationId'>) {
      // Drain reads first so a stale response cannot resurrect a removed attachment.
      await current.pending
      const snapshot = await api({ ...action, identityOnly: true, conversationId, workspacePath, review })
      publish({ snapshot, loading: false, error: null })
      refreshChatInspector(api, conversationId, current)
    },
  }
}

export function useChatInspector(api: ChatInspectorApi, conversationId: string, workspacePath?: string | null, review?: InspectorReviewSelection) {
  const client = React.useMemo(() => inspectorClient(api, conversationId, workspacePath, review), [api, conversationId, workspacePath, review])
  return { ...React.useSyncExternalStore(client.subscribe, client.getSnapshot, client.getSnapshot), client }
}
