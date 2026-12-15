import type { AgentEvent } from '@inspector/chat-core'
import type {
  BrowserShellChatContextPayload,
  BrowserShellChatEndPayload,
  BrowserShellChatMode,
} from '@shared/chat/contracts'
import type { ParsedPiRuntimeModel } from '@shared/pi/codex-models'
import type { PiCodexIntelligenceLevel, PiCodexSpeed } from '@shared/pi/codex-runtime-settings'

export type RadiusAgentHostImage = {
  type: 'image'
  data: string
  mimeType: string
}

export type RadiusAgentHostEnv = Record<string, string | undefined>

export type RadiusAgentHostBrowserHarnessContext = Pick<
  BrowserShellChatContextPayload,
  | 'identity'
  | 'surfaceMode'
  | 'currentBrowserTab'
  | 'visibleBrowserTabs'
  | 'browserViewContext'
  | 'openBrowserTabs'
  | 'attachedPages'
  | 'browserUrl'
> & {
  controlLease?: RadiusAgentHostBrowserHarnessControlLease
}

export type RadiusAgentHostBrowserHarnessControlLease = {
  requestId: string
  turnId: string
  token: string
}

export type RadiusAgentHostBrowserHarnessRpcConfig = {
  url: string
  token: string
}

export type RadiusAgentHostPiConfig = {
  cliPath: string
  nodeRuntimeCommand: string
  extensionPath: string
  sessionsRoot: string
  skillPaths?: string[]
  env: RadiusAgentHostEnv
  browserHarnessRpc?: RadiusAgentHostBrowserHarnessRpcConfig
}

export type RadiusAgentHostRuntimeSettings = {
  intelligenceLevel: PiCodexIntelligenceLevel
  speed: PiCodexSpeed
  chatMode: BrowserShellChatMode
  addCoAuthorTrailer: boolean
  purpose?: 'chat' | 'title-generation'
}

export type RadiusAgentHostClientMessage =
  | {
      type: 'start_pi_turn'
      requestId: string
      chatId: string
      conversationId: string
      cwd: string
      environment?: RadiusAgentHostEnv
      runId: string
      modelId: string
      selectedModel: ParsedPiRuntimeModel
      runtimeSettings: RadiusAgentHostRuntimeSettings
      browserHarness: RadiusAgentHostBrowserHarnessContext
      prompt: string
      images: RadiusAgentHostImage[]
      pi: RadiusAgentHostPiConfig
    }
  | {
      type: 'generate_pi_title'
      requestId: string
      chatId: string
      cwd: string
      selectedModel: ParsedPiRuntimeModel
      runtimeSettings: RadiusAgentHostRuntimeSettings
      prompt: string
      pi: RadiusAgentHostPiConfig
    }
  | {
      type: 'abort_pi_turn'
      requestId: string
    }
  | {
      type: 'steer_pi_turn'
      requestId: string
      steerId: string
      message: string
      images?: RadiusAgentHostImage[]
    }
  | {
      type: 'reset_idle_pi_sessions'
    }
  | {
      type: 'ping'
      requestId: string
    }

export type RadiusAgentHostServerMessage =
  | {
      type: 'ready'
    }
  | {
      type: 'pong'
      requestId: string
    }
  | {
      type: 'pi_event'
      requestId: string
      modelId: string
      event: AgentEvent
    }
  | {
      type: 'pi_auth_fallback'
      requestId: string
      conversationId: string
      message: string
    }
  | {
      type: 'pi_turn_end'
      requestId: string
      payload: BrowserShellChatEndPayload
    }
  | {
      type: 'pi_turn_steered'
      requestId: string
      steerId: string
    }
  | {
      type: 'pi_turn_steer_failed'
      requestId: string
      steerId: string
      message: string
    }
  | {
      type: 'pi_title_generated'
      requestId: string
      title: string | null
      error?: string
    }
  | {
      type: 'error'
      requestId?: string
      message: string
    }
  | {
      type: 'host_diagnostic'
      kind: 'fatal-signal-listener-blocked' | 'pi-exited-abnormally'
      processName: 'agent-host' | 'pi'
      message: string
      extra?: Record<string, string | number | boolean | null>
    }
