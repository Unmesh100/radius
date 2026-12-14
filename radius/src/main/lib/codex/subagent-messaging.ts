import { childFileChanges } from '../chat/subagent-file-changes.ts'
import { createHash, randomUUID } from 'node:crypto'
import * as chatCoreModule from '@inspector/chat-core'
import * as canonicalModule from '@inspector/chat-core/agent/canonical-radius-events'
import type { RuntimeAgentCanonicalEventInput } from '../agent-runtime/extensions/types.ts'
import { cancelPermissionsForRequest, resolvePermissionReply } from '../agent-runtime/permission-router.ts'
import { SubagentStore, registerSubagentPermissionRoute, sendStoredSubagentMessage, type SubagentMessageRequest } from '../chat/subagent-store.ts'
import { CodexAppServerClient } from './app-server-client.ts'
import { readExistingSubagent, readSubagentTurns } from './subagent-tracker.ts'
import { CodexCanonicalEventNormalizer } from './codex-canonical-events.ts'
import { handleApprovalRequest, handleCodexUserInputRequest } from './codex-bridge-runner.ts'
import { CODEX_MCP_ELICITATION_METHOD, handleCodexMcpApprovalRequest } from './mcp-approvals.ts'
import { buildCodexAppServerEnv } from './user-config.ts'

const { RadiusAgentEventReducer } = (Reflect.get(chatCoreModule, 'default') ?? chatCoreModule) as typeof chatCoreModule
const { createCanonicalRadiusAgentEvent } = (Reflect.get(canonicalModule, 'default') ?? canonicalModule) as typeof canonicalModule
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {}
export type ChildCodexClient = Pick<CodexAppServerClient, 'initialize' | 'request' | 'close' | 'on' | 'onServerRequest'>

export function codexSubagentMessagingCapability(store: SubagentStore, conversationId: string, parentId: string | null) {
  const context = store.readCodexContext(conversationId)
  const reason = !context || context.parentThreadId !== parentId ? 'Send a message in the parent chat to reconnect its native Codex session first.'
    : context.remote ? 'Messaging children on another Mac is not supported yet.'
    : context.configMode === 'radius-api-key' ? 'Child messaging for Radius-managed API keys is not supported yet; use native Codex configuration.' : undefined
  return reason ? { supported: false, reason } : { supported: true }
}

export async function sendCodexSubagentMessage(request: SubagentMessageRequest, parentId: string | null,
  store = new SubagentStore(), createClient: (options: ConstructorParameters<typeof CodexAppServerClient>[0]) => ChildCodexClient = options => new CodexAppServerClient(options),
  timing = { timeoutMs: 5 * 60_000, receiptAttempts: 40, receiptPollMs: 250 }) {
  return sendStoredSubagentMessage(request, store, async run => {
    const capability = codexSubagentMessagingCapability(store, request.conversationId, parentId)
    if (!capability.supported || !parentId) throw new Error(capability.reason)
    const context = store.readCodexContext(request.conversationId)
    if (!context || context.parentThreadId !== parentId) throw new Error('The native Codex session changed before this child could start.')
    const client = createClient({ cwd: context.cwd, env: buildCodexAppServerEnv({ cwd: context.cwd, env: { ...process.env, CODEX_HOME: context.homePath } }) })
    const requestId = `codex-child-message-${randomUUID()}`
    const nativeId = `radius-child-${createHash('sha256').update(request.clientMessageId).digest('hex')}`
    const normalizer = new CodexCanonicalEventNormalizer(requestId)
    const reducer = new RadiusAgentEventReducer()
    const priorRuns = run.detail.runs
    const pendingPermissions = new Map<string, RuntimeAgentCanonicalEventInput>()
    let seq = 0
    let childCwd: string | undefined
    let turnId: string | undefined
    let finished = false
    let timedOut = false
    let resolveDone!: () => void
    let rejectDone!: (error: Error) => void
    const done = new Promise<void>((resolve, reject) => { resolveDone = resolve; rejectDone = reject })
    void done.catch(() => {})
    const interrupt = async () => {
      if (turnId && !finished) await client.request('turn/interrupt', { threadId: request.threadId, turnId }, { timeoutMs: 3000, closeOnTimeout: false }).catch(() => {})
    }
    const timeout = setTimeout(() => {
      timedOut = true
      rejectDone(new Error('The child follow-up exceeded its five-minute limit and was stopped.'))
      void interrupt().finally(() => client.close())
    }, timing.timeoutMs)
    timeout.unref?.()
    const emit = (events: RuntimeAgentCanonicalEventInput[]) => {
      for (const event of events) if (event.kind === 'permission.requested' && typeof event.payload?.permissionId === 'string') pendingPermissions.set(event.payload.permissionId, event)
      reducer.apply(events.map(event => createCanonicalRadiusAgentEvent({ ...event, raw: undefined,
        conversationId: request.threadId, runId: requestId, turnId: turnId ?? requestId, seq: ++seq, createdAt: Date.now(),
      })), { isStreaming: !finished })
      const { agentItems, fileChanges } = reducer.getState()
      run.detail.runs = [...priorRuns, { key: requestId, runId: requestId, turnId, turnIndex: priorRuns.length, items: agentItems, ...childFileChanges(fileChanges, childCwd) }]
      run.save()
    }
    const unregister = registerSubagentPermissionRoute(requestId, request.conversationId, payload => {
      const event = pendingPermissions.get(payload.permissionId)
      if (!event || !resolvePermissionReply(payload)) return false
      pendingPermissions.delete(payload.permissionId)
      emit([{ ...event, kind: 'permission.resolved', status: 'completed', payload: { ...event.payload, ...payload } }])
      return true
    })
    const sink = { emitCanonicalEvents: emit, end() {}, authFallback() {} }
    const scoped = (params: unknown) => {
      const p = record(params)
      if (p.threadId !== undefined && p.threadId !== request.threadId) throw new Error('Approval is not for the selected child.')
      // Native item ids need not be globally unique across clients.
      return { ...p, approvalId: `${requestId}:${p.approvalId ?? p.itemId ?? randomUUID()}` }
    }
    try {
      client.on('error', error => rejectDone(error))
      client.on('exit', () => { if (!finished) rejectDone(new Error('Codex closed before the child turn finished.')) })
      await client.initialize()
      if ((await readSubagentTurns(client, parentId, parentId)).some(turn => turn.status === 'inProgress')) throw new Error('Wait for the native parent turn to finish before sending.')
      if (!await readExistingSubagent(client, parentId, request.threadId)) throw new Error('This child does not belong to this parent conversation.')
      const reconcile = async () => {
        const turns = await readSubagentTurns(client, request.threadId, parentId)
        const index = turns.findIndex(turn => turn.items.some(item => item.type === 'userMessage' && item.clientId === nativeId
          && Array.isArray(item.content) && item.content.length === 1 && record(item.content[0]).type === 'text' && record(item.content[0]).text === request.text))
        if (index < 0) return false
        run.accept(priorRuns.length)
        return true
      }
      if (await reconcile()) return
      const resumed = await client.request<{ thread: { id: string; parentThreadId?: string; cwd?: string; turns: Array<{ status: string }> } }>('thread/resume', { threadId: request.threadId })
      if (resumed.thread.id !== request.threadId || resumed.thread.parentThreadId && resumed.thread.parentThreadId !== parentId) throw new Error('Codex resumed a different child.')
      childCwd = resumed.thread.cwd
      if (resumed.thread.turns.some(turn => turn.status === 'inProgress')) throw new Error('Wait for this child to finish before sending.')
      for (const method of ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval']) {
        client.onServerRequest(method, params => handleApprovalRequest({ method, params: scoped(params), requestId, modelId: run.detail.model ?? 'codex', sink, normalizer }))
      }
      client.onServerRequest('item/tool/requestUserInput', params => handleCodexUserInputRequest({ params: scoped(params), requestId, modelId: run.detail.model ?? 'codex', sink, normalizer }))
      client.onServerRequest(CODEX_MCP_ELICITATION_METHOD, params => handleCodexMcpApprovalRequest({ params: scoped(params), requestId, normalizer,
        emit: event => emit([event]), isCancelled: () => finished }))
      client.onServerRequest('item/tool/call', () => ({ success: false, contentItems: [{ type: 'inputText', text: 'Parent browser attachments and workspace tools are unavailable in a scoped child chat.' }] }))
      client.on('notification', message => {
        const params = record(message.params)
        if (params.threadId !== request.threadId) return
        try {
          const turn = record(params.turn)
          const incoming = typeof params.turnId === 'string' ? params.turnId : typeof turn.id === 'string' ? turn.id : undefined
          if (turnId && incoming && incoming !== turnId) return
          if (message.method === 'turn/started' && incoming) {
            turnId = incoming
            if (typeof turn.cwd === 'string') childCwd = turn.cwd
          }
          if (record(params.item).type !== 'userMessage') emit(normalizer.normalize(message))
          if (message.method === 'turn/completed') {
            finished = true
            run.detail.status = turn.status === 'failed' ? 'failed' : turn.status === 'interrupted' ? 'interrupted' : 'completed'
            run.save(); resolveDone()
          }
        } catch (error) { rejectDone(error instanceof Error ? error : new Error(String(error))) }
      })
      run.dispatch()
      const result = await client.request<{ turn: { id: string } }>('turn/start', {
        threadId: request.threadId, clientUserMessageId: nativeId, input: [{ type: 'text', text: request.text, text_elements: [] }],
      }, { timeoutMs: 30_000 })
      if (!result.turn?.id || turnId && turnId !== result.turn.id) throw new Error('Codex returned a different child turn.')
      turnId = result.turn.id
      if (!finished) { run.detail.status = 'running'; run.save() }
      // turn/start ACK alone is not a durable user-message receipt.
      for (let i = 0; i < timing.receiptAttempts; i++) {
        if (timedOut) throw new Error('The child follow-up timed out and was stopped.')
        if (await reconcile()) break
        if (i === timing.receiptAttempts - 1) throw new Error('Codex has not confirmed durable child input. Retry this same message to reconcile delivery.')
        await new Promise(resolve => setTimeout(resolve, timing.receiptPollMs))
      }
      await done
    } finally {
      clearTimeout(timeout)
      await interrupt()
      finished = true
      unregister()
      try {
        if (pendingPermissions.size) emit([...pendingPermissions.values()].map(event => ({ ...event, kind: 'permission.cancelled', status: 'cancelled' })))
      } finally {
        pendingPermissions.clear()
        cancelPermissionsForRequest(requestId)
        client.close()
      }
    }
  })
}
