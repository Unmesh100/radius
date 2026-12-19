import type { StreamingSessionState } from '@inspector/chat-core'
import type { ChatMessage } from '@inspector/contracts'
import { BrowserShellStreamingSessionService } from './browser-shell-streaming-session'

const EMPTY: readonly ChatMessage[] = Object.freeze([])
const keyFor = (scopeId: string, sessionId: string) => JSON.stringify([scopeId, sessionId])

/** Presentation of accepted user intent, separate from provider acknowledgement. */
export class BrowserShellPendingSteersStore {
  private readonly messages = new Map<string, readonly ChatMessage[]>()
  private readonly listeners = new Set<() => void>()
  private readonly watchers = new Map<string, () => void>()

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  getSnapshot = (scopeId: string, sessionId: string): readonly ChatMessage[] =>
    this.messages.get(keyFor(scopeId, sessionId)) ?? EMPTY

  // Both the session watcher and the page bridge reconcile the same batch.
  // Cache by pending list so dismissed steers cannot retain session histories.
  private projections = new WeakMap<readonly ChatMessage[], {
    revision: number
    remaining: readonly ChatMessage[]
    messages: ChatMessage[]
  }>()

  private reconcile(pending: readonly ChatMessage[], confirmed: ChatMessage[], change?: StreamingSessionState['messageChange']) {
    const previous = this.projections.get(pending)
    if (previous && previous.revision === change?.revision) return previous
    // The previous confirmation pass found no match before this suffix.
    const start = previous && previous.remaining.length === pending.length && previous.revision === change?.previous
      ? change.start : 0
    const ids = new Set<string>()
    for (let i = start; i < confirmed.length; i++) {
      const id = confirmed[i].metadata?.clientMessageId
      if (id !== undefined) ids.add(id)
    }
    const remaining = pending.filter(message => {
      const id = message.metadata?.clientMessageId
      return id === undefined || !ids.has(id)
    })
    const result = {
      revision: change?.revision ?? 0, remaining,
      messages: remaining.length ? confirmed.concat(remaining) : confirmed,
    }
    if (change) this.projections.set(pending, result)
    return result
  }

  project(scopeId: string, sessionId: string, confirmed: ChatMessage[], change?: StreamingSessionState['messageChange']): ChatMessage[] {
    const pending = this.getSnapshot(scopeId, sessionId)
    if (!pending.length) return confirmed
    return this.reconcile(pending, confirmed, change).messages
  }

  put(scopeId: string, sessionId: string, message: ChatMessage): void {
    const key = keyFor(scopeId, sessionId)
    const current = this.getSnapshot(scopeId, sessionId)
    const id = message.metadata?.clientMessageId
    const index = current.findIndex(entry => entry.metadata?.clientMessageId === id)
    this.set(key, index < 0 ? [...current, message] : current.map((entry, i) => i === index ? message : entry))
    if (this.watchers.has(key)) return
    const unwatch = BrowserShellStreamingSessionService.subscribe(scopeId, sessionId, state => {
      const pending = this.messages.get(key)
      if (!pending) return
      const { remaining } = this.reconcile(pending, state.messages, state.messageChange)
      if (remaining.length !== pending.length) this.set(key, remaining)
    })
    // subscribe may synchronously reconcile a message already in the transcript.
    if (this.messages.has(key)) this.watchers.set(key, unwatch)
    else unwatch()
  }

  remove(scopeId: string, sessionId: string, clientMessageId: string): void {
    const current = this.getSnapshot(scopeId, sessionId)
    const remaining = current.filter(message => message.metadata?.clientMessageId !== clientMessageId)
    if (remaining.length !== current.length) this.set(keyFor(scopeId, sessionId), remaining)
  }

  private set(key: string, messages: readonly ChatMessage[]): void {
    if (messages.length) this.messages.set(key, messages)
    else {
      this.messages.delete(key)
      this.watchers.get(key)?.()
      this.watchers.delete(key)
    }
    for (const listener of this.listeners) listener()
  }
}

export const browserShellPendingSteersStore = new BrowserShellPendingSteersStore()
