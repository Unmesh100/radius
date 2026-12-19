import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type Server, type Socket } from 'node:net'

import { app, BrowserWindow, ipcMain } from 'electron'

import {
  RADIUS_AUTOMATION_CAPABILITIES,
  RADIUS_AUTOMATION_PROTOCOL_MAX,
  RADIUS_AUTOMATION_PROTOCOL_MIN,
  RADIUS_AUTOMATION_RENDERER_EVENT_CHANNEL,
  RADIUS_AUTOMATION_RENDERER_REQUEST_CHANNEL,
  RADIUS_AUTOMATION_RENDERER_RESPONSE_CHANNEL,
  decodeWindowId,
  encodeWindowId,
  validateMoveCommand,
  type RadiusAutomationCommand,
  type RadiusAutomationError,
  type RadiusAutomationEvent,
  type RadiusAutomationEventInput,
  type RadiusAutomationEventScope,
  type RadiusAutomationInstanceDescriptor,
  type RadiusAutomationRendererResponse,
  type RadiusAutomationRequest,
  type RadiusAutomationResponse,
} from '@sandbox-technologies/radius-cli/protocol'
import { ADE_UPDATE_CHANNEL, WRECKING_BALL_UPDATE_CHANNEL } from '@shared/updates/channels'
import { findHostBrowserShellWindow, isBrowserShellWindow } from '@main/lib/browser-shell-windows'
import { resolveAutomationSocketPath } from '@main/features/automation/automation-socket-path'
import { activeProfileSpaceWindow } from '@main/features/profiles/window-manager/profile-space-presentation'
import { AutomationSpaces, type AutomationSpacesHost } from './automation-spaces'
import { guardAutomationSocket } from '@main/features/automation/automation-socket-guard'

import { replyToChatPermission } from '@main/lib/chat/chat-permission-reply'
import { getChatTurnService } from '@main/lib/chat/chat-turn-runtime'

import {
  AGENT_FOREGROUND_FOCUS_ERROR,
  AGENT_CHAT_ERROR,
  AGENT_OUTSIDE_BROWSER_ERROR,
  automationCapabilitiesForAccess,
  isAgentForegroundCommand,
  isAgentChatCommand,
  isAgentOutsideBrowserCommand,
  type RadiusAutomationAccess,
} from './automation-access-policy'
import { executeChatCommand, isMainChatCommand, type ChatAutomationHost } from './chat-automation'
import { appMachines } from './machines-automation'
import { executeOutsideBrowserCommand, isOutsideBrowserCommand } from './outside-browser-automation'
import { closeAllOutsideBrowserSessions, closeOutsideBrowserSessionsForSocket, type OutsideBrowserHost } from './outside-browser-sessions'
import {
  RadiusAutomationEventBroker,
  commandEventScope,
  scopeWithCommandResult,
} from './automation-event-broker'

type PendingRendererRequest = {
  reject: (error: Error) => void
  resolve: (value: unknown) => void
  timer: ReturnType<typeof setTimeout>
  windowId: number
}

const pendingRendererRequests = new Map<string, PendingRendererRequest>()
let server: Server | null = null
let eventBroker: RadiusAutomationEventBroker | null = null
let endpoint = ''
let token = ''
let agentToken = ''
let instanceId = ''
let registryFile = ''
let spaces: AutomationSpaces<BrowserWindow>

function appChannel(): string {
  const version = app.getVersion()
  if (version.includes('nightly')) return 'nightly'
  if (version.includes(WRECKING_BALL_UPDATE_CHANNEL)) return WRECKING_BALL_UPDATE_CHANNEL
  if (version.includes('-ade.')) return ADE_UPDATE_CHANNEL
  if (version.includes('preview')) return 'preview'
  return app.isPackaged ? 'stable' : 'development'
}

function registryDirectory(): string {
  return process.env.RADIUS_AUTOMATION_REGISTRY_DIR?.trim() || join(homedir(), '.radius', 'instances')
}

function socketEndpoint(): string {
  if (process.platform === 'win32') return `\\\\.\\pipe\\radius-automation-${process.pid}-${instanceId}`
  const digest = createHash('sha256').update(app.getPath('userData')).digest('hex').slice(0, 12)
  const fileName = `radius-${process.getuid?.() ?? 'user'}-${digest}-${process.pid}.sock`
  // TMPDIR first; `/tmp` and `~/.radius` only when TMPDIR is too deep for a
  // Unix socket path (macOS caps them at 104 bytes).
  const resolution = resolveAutomationSocketPath({ fileName, candidateDirs: [tmpdir(), '/tmp', join(homedir(), '.radius')] })
  if (resolution.fallback) console.warn(`[browser-shell:automation] TMPDIR ${tmpdir()} is too long for a Unix socket path; binding at ${resolution.path}`)
  return resolution.path
}

function writeResponse(socket: Socket, response: RadiusAutomationResponse): void {
  if (!socket.destroyed) socket.write(`${JSON.stringify(response)}\n`)
}

function automationError(code: RadiusAutomationError['code'], message: string, details?: Record<string, unknown>): RadiusAutomationError {
  return { code, message, ...(details ? { details } : {}) }
}

async function chatAutomationHost(): Promise<ChatAutomationHost> {
  const chatTurnService = await getChatTurnService()
  return {
    cancelConversation: (conversationId) => chatTurnService.cancelConversation(conversationId),
    readConversationJournal: (conversationId, after, limit) => (
      chatTurnService.readConversationJournal(conversationId, after, limit)
    ),
    replyToPermission: (payload) => replyToChatPermission(payload),
  }
}

function automationEventBroker(): RadiusAutomationEventBroker {
  if (!eventBroker) throw new Error('Radius automation event broker is not ready')
  return eventBroker
}

function browserWindows(): BrowserWindow[] {
  return BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed() && isBrowserShellWindow(window.id))
}

function requestedWindow(command: RadiusAutomationCommand): BrowserWindow | null {
  const requested = command.options?.windowId
  if (typeof requested === 'string') {
    const windowId = decodeWindowId(requested)
    const window = windowId === null ? null : BrowserWindow.fromId(windowId)
    return window && !window.isDestroyed() && isBrowserShellWindow(window.id) ? window : null
  }
  const host = findHostBrowserShellWindow() ?? browserWindows()[0]
  return host ? activeProfileSpaceWindow(host) : null
}

type ResolvedCommandTarget = {
  window: BrowserWindow | null
  windowId?: string
}

function canonicalRequestedWindowId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const decoded = decodeWindowId(value)
  return decoded === null ? undefined : encodeWindowId(decoded)
}

function resolveCommandTarget(command: RadiusAutomationCommand): ResolvedCommandTarget {
  if (
    command.resource === 'app'
    || (command.resource === 'window' && command.verb === 'list')
    || isMainChatCommand(command)
  ) {
    return { window: null }
  }
  if (command.resource === 'window') {
    const requestedId = canonicalRequestedWindowId(command.subject ?? command.options?.windowId)
    const decodedId = requestedId ? decodeWindowId(requestedId) : null
    const window = decodedId === null ? requestedWindow(command) : BrowserWindow.fromId(decodedId)
    const liveWindow = window && !window.isDestroyed() && isBrowserShellWindow(window.id) ? window : null
    return {
      window: liveWindow,
      ...(requestedId ? { windowId: requestedId } : liveWindow ? { windowId: encodeWindowId(liveWindow.id) } : {}),
    }
  }
  const requestedId = canonicalRequestedWindowId(command.options?.windowId)
  const window = requestedWindow(command)
  return {
    window,
    ...(requestedId ? { windowId: requestedId } : window ? { windowId: encodeWindowId(window.id) } : {}),
  }
}

const outsideBrowserHost: OutsideBrowserHost = {
  hostWindow: (windowId) => {
    const window = requestedWindow({ resource: 'tab', verb: 'open', options: windowId ? { windowId } : {} })
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return null
    return { windowId: encodeWindowId(window.id), webContents: window.webContents }
  },
  runCommand: (command) => executeCommand(command, 'user', resolveCommandTarget(command)),
}

function serializeWindow(window: BrowserWindow): Record<string, unknown> {
  return {
    active: window.isFocused(),
    bounds: window.getBounds(),
    id: encodeWindowId(window.id),
    nativeId: window.id,
    visible: window.isVisible(),
  }
}

function routeToRenderer(window: BrowserWindow, command: RadiusAutomationCommand, timeoutMs = 25_000): Promise<unknown> {
  if (window.isDestroyed() || window.webContents.isDestroyed()) {
    return Promise.reject(Object.assign(new Error('Target window is unavailable'), { code: 'WINDOW_NOT_READY' }))
  }
  const requestId = randomUUID()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRendererRequests.delete(requestId)
      reject(Object.assign(new Error('Renderer command timed out'), { code: 'COMMAND_TIMEOUT' }))
    }, timeoutMs)
    pendingRendererRequests.set(requestId, { reject, resolve, timer, windowId: window.id })
    window.webContents.send(RADIUS_AUTOMATION_RENDERER_REQUEST_CHANNEL, {
      command,
      requestId,
      windowId: window.id,
    })
  })
}

async function executeCommand(
  command: RadiusAutomationCommand,
  access: RadiusAutomationAccess,
  target: ResolvedCommandTarget,
): Promise<unknown> {
  if (command.resource === 'app') {
    if (command.verb === 'version' || command.verb === 'status' || command.verb === 'doctor') {
      return {
        appVersion: app.getVersion(),
        capabilities: automationCapabilitiesForAccess(RADIUS_AUTOMATION_CAPABILITIES, access),
        channel: appChannel(),
        instanceId,
        pid: process.pid,
        protocol: RADIUS_AUTOMATION_PROTOCOL_MAX,
        windows: browserWindows().map(serializeWindow),
      }
    }
    if (command.verb === 'machines') return await appMachines()
    throw Object.assign(new Error(`Unsupported app command: ${command.verb}`), { code: 'CAPABILITY_UNAVAILABLE' })
  }

  if (isMainChatCommand(command)) return await executeChatCommand(command, await chatAutomationHost())

  if (command.resource === 'window') {
    const windows = browserWindows()
    if (command.verb === 'list') return windows.map(serializeWindow)
    const window = target.window
    if (!window || window.isDestroyed() || !isBrowserShellWindow(window.id)) {
      throw Object.assign(new Error('Window not found'), { code: 'WINDOW_NOT_FOUND' })
    }
    if (command.verb === 'get') return serializeWindow(window)
    if (command.verb === 'focus') {
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
      return serializeWindow(window)
    }
    throw Object.assign(new Error(`Unsupported window command: ${command.verb}`), { code: 'CAPABILITY_UNAVAILABLE' })
  }

  const window = target.window
  if (!window) throw Object.assign(new Error('No browser window is ready'), { code: 'WINDOW_NOT_READY' })
  if (command.resource === 'space') {
    if (command.verb === 'list') return spaces.list(window)
    if (command.verb === 'get') return spaces.get(window, command.subject)
    throw Object.assign(new Error(`Unsupported space command: ${command.verb}`), { code: 'CAPABILITY_UNAVAILABLE' })
  }
  const moveError = validateMoveCommand(command)
  if (moveError) throw Object.assign(new Error(moveError), { code: 'INVALID_REQUEST' })
  const destination = command.verb === 'move' && typeof command.options?.spaceId === 'string'
    ? spaces.requireDestination(window, command.options.spaceId) : null
  const timeoutMs = typeof command.options?.timeoutMs === 'number' && Number.isFinite(command.options.timeoutMs)
    ? Math.max(1, command.options.timeoutMs) : 25_000
  const result = await routeToRenderer(window, command, timeoutMs)
  return destination ? {
    ...(result as Record<string, unknown>),
    sourceWindowId: encodeWindowId(window.id),
    destinationWindowIds: spaces.get(window, destination.id).windowIds,
  } : result
}

export function publishRadiusAutomationEvent(
  event: RadiusAutomationEventInput,
  scope: Partial<RadiusAutomationEventScope> = {},
): RadiusAutomationEvent | null {
  return eventBroker?.publish(event, scope) ?? null
}

async function handleRequest(socket: Socket, request: RadiusAutomationRequest): Promise<void> {
  const access: RadiusAutomationAccess | null = request.token === token
    ? 'user'
    : request.token === agentToken
      ? 'agent'
      : null
  if (!token || !agentToken || !access) {
    writeResponse(socket, { id: request.id, ok: false, error: automationError('AUTHENTICATION_FAILED', 'Invalid automation token') })
    return
  }
  if (request.method === 'handshake') {
    const requestedProtocol = request.params?.protocol as { min?: unknown; max?: unknown } | undefined
    const requestedMin = typeof requestedProtocol?.min === 'number' ? requestedProtocol.min : RADIUS_AUTOMATION_PROTOCOL_MIN
    const requestedMax = typeof requestedProtocol?.max === 'number' ? requestedProtocol.max : RADIUS_AUTOMATION_PROTOCOL_MAX
    const negotiatedProtocol = Math.min(RADIUS_AUTOMATION_PROTOCOL_MAX, requestedMax)
    if (negotiatedProtocol < RADIUS_AUTOMATION_PROTOCOL_MIN || negotiatedProtocol < requestedMin) {
      writeResponse(socket, {
        id: request.id,
        ok: false,
        error: automationError('PROTOCOL_INCOMPATIBLE', 'The CLI and Radius app have no compatible automation protocol', {
          appProtocol: { min: RADIUS_AUTOMATION_PROTOCOL_MIN, max: RADIUS_AUTOMATION_PROTOCOL_MAX },
          clientProtocol: { min: requestedMin, max: requestedMax },
        }),
      })
      return
    }
    writeResponse(socket, {
      id: request.id,
      ok: true,
      value: {
        appVersion: app.getVersion(),
        capabilities: automationCapabilitiesForAccess(RADIUS_AUTOMATION_CAPABILITIES, access),
        channel: appChannel(),
        instanceId,
        protocol: negotiatedProtocol,
      },
    })
    return
  }
  if (request.method === 'subscribe') {
    const broker = automationEventBroker()
    broker.pruneWindows(new Set(browserWindows().map((window) => encodeWindowId(window.id))))
    const result = broker.addSubscriber(request.params ?? {}, socket)
    if (!result.ok) {
      writeResponse(socket, {
        id: request.id,
        ok: false,
        error: automationError(result.code, result.message),
      })
      return
    }
    writeResponse(socket, { id: request.id, ok: true, value: { subscribed: true } })
    broker.writeInitialSnapshots(result.subscriber)
    return
  }
  const command = request.params?.command as RadiusAutomationCommand | undefined
  if (!command?.resource || !command.verb) {
    writeResponse(socket, { id: request.id, ok: false, error: automationError('INVALID_REQUEST', 'Missing automation command') })
    return
  }
  if (access === 'agent' && isAgentForegroundCommand(command)) {
    writeResponse(socket, {
      id: request.id,
      ok: false,
      error: automationError('FOREGROUND_FOCUS_NOT_ALLOWED', AGENT_FOREGROUND_FOCUS_ERROR),
    })
    return
  }
  if (access === 'agent' && isAgentOutsideBrowserCommand(command)) {
    writeResponse(socket, {
      id: request.id,
      ok: false,
      error: automationError('CAPABILITY_UNAVAILABLE', AGENT_OUTSIDE_BROWSER_ERROR),
    })
    return
  }
  if (isOutsideBrowserCommand(command)) {
    // Page content and tool results: answered on this socket only, never
    // published to `radius events` subscribers. The session lives as long as
    // this socket does.
    try {
      const value = await executeOutsideBrowserCommand(command, socket, outsideBrowserHost)
      writeResponse(socket, { id: request.id, ok: true, value })
    } catch (error) {
      const candidate = error as { code?: RadiusAutomationError['code']; details?: Record<string, unknown>; message?: string }
      writeResponse(socket, {
        id: request.id,
        ok: false,
        error: automationError(candidate.code ?? 'INTERNAL_ERROR', candidate.message ?? String(error), candidate.details),
      })
    }
    return
  }
  if (access === 'agent' && isAgentChatCommand(command)) {
    writeResponse(socket, {
      id: request.id,
      ok: false,
      error: automationError('CAPABILITY_UNAVAILABLE', AGENT_CHAT_ERROR),
    })
    return
  }
  if (command.resource === 'chat') {
    // Chat commands carry prompts and conversations, and reads are polled:
    // they are answered directly, never echoed to `radius events` subscribers.
    try {
      const value = await executeCommand(command, access, resolveCommandTarget(command))
      writeResponse(socket, { id: request.id, ok: true, value })
    } catch (error) {
      const candidate = error as { code?: RadiusAutomationError['code']; details?: Record<string, unknown>; message?: string }
      writeResponse(socket, {
        id: request.id,
        ok: false,
        error: automationError(candidate.code ?? 'INTERNAL_ERROR', candidate.message ?? String(error), candidate.details),
      })
    }
    return
  }
  const broker = automationEventBroker()
  const target = resolveCommandTarget(command)
  const startedScope = commandEventScope(
    instanceId,
    target.windowId,
    command,
    broker.snapshotForWindow(target.windowId),
  )
  publishRadiusAutomationEvent({
    event: 'command.started',
    payload: { command, requestId: request.id },
    timestamp: new Date().toISOString(),
  }, startedScope)
  try {
    const value = await executeCommand(command, access, target)
    writeResponse(socket, { id: request.id, ok: true, value })
    publishRadiusAutomationEvent({
      event: 'command.finished',
      payload: { command, requestId: request.id, value },
      timestamp: new Date().toISOString(),
    }, scopeWithCommandResult(
      instanceId,
      startedScope,
      value,
      broker.snapshotForWindow(target.windowId),
    ))
  } catch (error) {
    const candidate = error as { code?: RadiusAutomationError['code']; details?: Record<string, unknown>; message?: string }
    const normalized = automationError(candidate.code ?? 'COMMAND_CONFLICT', candidate.message ?? String(error), candidate.details)
    writeResponse(socket, { id: request.id, ok: false, error: normalized })
    publishRadiusAutomationEvent({
      event: 'command.failed',
      payload: { command, error: normalized, requestId: request.id },
      timestamp: new Date().toISOString(),
    }, startedScope)
  }
}

function acceptConnection(socket: Socket): void {
  socket.setEncoding('utf8')
  guardAutomationSocket(socket)
  let buffer = ''
  socket.on('close', () => {
    eventBroker?.removeWriter(socket)
    void closeOutsideBrowserSessionsForSocket(socket)
  })
  socket.on('data', (chunk) => {
    buffer += chunk
    while (true) {
      const newline = buffer.indexOf('\n')
      if (newline < 0) break
      const raw = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      if (!raw) continue
      try {
        const request = JSON.parse(raw) as RadiusAutomationRequest
        void handleRequest(socket, request)
      } catch {
        writeResponse(socket, { id: 'unknown', ok: false, error: automationError('INVALID_REQUEST', 'Request must be valid JSON') })
      }
    }
  })
}

export async function startRadiusAutomationServer(
  spaceHost: Omit<AutomationSpacesHost<BrowserWindow>, 'windows'>,
): Promise<RadiusAutomationInstanceDescriptor> {
  if (server) throw new Error('Radius automation server is already running')
  spaces = new AutomationSpaces({ ...spaceHost, windows: browserWindows })
  token = randomBytes(32).toString('base64url')
  agentToken = randomBytes(32).toString('base64url')
  instanceId = randomUUID()
  eventBroker = new RadiusAutomationEventBroker(instanceId)
  endpoint = socketEndpoint()
  if (process.platform !== 'win32' && existsSync(endpoint)) rmSync(endpoint, { force: true })
  server = createServer(acceptConnection)

  ipcMain.on(RADIUS_AUTOMATION_RENDERER_RESPONSE_CHANNEL, (event, response: RadiusAutomationRendererResponse) => {
    const pending = pendingRendererRequests.get(response.requestId)
    if (!pending || event.sender.id !== BrowserWindow.fromId(pending.windowId)?.webContents.id) return
    clearTimeout(pending.timer)
    pendingRendererRequests.delete(response.requestId)
    if (response.error) pending.reject(Object.assign(new Error(response.error.message), response.error))
    else pending.resolve(response.value)
  })
  ipcMain.on(RADIUS_AUTOMATION_RENDERER_EVENT_CHANNEL, (event, automationEvent: RadiusAutomationEventInput) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || !isBrowserShellWindow(window.id)) return
    eventBroker?.publishRendererEvent(encodeWindowId(window.id), automationEvent)
  })

  try {
    await new Promise<void>((resolve, reject) => {
      server?.once('error', reject)
      server?.listen(endpoint, () => resolve())
    })
  } catch (error) {
    // Leave the module restartable and let the caller decide; the automation
    // server is not load-bearing for the browser window.
    server?.close()
    server = null
    eventBroker = null
    throw error
  }
  if (process.platform !== 'win32') chmodSync(endpoint, 0o600)

  const descriptor: RadiusAutomationInstanceDescriptor = {
    appVersion: app.getVersion(),
    channel: appChannel(),
    endpoint,
    instanceId,
    pid: process.pid,
    protocol: { min: RADIUS_AUTOMATION_PROTOCOL_MIN, max: RADIUS_AUTOMATION_PROTOCOL_MAX },
    token,
    updatedAt: new Date().toISOString(),
  }
  const directory = registryDirectory()
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  registryFile = join(directory, `${instanceId}.json`)
  writeFileSync(registryFile, `${JSON.stringify(descriptor, null, 2)}\n`, { mode: 0o600 })
  return descriptor
}

export function stopRadiusAutomationServer(): void {
  void closeAllOutsideBrowserSessions()
  for (const pending of pendingRendererRequests.values()) {
    clearTimeout(pending.timer)
    pending.reject(new Error('Radius automation server stopped'))
  }
  pendingRendererRequests.clear()
  eventBroker?.clear()
  eventBroker = null
  server?.close()
  server = null
  if (registryFile) rmSync(registryFile, { force: true })
  if (endpoint && process.platform !== 'win32') rmSync(endpoint, { force: true })
  registryFile = ''
  endpoint = ''
  token = ''
  agentToken = ''
}

export function radiusAutomationEnvironment(context: {
  groupId?: string
  tabId?: string
  windowId?: string
} = {}, options: {
  access?: RadiusAutomationAccess
} = {}): Record<string, string> {
  const access = options.access ?? 'user'
  return {
    RADIUS_APP_PID: String(process.pid),
    RADIUS_APP_VERSION: app.getVersion(),
    RADIUS_AUTOMATION_ENDPOINT: endpoint,
    RADIUS_AUTOMATION_ACCESS: access,
    RADIUS_AUTOMATION_TOKEN: access === 'agent' ? agentToken : token,
    RADIUS_CHANNEL: appChannel(),
    RADIUS_INSTANCE_ID: instanceId,
    ...(context.groupId ? { RADIUS_GROUP_ID: context.groupId } : {}),
    ...(context.tabId ? { RADIUS_TAB_ID: context.tabId } : {}),
    ...(context.windowId ? { RADIUS_WINDOW_ID: context.windowId } : {}),
  }
}
