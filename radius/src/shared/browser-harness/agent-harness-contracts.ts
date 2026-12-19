import type {
  RadiusAgentHostBrowserHarnessContext,
  RadiusAgentHostBrowserHarnessControlLease,
  RadiusAgentHostBrowserHarnessRpcConfig,
} from '@shared/agent-runtime/agent-host-contracts'

export const AGENT_HARNESS_CREATE_SESSION_CHANNEL = 'browser-shell:agent-harness:create-session'
export const AGENT_HARNESS_RELEASE_SESSION_CHANNEL = 'browser-shell:agent-harness:release-session'
export const AGENT_HARNESS_RECORDING_TRANSPORT_CHANNEL = 'browser-shell:agent-harness:recording-transport'

/** Harness RPC endpoint handed to out-of-process recorders. */
export type AgentHarnessRecordingTransport = RadiusAgentHostBrowserHarnessRpcConfig

/** Main-process viewport ownership, independent of website execution contexts. Streamed to recorders over the harness RPC socket. */
export type AgentHarnessRecordingGeometry = {
  revision: number
  changedAtMs: number
  updating: boolean
  viewport: { width: number; height: number } | null
  scale: number
  zoomFactor: number
}

export type AgentHarnessCreateSessionRequest = {
  requestId?: string
  turnId?: string
  context?: Partial<RadiusAgentHostBrowserHarnessContext>
}

export type AgentHarnessCreateSessionResponse =
  | {
      ok: true
      browserHarnessRpc: RadiusAgentHostBrowserHarnessRpcConfig
      controlLease: RadiusAgentHostBrowserHarnessControlLease
      context: RadiusAgentHostBrowserHarnessContext
    }
  | {
      ok: false
      error: string
    }

export type AgentHarnessReleaseSessionRequest = {
  controlLease?: RadiusAgentHostBrowserHarnessControlLease
}

export type AgentHarnessReleaseSessionResponse = {
  ok: boolean
}

/**
 * Renderer → main, fire-and-forget: a chat conversation was closed (left the
 * open list) or deleted from history. The browser harness disposes the
 * conversation's AgentBrowserSession — closed/idle hand owned tabs to the
 * user, deleted closes them.
 */
export const BROWSER_HARNESS_CONVERSATION_DISPOSED_CHANNEL =
  'browser-shell:browser-harness:conversation-disposed'

export type BrowserHarnessConversationDisposedEvent = {
  scopeId: string
  conversationId: string
  reason: 'closed' | 'deleted'
}
