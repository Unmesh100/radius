import type { Worker } from 'node:worker_threads'
import type { ChatStorage, ChatStorageReply, ChatStorageRequest } from './chat-storage-contracts'

type WorkerPort = Pick<Worker, 'on' | 'postMessage' | 'terminate'>

/** Lazy, ordered RPC. Failed writes are never automatically retried. */
export function createChatStorageClient(spawn: () => WorkerPort, timeoutMs = 60_000) {
  let worker: WorkerPort | undefined
  let failure: Error | undefined
  let closing = false
  let closed: Promise<void> | undefined
  let id = 0
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>()
  const fail = (error: Error) => {
    failure ??= error
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(failure) }
    pending.clear()
  }
  const dispatch = (method: ChatStorageRequest['method'], args: unknown[]): Promise<unknown> => {
    if (failure) return Promise.reject(failure)
    if (closing && method !== 'close') return Promise.reject(Error('Chat storage is closing'))
    try {
      if (!worker) {
        worker = spawn()
        worker.on('message', (reply: ChatStorageReply) => {
          const request = pending.get(reply.id)
          if (!request) return
          clearTimeout(request.timer)
          pending.delete(reply.id)
          if (reply.ok) request.resolve(reply.value)
          else request.reject(Error(reply.error))
        })
        worker.on('error', error => fail(error instanceof Error ? error : Error(String(error))))
        worker.on('exit', () => {
          if (!closing || pending.size) fail(Error('Chat storage worker exited before completing its requests'))
        })
      }
    } catch (error) { fail(error instanceof Error ? error : Error(String(error))); return Promise.reject(failure) }
    const currentWorker = worker
    const requestId = ++id
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        fail(Error('Chat storage timed out; a pending write may have committed. It was not retried.'))
        void worker?.terminate().catch(() => {})
      }, timeoutMs)
      pending.set(requestId, { resolve, reject, timer })
      try { currentWorker.postMessage({ id: requestId, method, args } satisfies ChatStorageRequest) }
      catch (error) {
        clearTimeout(timer)
        pending.delete(requestId)
        reject(error)
      }
    })
  }
  // This is the typed boundary to our own worker protocol, not a renderer API.
  const call = <K extends keyof ChatStorage>(method: K, ...args: Parameters<ChatStorage[K]>) =>
    dispatch(method, args) as Promise<Awaited<ReturnType<ChatStorage[K]>>>
  const service: ChatStorage = {
    loadHistory: request => call('loadHistory', request),
    saveHistory: request => call('saveHistory', request),
    upsertConversations: request => call('upsertConversations', request),
    lookupConversation: id => call('lookupConversation', id),
    listRecent: limit => call('listRecent', limit),
    loadVisualization: identity => call('loadVisualization', identity),
    saveVisualization: request => call('saveVisualization', request),
    inspectorWorkDirectories: id => call('inspectorWorkDirectories', id),
    readInspectorChanges: (...args) => call('readInspectorChanges', ...args),
    readInspectorState: id => call('readInspectorState', id),
    saveInspectorSnapshot: (...args) => call('saveInspectorSnapshot', ...args),
    setInspectorPreferences: (...args) => call('setInspectorPreferences', ...args),
    deleteInspectorAttachments: id => call('deleteInspectorAttachments', id),
  }
  return {
    service,
    close(): Promise<void> {
      if (closed) return closed
      closing = true
      // An unused service has nothing to drain and must not spawn at quit.
      closed = worker ? dispatch('close', []).then(() => undefined) : Promise.resolve()
      return closed
    },
  }
}
