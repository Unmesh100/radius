export const TERMINAL_START_CHANNEL = 'browser-shell:terminal:start'
export const TERMINAL_WRITE_CHANNEL = 'browser-shell:terminal:write'
export const TERMINAL_STOP_CHANNEL = 'browser-shell:terminal:stop'
export const TERMINAL_STOP_SESSION_CHANNEL = 'browser-shell:terminal:stop-session'
export const TERMINAL_RESIZE_CHANNEL = 'browser-shell:terminal:resize'
export const TERMINAL_OUTPUT_PAUSED_CHANNEL = 'browser-shell:terminal:output-paused'
export const TERMINAL_LIST_CHANNEL = 'browser-shell:terminal:list'
export const TERMINAL_RUN_PROJECT_SCRIPT_CHANNEL = 'browser-shell:terminal:run-project-script'
export const TERMINAL_EVENT_SUBSCRIBE_CHANNEL = 'browser-shell:terminal:event-subscribe'
export const TERMINAL_EVENT_UNSUBSCRIBE_CHANNEL = 'browser-shell:terminal:event-unsubscribe'

export const terminalDataChannel = (terminalId: string): string =>
  `browser-shell:terminal:data:${terminalId}`

export const terminalStateChannel = (terminalId: string): string =>
  `browser-shell:terminal:state:${terminalId}`

export type BrowserShellTerminalState =
  | 'starting'
  | 'running'
  | 'stopping'
  | 'exited'
  | 'failed'

export interface BrowserShellTerminalDataEvent {
  terminalId: string
  data: string
}

export interface BrowserShellTerminalEventSubscriptionRequest {
  channel: string
  /** End cursor of replay data already rendered by this WebContents. */
  replayCursor?: number
}

export interface BrowserShellTerminalSnapshot {
  id: string
  terminalInstanceId: string
  conversationId: string
  scopeId: string
  projectPath: string
  cwd: string
  shell: string
  pid?: number
  state: BrowserShellTerminalState
  commandRunning: boolean
  /** Basename of the foreground command's first word, captured at shell preexec. */
  commandName?: string
  /** Terminal title set by the foreground app via OSC 0/2; cleared when the command ends. */
  title?: string
  createdAt: number
  updatedAt: number
  exitedAt?: number
  exitCode?: number | null
  signal?: number | string | null
  error?: string
  cols: number
  rows: number
  projectScript?: {
    commandId: string
    completedAt?: number
    exitCode?: number | null
    kind: 'run'
    label: string
    scriptId?: string
    startedAt: number
    status: 'running' | 'succeeded' | 'failed' | 'interrupted'
  }
}

export interface BrowserShellTerminalStartRequest {
  /** Unique retained-view lease. The IPC handler scopes it to the sending WebContents. */
  ownerId?: string
  conversationId: string
  scopeId: string
  projectPath?: string | null
  terminalInstanceId?: string
  label?: string
  cols?: number
  rows?: number
  automationContext?: {
    groupId?: string
    tabId?: string
    windowId?: string
  }
  /** Main-process supplied environment. Renderer callers must not provide credentials directly. */
  environment?: Record<string, string>
}

export type BrowserShellTerminalStartResponse =
  | {
      success: true
      snapshot: BrowserShellTerminalSnapshot
      replayData: string
      replayCursor: number
      /** Preload-scoped token identifying this start's pending replay cursor. */
      replayCursorToken?: number
    }
  | { success: false; error: string }

export interface BrowserShellTerminalWriteRequest {
  terminalId: string
  data: string
  ownerId?: string
  /** Emulator-generated response, not user input; only one shared view may respond. */
  response?: boolean
}

export interface BrowserShellTerminalStopRequest {
  terminalId: string
  ownerId?: string
}

export interface BrowserShellTerminalStopSessionRequest {
  ownerId?: string
  conversationId: string
  scopeId: string
  projectPath?: string | null
  terminalInstanceId?: string
}

export interface BrowserShellTerminalResizeRequest {
  ownerId?: string
  /** Only an explicit focus action takes control of a shared PTY's grid. */
  claimControl?: boolean
  terminalId: string
  cols: number
  rows: number
}

export interface BrowserShellTerminalOutputPausedRequest {
  terminalId: string
  ownerId: string
  paused: boolean
}

export interface BrowserShellTerminalListRequest {
  conversationId?: string
  scopeId?: string
  projectPath?: string
  terminalInstanceId?: string
}

export interface BrowserShellTerminalRunProjectScriptRequest {
  kind: 'run'
  scriptId?: string
  terminalId: string
}

export type BrowserShellTerminalActionResponse =
  | { success: true; snapshot?: BrowserShellTerminalSnapshot }
  | { success: false; error: string }

export interface BrowserShellTerminalApi {
  start: (request: BrowserShellTerminalStartRequest) => Promise<BrowserShellTerminalStartResponse>
  write: (request: BrowserShellTerminalWriteRequest) => Promise<BrowserShellTerminalActionResponse>
  resize: (request: BrowserShellTerminalResizeRequest) => Promise<BrowserShellTerminalActionResponse>
  setOutputPaused: (request: BrowserShellTerminalOutputPausedRequest) => Promise<BrowserShellTerminalActionResponse>
  stop: (request: BrowserShellTerminalStopRequest) => Promise<BrowserShellTerminalActionResponse>
  stopSession: (request: BrowserShellTerminalStopSessionRequest) => Promise<BrowserShellTerminalActionResponse>
  list: (request?: BrowserShellTerminalListRequest) => Promise<BrowserShellTerminalSnapshot[]>
  runProjectScript: (
    request: BrowserShellTerminalRunProjectScriptRequest,
  ) => Promise<BrowserShellTerminalActionResponse>
  onData: (
    terminalId: string,
    callback: (payload: BrowserShellTerminalDataEvent) => void,
  ) => () => void
  onState: (
    terminalId: string,
    callback: (snapshot: BrowserShellTerminalSnapshot) => void,
  ) => () => void
  /** Retire a pending replay cursor when a start is abandoned before onData attaches. */
  retireReplayCursor?: (terminalId: string, token?: number, ownerId?: string) => void
}
