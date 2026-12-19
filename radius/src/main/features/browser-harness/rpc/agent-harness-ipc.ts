import { ipcMain, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { SubagentStore } from '@main/lib/chat/subagent-store.ts'

import type { RadiusAgentHostBrowserHarnessContext } from '@shared/agent-runtime/agent-host-contracts'
import {
  AGENT_HARNESS_CREATE_SESSION_CHANNEL,
  AGENT_HARNESS_RELEASE_SESSION_CHANNEL,
  AGENT_HARNESS_RECORDING_TRANSPORT_CHANNEL,
  BROWSER_HARNESS_CONVERSATION_DISPOSED_CHANNEL,
  type AgentHarnessCreateSessionRequest,
  type AgentHarnessCreateSessionResponse,
  type AgentHarnessReleaseSessionRequest,
  type AgentHarnessReleaseSessionResponse,
  type BrowserHarnessConversationDisposedEvent,
} from '@shared/browser-harness/agent-harness-contracts'

import { browserSessions } from '../session/index.ts'

import {
  createBrowserHarnessControlLease,
  releaseBrowserHarnessControlLease,
  refreshBrowserHarnessControlLease,
} from './browser-harness-control-lease.ts'
import { ensureBrowserHarnessRpcStarted } from './browser-harness-runtime'
import {
  registerBrowserHarnessTurn,
  unregisterBrowserHarnessTurn,
} from './browser-harness-turn-registry.ts'

const SYNTHETIC_LEASE_REFRESH_MS = 5_000

const syntheticLeaseRefreshTimers = new Map<string, ReturnType<typeof setInterval>>()

export function isAgentHarnessIpcEnabled(): boolean {
  return process.env.INSPECTOR_AGENT_HARNESS === '1'
}

export async function createAgentHarnessSession(
  request: AgentHarnessCreateSessionRequest = {},
  webContents?: WebContents,
): Promise<AgentHarnessCreateSessionResponse> {
  if (!isAgentHarnessIpcEnabled()) {
    return {
      ok: false,
      error: 'Radius agent harness IPC is disabled. Set INSPECTOR_AGENT_HARNESS=1 for test runs.',
    }
  }

  const requestId = request.requestId?.trim() || `agent-harness-${randomUUID()}`
  const turnId = request.turnId?.trim() || `agent-harness-turn-${randomUUID()}`
  const controlLease = createBrowserHarnessControlLease({ requestId, turnId })
  startSyntheticLeaseRefresh(controlLease)
  if (webContents && !webContents.isDestroyed()) {
    registerBrowserHarnessTurn(controlLease, webContents)
  }
  const browserHarnessRpc = await ensureBrowserHarnessRpcStarted()
  const context = normalizeHarnessContext(request.context, controlLease)

  return {
    ok: true,
    browserHarnessRpc,
    controlLease,
    context,
  }
}

export function releaseAgentHarnessSession(
  request: AgentHarnessReleaseSessionRequest = {},
): AgentHarnessReleaseSessionResponse {
  if (!isAgentHarnessIpcEnabled()) return { ok: false }
  stopSyntheticLeaseRefresh(request.controlLease)
  unregisterBrowserHarnessTurn(request.controlLease)
  releaseBrowserHarnessControlLease(request.controlLease)
  return { ok: true }
}

export function registerAgentHarnessIpcHandlers(): void {
  ipcMain.handle(AGENT_HARNESS_RECORDING_TRANSPORT_CHANNEL, () => {
    if (!isAgentHarnessIpcEnabled()) throw new Error('Recording transport is disabled.')
    return ensureBrowserHarnessRpcStarted()
  })
  ipcMain.handle(
    AGENT_HARNESS_CREATE_SESSION_CHANNEL,
    (event, request: AgentHarnessCreateSessionRequest = {}) => createAgentHarnessSession(request, event.sender),
  )
  ipcMain.handle(
    AGENT_HARNESS_RELEASE_SESSION_CHANNEL,
    (_event, request: AgentHarnessReleaseSessionRequest = {}) => releaseAgentHarnessSession(request),
  )
  ipcMain.on(
    BROWSER_HARNESS_CONVERSATION_DISPOSED_CHANNEL,
    (_event, payload: BrowserHarnessConversationDisposedEvent) => {
      if (!payload || typeof payload.conversationId !== 'string' || !payload.conversationId) return
      const reason = payload.reason === 'deleted' ? 'conversation-deleted' : 'conversation-closed'
      void browserSessions.disposeByConversation(
        typeof payload.scopeId === 'string' && payload.scopeId ? payload.scopeId : undefined,
        payload.conversationId,
        reason,
      )
      // Deleting a conversation kills its persistent Claude Code session and any
      // background tasks; merely closing the tab keeps them running.
      if (reason === 'conversation-deleted') {
        void import('@main/lib/chat/chat-inspector-service')
          .then(({ getChatInspectorService }) => getChatInspectorService().deleteConversation(payload.conversationId))
          .catch(() => {})
        try { new SubagentStore().deleteConversation(payload.conversationId) } catch { /* Best-effort disk cleanup. */ }
        void import('@main/lib/codex/command-output-store.ts')
          .then(({ CodexCommandOutputStore }) => new CodexCommandOutputStore().deleteConversation(payload.conversationId))
          .catch(() => {})
        void import('@main/lib/codex/recovery-history-store.ts')
          .then(({ CodexRecoveryHistoryStore }) => new CodexRecoveryHistoryStore().deleteConversation(payload.conversationId))
          .catch(() => {})
        void import('@main/lib/codex/recovery-images.ts')
          .then(({ CodexRecoveryImageStore }) => new CodexRecoveryImageStore().deleteConversation(payload.conversationId))
          .catch(() => {})
        void import('@main/lib/claude-code/session-runtime.ts')
          .then(({ stopClaudeCodeSessionForConversation }) =>
            stopClaudeCodeSessionForConversation(payload.conversationId, reason))
          .catch(() => {})
      }
    },
  )
}

function normalizeHarnessContext(
  context: Partial<RadiusAgentHostBrowserHarnessContext> | undefined,
  controlLease: RadiusAgentHostBrowserHarnessContext['controlLease'],
): RadiusAgentHostBrowserHarnessContext {
  const browserUrl = context?.browserUrl ?? context?.currentBrowserTab?.url ?? 'about:blank'
  return {
    identity: context?.identity ?? {
      browserTabId: 0,
      conversationId: 'agent-harness-conversation',
      sessionId: 'agent-harness-session',
      scopeId: 'agent-harness',
      persistenceRootPath: '',
    },
    currentBrowserTab: context?.currentBrowserTab,
    visibleBrowserTabs: context?.visibleBrowserTabs ?? [],
    browserViewContext: context?.browserViewContext,
    openBrowserTabs: context?.openBrowserTabs ?? [],
    browserUrl,
    controlLease,
  }
}

function startSyntheticLeaseRefresh(controlLease: RadiusAgentHostBrowserHarnessContext['controlLease']): void {
  stopSyntheticLeaseRefresh(controlLease)
  const timer = setInterval(() => {
    if (!refreshBrowserHarnessControlLease(controlLease)) {
      stopSyntheticLeaseRefresh(controlLease)
    }
  }, SYNTHETIC_LEASE_REFRESH_MS)
  timer.unref?.()
  syntheticLeaseRefreshTimers.set(syntheticLeaseKey(controlLease), timer)
}

function stopSyntheticLeaseRefresh(
  controlLease: RadiusAgentHostBrowserHarnessContext['controlLease'] | undefined,
): void {
  const key = syntheticLeaseKey(controlLease)
  if (!key) return
  const timer = syntheticLeaseRefreshTimers.get(key)
  if (timer) clearInterval(timer)
  syntheticLeaseRefreshTimers.delete(key)
}

function syntheticLeaseKey(
  controlLease: RadiusAgentHostBrowserHarnessContext['controlLease'] | undefined,
): string {
  if (!controlLease?.requestId || !controlLease.turnId) return ''
  return `${controlLease.requestId}:${controlLease.turnId}`
}
