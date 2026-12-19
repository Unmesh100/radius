import type { ChatApplicationIconRequest } from '@shared/chat/application-icons'
import { parseTerminalPopoutPageUrl } from '@shared/internal-pages/urls'
import { nativeTerminalChannel } from '@shared/terminal/native-terminal-bridge'
import type { BrowserKeybindingsSnapshot } from '@shared/shortcuts/contracts'
import type { SentryDiagnosticBridge } from '@shared/observability/sentry-diagnostics'
import {
  BROWSER_SHORTCUT_TRIGGER_CHANNEL,
  type BrowserShortcutTriggerEvent,
} from '@shared/shortcuts/contracts'
import type { DialogPlaygroundPageApi, DialogPlaygroundRequest, DialogPlaygroundResult } from '@shared/dialogs/playground'
import type { BrowserShellWorktreeSetupRequest, BrowserShellWorktreeSetupResponse } from '@shared/worktrees/contracts'
import {
  RADIUS_CORE_API_EVENT_CHANNEL,
  RADIUS_CORE_API_REQUEST_CHANNEL,
  RADIUS_CORE_API_READY_CHANNEL,
  RADIUS_CORE_API_READY_REQUEST_CHANNEL,
  RADIUS_CORE_API_RESPONSE_CHANNEL,
  RADIUS_CORE_API_SUBSCRIBE_CHANNEL,
  RADIUS_CORE_API_UNSUBSCRIBE_CHANNEL,
  type RadiusCoreApiEvent,
  type RadiusCoreApiRequest,
  type RadiusCoreApiResponse,
  type RadiusCoreApiSubscriptionRequest,
  type RadiusCoreApiUnsubscribeRequest,
} from '@shared/radius-core-surfaces/api-bridge'
import {
  CORONA_API_VERSION,
  CORONA_READY_TIMEOUT_MS,
  CORONA_REQUEST_TIMEOUT_MS,
  CoronaApiError,
  getCoronaActionPath,
  getCoronaStatePaths,
  getCoronaSubscriptionPath,
  type CoronaCapabilitySnapshot,
  type CoronaDomainName,
  type CoronaErrorCode,
  type CoronaRuntimeContext,
  type CoronaPermissionResult,
  type CoronaSurfaceState,
  createCoronaLiveState,
} from '@shared/radius-core-surfaces/corona-api'
import type {
  BrowserHarnessPreviewEnd,
  BrowserHarnessPreviewFrame,
  BrowserHarnessPreviewVisibility,
} from '@shared/browser-harness/preview-contracts'

const CHAT_SEND_DEBUG_ENABLED =
  import.meta.env?.VITE_INSPECTOR_CHAT_DEBUG === '1' ||
  import.meta.env?.VITE_INSPECTOR_CHAT_SEND_DEBUG === '1'
const PROJECT_GIT_DIFF_DEBUG_ENABLED =
  import.meta.env?.VITE_INSPECTOR_PROJECT_GIT_TRACE === '1' ||
  import.meta.env?.VITE_INSPECTOR_PROJECT_GIT_DIFF_DEBUG === '1'

type ContentViewPageLike = {
  postMessage(channel: string, payload?: unknown): void
  onMessage(channel: string, listener: (payload: unknown) => void): () => void
}

const nativeTerminalBridges = new WeakMap<ContentViewPageLike, ContentViewPageLike>()
function terminalBridgeClient(fallback: CoronaBridgeClient): CoronaBridgeClient {
  const page = getBridge()
  if (!page || !parseTerminalPopoutPageUrl(window.location.href)) return fallback
  let bridge = nativeTerminalBridges.get(page)
  if (!bridge) {
    bridge = {
      postMessage: (channel, payload) => page.postMessage(nativeTerminalChannel(channel), payload),
      onMessage: (channel, listener) => page.onMessage(nativeTerminalChannel(channel), listener),
    }
    nativeTerminalBridges.set(page, bridge)
  }
  return installCoronaBridgeClient(bridge)
}

type PendingRequest = {
  requestId: string
  path: string
  args: unknown[]
  createdAt: number
  timeoutId: number
  retryTimeoutIds: number[]
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

type ActiveSubscription = {
  subscriptionId: string
  path: string
  args: unknown[]
  createdAt: number
  callback: (payload: unknown) => void
}

type CoronaBridgeDiagnostics = {
  transport: {
    kind: 'contentViewPage'
    available: boolean
    channels: Record<string, string>
  }
  hostReady: boolean
  pendingRequests: Array<{
    requestId: string
    path: string
    ageMs: number
  }>
  activeSubscriptions: Array<{
    subscriptionId: string
    path: string
    ageMs: number
  }>
  lastError: { message: string; code?: CoronaErrorCode } | null
}

type BrowserShellDebugLogPayload = {
  runId: string
  hypothesisId: string
  location: string
  message: string
  data: Record<string, unknown>
}

type CoronaExtensionWindow = Window & {
  browserShell?: Record<string, unknown> & {
    debugLog?: (payload: BrowserShellDebugLogPayload) => Promise<boolean>
    getPathForFile?: (file: File) => string
    writeClipboardText?: (text: string) => Promise<boolean>
    readTextFile?: (request: unknown) => Promise<unknown>
    writeTextFile?: (request: unknown) => Promise<unknown>
    listWorkspaceFiles?: (request: unknown) => Promise<unknown>
  }
  chrome?: Record<string, unknown>
  radiusGetPathForFile?: (file: File) => string
}

type CoronaBridgeClient = {
  ready: Promise<void>
  isReady(): boolean
  getDiagnostics(): CoronaBridgeDiagnostics
  request(path: string, ...args: unknown[]): Promise<unknown>
  subscribe(path: string, args: unknown[], callback: (payload: unknown) => void): () => void
}

function getBridge(): ContentViewPageLike | null {
  return window.contentViewPage ?? null
}

function bridgeOrThrow(): ContentViewPageLike {
  const bridge = getBridge()
  if (!bridge) {
    throw new CoronaApiError('HOST_NOT_READY', 'Corona bridge is unavailable')
  }
  return bridge
}

function createId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}:${crypto.randomUUID()}`
  }
  return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2)}`
}

function toRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
}

function unwrapBridgePayload(value: unknown): unknown {
  return Array.isArray(value) && value.length === 1 ? value[0] : value
}

function isBrowserShortcutTriggerEvent(value: unknown): value is BrowserShortcutTriggerEvent {
  const event = toRecord(value)
  return typeof event.id === 'string' && event.id.length > 0
}

function onBrowserShortcutFromContentViewPage(
  callback: (event: BrowserShortcutTriggerEvent) => void,
): () => void {
  const bridge = getBridge()
  if (!bridge) return () => {}
  return bridge.onMessage(BROWSER_SHORTCUT_TRIGGER_CHANNEL, (payload: unknown) => {
    const event = unwrapBridgePayload(payload)
    if (!isBrowserShortcutTriggerEvent(event)) return
    callback(event)
  })
}

function logChatSendDebug(stage: string, detail: Record<string, unknown> = {}): void {
  if (!CHAT_SEND_DEBUG_ENABLED) return
  console.info('[browser-shell:chat-send-debug]', stage, detail)
}

function isProjectGitPath(path: string): boolean {
  return path.startsWith('projectGit.')
}

function summarizeCoronaApiValue(value: unknown): Record<string, unknown> {
  const record = toRecord(value)
  if (typeof record.projectPath === 'string') {
    return {
      projectPath: record.projectPath,
      mode: typeof record.mode === 'string' ? record.mode : null,
      baseBranch: typeof record.baseBranch === 'string' ? record.baseBranch : null,
      turnId: typeof record.turnId === 'string' ? record.turnId : null,
      path: typeof record.path === 'string' ? record.path : null,
      success: typeof record.success === 'boolean' ? record.success : null,
      isGitRepository: typeof record.isGitRepository === 'boolean' ? record.isGitRepository : null,
      currentBranch: typeof record.currentBranch === 'string' ? record.currentBranch : null,
      fileCount: Array.isArray(record.files) ? record.files.length : null,
      error: typeof record.error === 'string' ? record.error : null,
    }
  }
  return {
    kind: value === null ? 'null' : typeof value,
    keys: Object.keys(record).slice(0, 12),
  }
}

function logCoronaDiffDebug(event: string, detail: Record<string, unknown> = {}): void {
  if (!PROJECT_GIT_DIFF_DEBUG_ENABLED) return
  const data = {
    href: window.location.href,
    hasContentViewPage: Boolean(window.contentViewPage),
    ...detail,
  }
  console.info('[project-git:diff-debug]', event, data)
}

function summarizeChatCommand(command: unknown): Record<string, unknown> {
  const record = toRecord(command)
  const type = typeof record.type === 'string' ? record.type : '(unknown)'
  if (type === 'send' || type === 'steer') {
    return {
      type,
      chatId: typeof record.chatId === 'string' ? record.chatId : null,
      clientMessageId: typeof record.clientMessageId === 'string' ? record.clientMessageId : null,
      textLength: typeof record.text === 'string' ? record.text.length : 0,
      hasHtmlContent: typeof record.htmlContent === 'string' && record.htmlContent.length > 0,
      mentionContextCount: Array.isArray(record.mentionContexts) ? record.mentionContexts.length : 0,
      imageAttachmentCount: Array.isArray(record.imageAttachments) ? record.imageAttachments.length : 0,
      tabAttachmentCount: Array.isArray(record.tabAttachments) ? record.tabAttachments.length : 0,
    }
  }
  return {
    type,
    chatId: typeof record.chatId === 'string' ? record.chatId : null,
  }
}

function errorCodeFromResponse(response: Partial<RadiusCoreApiResponse>): CoronaErrorCode {
  if (response.errorCode === 'HOST_NOT_READY' ||
    response.errorCode === 'MISSING_CAPABILITY' ||
    response.errorCode === 'PERMISSION_DENIED' ||
    response.errorCode === 'SURFACE_DISPOSED' ||
    response.errorCode === 'REQUEST_TIMEOUT' ||
    response.errorCode === 'REQUEST_FAILED') {
    return response.errorCode
  }
  const message = typeof response.error === 'string' ? response.error : ''
  if (/not allowed|missing capability/i.test(message)) return 'MISSING_CAPABILITY'
  if (/permission/i.test(message)) return 'PERMISSION_DENIED'
  if (/disposed/i.test(message)) return 'SURFACE_DISPOSED'
  if (/ready|bridge|host/i.test(message)) return 'HOST_NOT_READY'
  return 'REQUEST_FAILED'
}

function serializeError(error: unknown): { message: string; code?: CoronaErrorCode } {
  if (error instanceof CoronaApiError) {
    return { message: error.message, code: error.code }
  }
  if (error instanceof Error) return { message: error.message }
  return { message: String(error) }
}

function coronaBridgeChannels(): Record<string, string> {
  return {
    request: RADIUS_CORE_API_REQUEST_CHANNEL,
    response: RADIUS_CORE_API_RESPONSE_CHANNEL,
    subscribe: RADIUS_CORE_API_SUBSCRIBE_CHANNEL,
    unsubscribe: RADIUS_CORE_API_UNSUBSCRIBE_CHANNEL,
    event: RADIUS_CORE_API_EVENT_CHANNEL,
    readyRequest: RADIUS_CORE_API_READY_REQUEST_CHANNEL,
    ready: RADIUS_CORE_API_READY_CHANNEL,
  }
}

const bridgeClients = new WeakMap<ContentViewPageLike, CoronaBridgeClient>()

function installCoronaBridgeClient(bridge = getBridge()): CoronaBridgeClient {
  if (!bridge) {
    logCoronaDiffDebug('shim:no-content-view-bridge')
    const unavailable = new CoronaApiError('HOST_NOT_READY', 'Corona bridge is unavailable')
    const ready = Promise.reject(unavailable)
    ready.catch(() => undefined)
    return {
      ready,
      isReady: () => false,
      getDiagnostics: () => ({
        transport: {
          kind: 'contentViewPage',
          available: false,
          channels: coronaBridgeChannels(),
        },
        hostReady: false,
        pendingRequests: [],
        activeSubscriptions: [],
        lastError: serializeError(unavailable),
      }),
      request: async () => {
        throw unavailable
      },
      subscribe: () => () => {},
    }
  }

  const existing = bridgeClients.get(bridge)
  if (existing) return existing

  const pendingRequests = new Map<string, PendingRequest>()
  const subscriptions = new Map<string, ActiveSubscription>()
  const pendingSubscriptions = new Map<string, () => void>()
  let hostReady = false
  let hostGeneration: string | null = null
  let requestSequence = 0
  let readyTimedOut = false
  let lastError: { message: string; code?: CoronaErrorCode } | null = null
  let readyIntervalId: number | null = null
  let readyTimeoutId: number | null = null
  let resolveReady: () => void = () => {}
  let rejectReady: (error: Error) => void = () => {}
  let ready: Promise<void> = Promise.resolve()

  const clearReadyTimers = () => {
    if (readyIntervalId !== null) {
      window.clearInterval(readyIntervalId)
      readyIntervalId = null
    }
    if (readyTimeoutId !== null) {
      window.clearTimeout(readyTimeoutId)
      readyTimeoutId = null
    }
  }

  const markHostReady = (payload: unknown) => {
    const message = toRecord(unwrapBridgePayload(payload))
    const generation = typeof message?.hostGeneration === 'string' ? message.hostGeneration : null
    const replacedHost = hostReady && generation !== null && generation !== hostGeneration
    if (generation !== null) hostGeneration = generation
    if (hostReady && !replacedHost) return
    hostReady = true
    readyTimedOut = false
    clearReadyTimers()
    if (lastError?.code === 'HOST_NOT_READY') lastError = null
    resolveReady()
    // A native transfer preserves the page, but not the host's subscriptions.
    // Reattach observers to the new bridge; never replay mutation requests.
    if (replacedHost) for (const subscription of subscriptions.values()) {
      queueMicrotask(() => {
        if (hostGeneration !== generation || subscriptions.get(subscription.subscriptionId) !== subscription) return
        bridge.postMessage(RADIUS_CORE_API_SUBSCRIBE_CHANNEL, {
          subscriptionId: subscription.subscriptionId, path: subscription.path, args: subscription.args,
        } satisfies RadiusCoreApiSubscriptionRequest)
      })
    }
    // A restored document can outlive the initial readiness deadline. Keep
    // subscriptions until their owner disposes them, then attach on readiness.
    // Defer delivery so installation cannot reenter a subscriber's setup.
    for (const post of pendingSubscriptions.values()) queueMicrotask(post)
    logCoronaDiffDebug('shim:host-ready', { pendingRequestCount: pendingRequests.size })
  }

  const clearPendingRequestTimers = (pending: PendingRequest) => {
    window.clearTimeout(pending.timeoutId)
    for (const retryTimeoutId of pending.retryTimeoutIds) {
      window.clearTimeout(retryTimeoutId)
    }
  }

  const getDiagnostics = (): CoronaBridgeDiagnostics => {
    const now = Date.now()
    return {
      transport: {
        kind: 'contentViewPage',
        available: true,
        channels: coronaBridgeChannels(),
      },
      hostReady,
      pendingRequests: [...pendingRequests.values()].map((pending) => ({
        requestId: pending.requestId,
        path: pending.path,
        ageMs: Math.max(0, now - pending.createdAt),
      })),
      activeSubscriptions: [...subscriptions.values()].map((subscription) => ({
        subscriptionId: subscription.subscriptionId,
        path: subscription.path,
        ageMs: Math.max(0, now - subscription.createdAt),
      })),
      lastError,
    }
  }

  const requestHostReady = () => {
    bridge.postMessage(RADIUS_CORE_API_READY_REQUEST_CHANNEL, { href: window.location.href })
  }

  const armReady = () => {
    if (hostReady) return
    readyTimedOut = false
    clearReadyTimers()
    ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve
      rejectReady = reject
    })
    ready.catch(() => undefined)
    readyIntervalId = window.setInterval(requestHostReady, 50)
    readyTimeoutId = window.setTimeout(() => {
      if (hostReady) return
      readyTimedOut = true
      clearReadyTimers()
      const error = new CoronaApiError(
        'HOST_NOT_READY',
        'Corona host did not become ready before the deadline',
        {
          timeoutMs: CORONA_READY_TIMEOUT_MS,
          pendingRequests: getDiagnostics().pendingRequests,
          hint: 'Confirm the ContentView platform API bridge is installed for this surface.',
        },
      )
      lastError = serializeError(error)
      rejectReady(error)
      logCoronaDiffDebug('shim:host-ready-timeout', { pendingRequestCount: pendingRequests.size })
    }, CORONA_READY_TIMEOUT_MS)
    requestHostReady()
  }

  bridge.onMessage(RADIUS_CORE_API_READY_CHANNEL, markHostReady)
  // Background restored tabs can time out before their host bridge attaches.
  // Re-arm the handshake as soon as the tab becomes visible so requests recover.
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (!hostReady && readyTimedOut && document.visibilityState === 'visible') {
        armReady()
      }
    })
  }
  armReady()

  bridge.onMessage(RADIUS_CORE_API_RESPONSE_CHANNEL, (payload: unknown) => {
    const response = toRecord(unwrapBridgePayload(payload)) as Partial<RadiusCoreApiResponse>
    const requestId = typeof response.requestId === 'string' ? response.requestId : ''
    const pending = requestId ? pendingRequests.get(requestId) : null
    if (!pending) return
    pendingRequests.delete(requestId)
    clearPendingRequestTimers(pending)
    if (response.success === true && isProjectGitPath(pending.path)) {
      logCoronaDiffDebug('shim:response:success', {
        requestId,
        path: pending.path,
        result: summarizeCoronaApiValue(response.result),
      })
    }
    if (response.success === true) {
      pending.resolve(response.result)
      return
    }
    const message = typeof response.error === 'string' ? response.error : 'Corona API request failed'
    if (isProjectGitPath(pending.path)) {
      logCoronaDiffDebug('shim:response:error', { requestId, path: pending.path, error: message })
    }
    const error = new CoronaApiError(
      errorCodeFromResponse(response),
      message,
      {
        path: pending.path,
        requestId,
        response: response.errorDetails,
        hint: 'Call chrome.corona.runtime.explain() for live surface diagnostics.',
      },
    )
    lastError = serializeError(error)
    pending.reject(error)
  })

  bridge.onMessage(RADIUS_CORE_API_EVENT_CHANNEL, (payload: unknown) => {
    const event = toRecord(unwrapBridgePayload(payload)) as Partial<RadiusCoreApiEvent>
    const subscriptionId = typeof event.subscriptionId === 'string' ? event.subscriptionId : ''
    const subscription = subscriptionId ? subscriptions.get(subscriptionId) : null
    subscription?.callback(event.payload)
  })

  const postRequest = (path: string, args: unknown[], resolve: (value: unknown) => void, reject: (error: Error) => void) => {
    const requestId = createId('corona-api')
    // Human-driven previews have no response deadline. Main owns cancellation
    // and owner lifecycle cleanup; other API calls keep their normal deadline.
    const timeoutId = path === 'dialogPlayground.show' ? 0 : window.setTimeout(() => {
      const pending = pendingRequests.get(requestId)
      if (pending) clearPendingRequestTimers(pending)
      pendingRequests.delete(requestId)
      const error = new CoronaApiError('REQUEST_TIMEOUT', `Corona API request timed out: ${path}`, {
        path,
        requestId,
        hint: 'Check chrome.corona.runtime.explain() for pending requests and host readiness.',
      })
      lastError = serializeError(error)
      reject(error)
    }, path === 'agent.sendSubagentMessage' ? 330_000 : CORONA_REQUEST_TIMEOUT_MS)
    const retryTimeoutIds: number[] = []
    pendingRequests.set(requestId, {
      requestId,
      path,
      args,
      createdAt: Date.now(),
      timeoutId,
      retryTimeoutIds,
      resolve,
      reject,
    })
    const payload: RadiusCoreApiRequest & { sequence: number } = { requestId, path, args, sequence: ++requestSequence }
    const postPayload = () => bridge.postMessage(RADIUS_CORE_API_REQUEST_CHANNEL, payload)
    if (isProjectGitPath(path)) {
      logCoronaDiffDebug('shim:request', {
        requestId,
        path,
        arg: summarizeCoronaApiValue(args[0]),
        hostReady,
      })
    }
    postPayload()
    for (const retryDelayMs of [50, 150, 500, 1000, 2500, 5000, 10000]) {
      const retryTimeoutId = window.setTimeout(() => {
        if (!pendingRequests.has(requestId)) return
        postPayload()
      }, retryDelayMs)
      retryTimeoutIds.push(retryTimeoutId)
    }
  }

  const request = (path: string, ...args: unknown[]) => new Promise<unknown>((resolve, reject) => {
    void (hostReady ? Promise.resolve() : ready).then(
      () => postRequest(path, args, resolve, reject),
      (error) => reject(error),
    )
  })

  const subscribe = (path: string, args: unknown[], callback: (payload: unknown) => void) => {
    const subscriptionId = createId('corona-subscription')
    let posted = false
    let disposed = false
    const post = () => {
      if (disposed || posted) return
      pendingSubscriptions.delete(subscriptionId)
      subscriptions.set(subscriptionId, {
        subscriptionId,
        path,
        args,
        createdAt: Date.now(),
        callback,
      })
      const payload: RadiusCoreApiSubscriptionRequest = { subscriptionId, path, args }
      posted = true
      bridge.postMessage(RADIUS_CORE_API_SUBSCRIBE_CHANNEL, payload)
    }
    // Readiness failures are transport diagnostics, never state payloads.
    pendingSubscriptions.set(subscriptionId, post)
    if (hostReady) queueMicrotask(post)
    return () => {
      disposed = true
      pendingSubscriptions.delete(subscriptionId)
      subscriptions.delete(subscriptionId)
      if (!posted) return
      const unsubscribePayload: RadiusCoreApiUnsubscribeRequest = { subscriptionId }
      bridge.postMessage(RADIUS_CORE_API_UNSUBSCRIBE_CHANNEL, unsubscribePayload)
    }
  }

  const client: CoronaBridgeClient = {
    get ready() { return hostReady ? Promise.resolve() : ready },
    isReady: () => hostReady,
    getDiagnostics,
    request,
    subscribe,
  }
  bridgeClients.set(bridge, client)
  return client
}

// Sentry initializes before the full browserShell shim. Share its transport
// client and subscribe immediately, without exposing auth to internal pages.
export function getRadiusCoreSentryDiagnostics(): SentryDiagnosticBridge {
  const client = installCoronaBridgeClient()
  return {
    getState: () => requestOne<boolean>(client, 'runtime.getSentryDiagnosticState'),
    onChanged: (callback) => client.subscribe('runtime.onSentryDiagnosticStateChanged', [], (payload) => {
      if (typeof payload === 'boolean') callback(payload)
    }),
  }
}

function requestOne<T>(client: CoronaBridgeClient, path: string, request?: unknown): Promise<T> {
  return client.request(path, request) as Promise<T>
}

function requestMany<T>(client: CoronaBridgeClient, path: string, ...args: unknown[]): Promise<T> {
  return client.request(path, ...args) as Promise<T>
}

function requestRegistryAction<T>(
  client: CoronaBridgeClient,
  domain: string,
  action: string,
  ...args: unknown[]
): Promise<T> {
  return requestMany<T>(client, getCoronaActionPath(domain, action), ...args)
}

function subscribeRegistryPath(
  client: CoronaBridgeClient,
  domain: string,
  subscription: string,
  args: unknown[],
  callback: (payload: unknown) => void,
): () => void {
  return client.subscribe(getCoronaSubscriptionPath(domain, subscription), args, callback)
}

function createSnapshotState<T>(
  getSnapshot: () => Promise<T>,
  subscribe: (callback: (snapshot: T) => void) => () => void,
) {
  const state = createCoronaLiveState(getSnapshot, subscribe)
  return {
    getSnapshot: state.getSnapshot,
    subscribe: state.subscribe,
    watch: state.watch,
  }
}

function createRegistryState<T>(client: CoronaBridgeClient, domain: string, fallbackSnapshot: () => Promise<T>) {
  const statePaths = getCoronaStatePaths(domain)
  if (!statePaths) {
    return createSnapshotState(fallbackSnapshot, () => () => {})
  }
  return createSnapshotState(
    () => requestMany<T>(client, statePaths.getSnapshot),
    (callback: (snapshot: T) => void) => client.subscribe(statePaths.subscribe, [], callback as (payload: unknown) => void),
  )
}

function createRegistryActionDomain(
  client: CoronaBridgeClient,
  domain: CoronaDomainName,
  methods: readonly string[],
) {
  return Object.fromEntries(methods.map((method) => [
    method,
    (...args: unknown[]) => requestRegistryAction(client, domain, method, ...args),
  ]))
}

function credentialSuggestionRequest(request: unknown): Record<string, unknown> {
  const record = toRecord(request)
  return {
    tabId: record.tabId,
    ...(record.reason === 'login' ? { reason: 'login' } : {}),
  }
}

function credentialChoiceRequest(request: unknown): Record<string, unknown> {
  const record = toRecord(request)
  const suggestionId = typeof record.suggestionId === 'string'
    ? record.suggestionId
    : typeof record.id === 'string'
      ? record.id
      : undefined
  return {
    tabId: record.tabId,
    ...(suggestionId ? { suggestionId } : {}),
    ...(record.reason === 'login' ? { reason: 'login' } : {}),
  }
}

function credentialFillRequest(request: unknown): Record<string, unknown> {
  const record = toRecord(request)
  const suggestionId = typeof record.suggestionId === 'string'
    ? record.suggestionId
    : typeof record.id === 'string'
      ? record.id
      : undefined
  return {
    tabId: record.tabId,
    ...(suggestionId ? { suggestionId } : {}),
    ...(typeof record.credentialRef === 'string' ? { credentialRef: record.credentialRef } : {}),
    ...(typeof record.username === 'string' ? { username: record.username } : {}),
    ...(record.fieldHint === 'username' || record.fieldHint === 'password' ? { fieldHint: record.fieldHint } : {}),
    ...(record.submit === true ? { submit: true } : {}),
  }
}

export function installRadiusCoreSurfaceBrowserShellShim(): void {
  const client = installCoronaBridgeClient()
  const runtimeState = createRegistryState<CoronaSurfaceState>(
    client,
    'runtime',
    () => requestOne<CoronaSurfaceState>(client, 'runtime.getSurfaceState'),
  )

  const runtime = {
    ...runtimeState,
    getSentryDiagnosticState: () => getRadiusCoreSentryDiagnostics().getState(),
    onSentryDiagnosticStateChanged: (callback: (enabled: boolean) => void) =>
      getRadiusCoreSentryDiagnostics().onChanged(callback),
    context: {
      apiVersion: CORONA_API_VERSION,
      surfaceName: null,
      href: typeof window.location?.href === 'string' ? window.location.href : null,
      hostReady: false,
    } as CoronaRuntimeContext,
    whenReady: () => client.ready.then(() => runtime.getContext()),
    getSurfaceState: runtimeState.getSnapshot,
    onSurfaceStateChanged: runtimeState.subscribe,
    getContext: () =>
      requestOne<CoronaRuntimeContext>(client, 'runtime.getContext')
        .then((context) => {
          runtime.context = context
          return context
        }),
    explain: async () => {
      const clientDiagnostics = client.getDiagnostics()
      try {
        const hostExplain = toRecord(await requestOne(client, 'runtime.explain'))
        return {
          ...hostExplain,
          client: clientDiagnostics,
        }
      } catch (error) {
        return {
          context: runtime.context,
          client: clientDiagnostics,
          error: serializeError(error),
        }
      }
    },
  }

  const ready = client.ready.then(() => {
    runtime.context = {
      ...runtime.context,
      hostReady: true,
    }
    return runtime.context
  })
  ready.catch(() => undefined)

  const capabilities = {
    get: () => requestOne<CoronaCapabilitySnapshot>(client, 'capabilities.get'),
    list: () => requestOne<string[]>(client, 'capabilities.list'),
    has: (capability: string) =>
      requestOne<boolean>(client, 'capabilities.has', { capability }),
    require: async (capability: string) => {
      await requestOne(client, 'capabilities.require', { capability })
    },
  }

  const permissions = {
    query: (request: { permission: string } | string) =>
      requestOne<CoronaPermissionResult>(client, 'permissions.query', request),
    request: (request: { permission: string } | string) =>
      requestOne<CoronaPermissionResult>(client, 'permissions.request', request),
    revoke: (request: { permission: string } | string) =>
      requestOne<CoronaPermissionResult>(client, 'permissions.revoke', request),
    subscribe: (callback: (payload: unknown) => void) =>
      subscribeRegistryPath(client, 'permissions', 'onChanged', [], callback),
  }

  const agent = {
    sendCommand: (command: unknown) => {
      logChatSendDebug('corona-shim:send-command', summarizeChatCommand(command))
      bridgeOrThrow().postMessage('chat:command', command)
    },
    onSnapshot: (callback: (snapshot: unknown) => void) => {
      const bridge = getBridge()
      if (!bridge) return () => {}
      return bridge.onMessage('chat:snapshot', callback)
    },
    start: (request: unknown) => requestOne(client, 'agent.start', request),
    send: (request: unknown) => requestOne(client, 'agent.send', request),
    steer: (request: unknown) => requestOne(client, 'agent.steer', request),
    stop: (request: unknown) => requestOne(client, 'agent.stop', request),
    resumeTurn: (request: unknown) => requestOne(client, 'agent.resumeTurn', request),
    activeTurnForConversation: (request: unknown) =>
      requestOne(client, 'agent.activeTurnForConversation', request),
    hydrateConversation: (request: unknown) => requestOne(client, 'agent.hydrateConversation', request),
    resumeAdvice: (request: unknown) => requestOne(client, 'agent.resumeAdvice', request),
    dismissResumeWarning: (request: unknown) => requestOne(client, 'agent.dismissResumeWarning', request),
    connectAuth: (request: unknown) => requestOne(client, 'agent.connectAuth', request),
    getSubagents: (request: unknown) => requestOne(client, 'agent.getSubagents', request),
    inspector: (request: unknown) => requestOne(client, 'agent.inspector', request),
    sendSubagentMessage: (request: unknown) => requestOne(client, 'agent.sendSubagentMessage', request),
    getBackgroundTasks: (request: unknown) => requestOne(client, 'agent.getBackgroundTasks', request),
    stopBackgroundTask: (request: unknown) => requestOne(client, 'agent.stopBackgroundTask', request),
    replyToPermission: (request: unknown) => requestOne(client, 'agent.replyToPermission', request),
    replyToPlan: (request: unknown) => requestOne(client, 'agent.replyToPlan', request),
    resolveQuestion: (request: unknown) => requestOne(client, 'agent.resolveQuestion', request),
    resolveApplicationIcon: (request: ChatApplicationIconRequest) =>
      requestOne<string | null>(client, 'agent.resolveApplicationIcon', request),
    onTurnEvents: (turnId: string, callback: (payload: unknown) => void) =>
      client.subscribe('agent.turnEvents', [turnId], callback),
    onTurnEnd: (turnId: string, callback: (payload: unknown) => void) =>
      client.subscribe('agent.turnEnd', [turnId], callback),
    onConversationTurnStarted: (callback: (payload: unknown) => void) =>
      client.subscribe('agent.turnStarted', [], callback),
    onBackgroundTasksChanged: (callback: (payload: unknown) => void) =>
      client.subscribe('agent.backgroundTasksChanged', [], callback),
    onInspectorOpen: (callback: (payload: unknown) => void) => client.subscribe('agent.inspectorOpen', [], callback),
  }

  const projectGitState = createSnapshotState(
    () => Promise.resolve({}),
    (callback: (snapshot: unknown) => void) => client.subscribe('projectGit.onChanged', [], callback),
  )

  const projectGit = {
    ...projectGitState,
    status: (request: unknown) => requestOne(client, 'projectGit.status', request),
    branchDiff: (request: unknown) => requestOne(client, 'projectGit.branchDiff', request),
    branchDiffEnumerate: (request: unknown) => requestOne(client, 'projectGit.branchDiffEnumerate', request),
    branchDiffCancel: (request: unknown) => requestOne(client, 'projectGit.branchDiffCancel', request),
    branchDiffPathSummary: (request: unknown) => requestOne(client, 'projectGit.branchDiffPathSummary', request),
    branchDiffFile: (request: unknown) => requestOne(client, 'projectGit.branchDiffFile', request),
    branchDiffFiles: (request: unknown) => requestOne(client, 'projectGit.branchDiffFiles', request),
    turnDiffEnumerate: (request: unknown) => requestOne(client, 'projectGit.turnDiffEnumerate', request),
    turnDiffFiles: (request: unknown) => requestOne(client, 'projectGit.turnDiffFiles', request),
    openFile: (request: unknown) => requestOne(client, 'projectGit.openFile', request),
    watchChanges: (request: unknown) => requestOne(client, 'projectGit.watchChanges', request),
    unwatchChanges: (request: unknown) => requestOne(client, 'projectGit.unwatchChanges', request),
    checkoutBranch: (request: unknown) => requestOne(client, 'projectGit.checkoutBranch', request),
    createAndCheckoutBranch: (request: unknown) => requestOne(client, 'projectGit.createAndCheckoutBranch', request),
    commitAndCheckoutBranch: (request: unknown) => requestOne(client, 'projectGit.commitAndCheckoutBranch', request),
    reportHeightTrace: (payload: Record<string, unknown>) => {
      void client.request('projectGit.reportHeightTrace', payload)
    },
    onChanged: (callback: (payload: unknown) => void) =>
      client.subscribe('projectGit.onChanged', [], callback),
  }

  const projectSettingsState = createSnapshotState(
    () => Promise.resolve({}),
    (callback: (snapshot: unknown) => void) => client.subscribe('projectSettings.onChanged', [], callback),
  )

  const projectSettings = {
    ...projectSettingsState,
    get: (request: unknown) => requestOne(client, 'projectSettings.get', request),
    updateLocal: (request: unknown) => requestOne(client, 'projectSettings.updateLocal', request),
    resetLocal: (request: unknown) => requestOne(client, 'projectSettings.resetLocal', request),
    openFile: (request: unknown) => requestOne(client, 'projectSettings.openFile', request),
    onChanged: (callback: (payload: unknown) => void) =>
      client.subscribe('projectSettings.onChanged', [], callback),
  }

  const worktrees = {
    getSetup: (request: BrowserShellWorktreeSetupRequest) =>
      requestOne<BrowserShellWorktreeSetupResponse>(client, getCoronaActionPath('worktrees', 'getSetup'), request),
    runSetup: (request: BrowserShellWorktreeSetupRequest) =>
      requestOne<BrowserShellWorktreeSetupResponse>(client, getCoronaActionPath('worktrees', 'runSetup'), request),
  }

  const terminalClient = terminalBridgeClient(client)
  const terminalState = createSnapshotState(
    () => requestOne(terminalClient, 'terminal.list'),
    () => () => {},
  )

  const terminal = {
    ...terminalState,
    start: (request: unknown) => requestOne(terminalClient, 'terminal.start', request),
    write: (request: unknown) => requestOne(terminalClient, 'terminal.write', request),
    resize: (request: unknown) => requestOne(terminalClient, 'terminal.resize', request),
    setOutputPaused: (request: unknown) => requestOne(terminalClient, 'terminal.setOutputPaused', request),
    runProjectScript: (request: unknown) => requestOne(terminalClient, 'terminal.runProjectScript', request),
    stop: (request: unknown) => requestOne(terminalClient, 'terminal.stop', request),
    stopSession: (request: unknown) => requestOne(terminalClient, 'terminal.stopSession', request),
    list: (request?: unknown) => requestOne(terminalClient, 'terminal.list', request),
    onData: (terminalId: string, callback: (payload: unknown) => void) =>
      terminalClient.subscribe('terminal.onData', [terminalId], callback),
    onState: (terminalId: string, callback: (payload: unknown) => void) =>
      terminalClient.subscribe('terminal.onState', [terminalId], callback),
  }

  const settings = createSnapshotState(
    () => requestOne<Record<string, unknown>>(client, 'settings.getPreferences'),
    (callback: (snapshot: Record<string, unknown>) => void) =>
      client.subscribe('settings.onPreferencesUpdated', [], (payload) => callback(toRecord(payload))),
  )
  const settingsApi = {
    ...settings,
    getPreferences: settings.getSnapshot,
    updatePreferences: (updates: Record<string, unknown>) =>
      requestOne<Record<string, unknown>>(client, 'settings.updatePreferences', updates),
    onPreferencesUpdated: settings.subscribe,
  }

  const skillsState = createSnapshotState(
    () => client.request('skills.load'),
    (callback: (snapshot: unknown) => void) =>
      client.subscribe('skills.onChanged', [], () => {
        void client.request('skills.load').then(callback)
      }),
  )
  const skills = {
    ...skillsState,
    load: () => client.request('skills.load'),
    get: (skillId: string) => client.request('skills.get', skillId),
    onChanged: (callback: () => void) =>
      client.subscribe('skills.onChanged', [], () => callback()),
  }

  const tabs = {
    ...createRegistryState(client, 'tabs', () => requestOne(client, 'tabs.getSnapshot')),
    list: () => requestOne(client, 'tabs.list'),
    get: (request: unknown) => requestOne(client, 'tabs.get', request),
    create: (request: unknown) => requestOne(client, 'tabs.create', request),
    activate: (request: unknown) => requestOne(client, 'tabs.activate', request),
    update: (request: unknown) => requestOne(client, 'tabs.update', request),
    move: (request: unknown) => requestOne(client, 'tabs.move', request),
    close: (request: unknown) => requestOne(client, 'tabs.close', request),
    duplicate: (request: unknown) => requestOne(client, 'tabs.duplicate', request),
    navigate: (request: unknown) => requestOne(client, 'tabs.navigate', request),
    reload: (request: unknown) => requestOne(client, 'tabs.reload', request),
    goBack: (request: unknown) => requestOne(client, 'tabs.goBack', request),
    goForward: (request: unknown) => requestOne(client, 'tabs.goForward', request),
    stop: (request: unknown) => requestOne(client, 'tabs.stop', request),
    group: (request: unknown) => requestOne(client, 'tabs.group', request),
    ungroup: (request: unknown) => requestOne(client, 'tabs.ungroup', request),
    updateGroup: (request: unknown) => requestOne(client, 'tabs.updateGroup', request),
    moveGroup: (request: unknown) => requestOne(client, 'tabs.moveGroup', request),
    getSession: () => requestMany(client, 'tabs.getSession'),
    getSessionWindow: (request?: unknown) => requestOne(client, 'tabs.getSessionWindow', request),
    getSessionWindows: () => requestMany(client, 'tabs.getSessionWindows'),
    setSessionWindow: (request: unknown) => requestOne(client, 'tabs.setSessionWindow', request),
    getRecentlyClosed: () => requestMany(client, 'tabs.getRecentlyClosed'),
    getSavedGroups: () => requestMany(client, 'tabs.getSavedGroups'),
    openSavedGroup: (request: unknown) => requestOne(client, 'tabs.openSavedGroup', request),
    removeSavedGroup: (request: unknown) => requestOne(client, 'tabs.removeSavedGroup', request),
  }

  const credentials = {
    getSuggestions: (request: unknown) =>
      requestOne(client, 'credentials.getSuggestions', credentialSuggestionRequest(request)),
    choose: (request: unknown) => requestOne(client, 'credentials.choose', credentialChoiceRequest(request)),
    fill: (request: unknown) => requestOne(client, 'credentials.fill', credentialFillRequest(request)),
  }

  const windows = {
    ...createRegistryState(client, 'windows', () => requestOne(client, 'windows.getSnapshot')),
    list: () => requestMany(client, 'windows.list'),
    get: (request: unknown) => requestOne(client, 'windows.get', request),
    focus: (request: unknown) => requestOne(client, 'windows.focus', request),
    update: (request: unknown) => requestOne(client, 'windows.update', request),
  }

  const profiles = {
    ...createRegistryState(client, 'profiles', () => requestMany(client, 'profiles.list')),
    list: () => requestMany(client, 'profiles.list'),
    getCurrent: () => requestMany(client, 'profiles.getCurrent'),
    openWindow: (profileId: string) => client.request('profiles.openWindow', profileId),
    switch: (profileId: string) => client.request('profiles.switch', profileId),
  }

  const commands = {
    ...createRegistryState(client, 'commands', () => requestOne(client, 'commands.list')),
    list: (request?: unknown) => requestOne(client, 'commands.list', request),
    execute: (request: unknown) => requestOne(client, 'commands.execute', request),
  }

  const workspace = {
    ...createRegistryState(client, 'workspace', () => requestMany(client, 'workspace.getSnapshot')),
    listRecent: () => requestMany(client, 'workspace.listRecent'),
    recordRecent: (request: unknown) => requestOne(client, 'workspace.recordRecent', request),
    removeRecent: (request: unknown) => requestOne(client, 'workspace.removeRecent', request),
    clearRecent: () => requestMany(client, 'workspace.clearRecent'),
  }

  const views = {
    ...createRegistryActionDomain(client, 'views', ['create', 'focus', 'close', 'update']),
    openSettings: (options?: { section?: string }) => requestOne(client, 'views.openSettings', options),
  }

  const clipboard = createRegistryActionDomain(client, 'clipboard', ['writeText'])
  const fs = createRegistryActionDomain(client, 'fs', ['read', 'list', 'stat', 'watch', 'write', 'delete'])

  const debugLog = (payload: BrowserShellDebugLogPayload) =>
    client.request('debugLog.record', payload) as Promise<boolean>

  const state = {
    create: createCoronaLiveState,
  }

  const root = window as CoronaExtensionWindow
  root.chrome = root.chrome ?? {}
  const coronaApi = {
    ...(toRecord(root.chrome.corona)),
    get ready() {
      if (!client.isReady()) return ready
      runtime.context = { ...runtime.context, hostReady: true }
      return Promise.resolve(runtime.context)
    },
    runtime,
    capabilities,
    permissions,
    state,
    views,
    clipboard,
    tabs,
    credentials,
    windows,
    profiles,
    commands,
    workspace,
    fs,
    agent,
    projectGit,
    projectSettings,
    worktrees,
    diffs: projectGit,
    terminal,
    settings: settingsApi,
    skills,
    debugLog,
    request: client.request,
  }
  root.chrome.corona = coronaApi
  Reflect.deleteProperty(root.chrome, 'radius')

  const existingBrowserShell = root.browserShell ?? {}
  root.browserShell = {
    ...existingBrowserShell,
    dialogPlayground: existingBrowserShell.dialogPlayground ?? ({
      show: (request: DialogPlaygroundRequest) => requestOne<DialogPlaygroundResult>(client, 'dialogPlayground.show', request),
      cancel: () => requestOne<boolean>(client, 'dialogPlayground.cancel', {}),
    } satisfies DialogPlaygroundPageApi),
    getSettingsPreferences: existingBrowserShell.getSettingsPreferences ?? settingsApi.getPreferences,
    updateSettingsPreferences: existingBrowserShell.updateSettingsPreferences ?? settingsApi.updatePreferences,
    onSettingsPreferencesUpdated: existingBrowserShell.onSettingsPreferencesUpdated ?? settingsApi.onPreferencesUpdated,
    getChatModelFavorites: existingBrowserShell.getChatModelFavorites ?? (() => requestOne<Record<string, unknown>>(client, 'settings.getChatModelFavorites')),
    updateChatModelFavorite: existingBrowserShell.updateChatModelFavorite ?? ((key: string, favorite: boolean) => requestOne<Record<string, unknown>>(client, 'settings.updateChatModelFavorite', { key, favorite })),
    onChatModelFavoritesUpdated: existingBrowserShell.onChatModelFavoritesUpdated ?? ((callback: (preferences: Record<string, unknown>) => void) => client.subscribe('settings.onChatModelFavoritesUpdated', [], payload => callback(toRecord(payload)))),
    getKeybindingsSnapshot: existingBrowserShell.getKeybindingsSnapshot ?? (() => requestOne<BrowserKeybindingsSnapshot>(client, 'settings.getKeybindings')),
    onKeybindingsUpdated: existingBrowserShell.onKeybindingsUpdated ?? ((callback: (snapshot: BrowserKeybindingsSnapshot) => void) =>
      client.subscribe('settings.onKeybindingsUpdated', [], payload => callback(payload as BrowserKeybindingsSnapshot))),
    onBrowserShortcut: existingBrowserShell.onBrowserShortcut ?? onBrowserShortcutFromContentViewPage,
    setKeybindingConflictPolicy: existingBrowserShell.setKeybindingConflictPolicy ?? (() => Promise.resolve()),
    openSettings: existingBrowserShell.openSettings ?? ((options?: { section?: string }) => {
      bridgeOrThrow().postMessage('chat:command', {
        type: 'open-settings',
        ...(options?.section ? { section: options.section } : {}),
      })
      return Promise.resolve()
    }),
    chatPermissionReply: existingBrowserShell.chatPermissionReply ?? ((payload: unknown) =>
      requestOne(client, 'agent.replyToPermission', payload)),
    chatQuestionResolve: existingBrowserShell.chatQuestionResolve ?? ((payload: unknown) =>
      requestOne(client, 'agent.resolveQuestion', payload)),
    chatPlanReply: existingBrowserShell.chatPlanReply ?? ((payload: unknown) =>
      requestOne(client, 'agent.replyToPlan', payload)),
    // Full-page chat has no browser-shell preload; use the existing ContentView
    // request transport while preserving the direct preload on host surfaces.
    resolveChatApplicationIcon: existingBrowserShell.resolveChatApplicationIcon ?? agent.resolveApplicationIcon,
    // Preview frames land in the host renderer, which forwards this chat's.
    browserHarnessPreview: existingBrowserShell.browserHarnessPreview ?? {
      resumeVisibility: (request: import('@shared/browser-harness/preview-contracts').BrowserHarnessPreviewResumeRequest) =>
        requestOne<import('@shared/browser-harness/preview-contracts').BrowserHarnessPreviewResumeResponse | null>(client, 'agent.resumeBrowserPreview', request),
      onFrame: (callback: (frame: BrowserHarnessPreviewFrame) => void) =>
        client.subscribe('agent.browserPreview', ['frame'], (payload) => callback(payload as BrowserHarnessPreviewFrame)),
      onEnd: (callback: (event: BrowserHarnessPreviewEnd) => void) =>
        client.subscribe('agent.browserPreview', ['end'], (payload) => callback(payload as BrowserHarnessPreviewEnd)),
      onVisibility: (callback: (event: BrowserHarnessPreviewVisibility) => void) =>
        client.subscribe('agent.browserPreview', ['visibility'], (payload) => callback(payload as BrowserHarnessPreviewVisibility)),
      focusTarget: (webContentsId: number) =>
        requestOne<boolean>(client, 'agent.focusBrowserPreviewTarget', { webContentsId }),
    },
    cloudVms: existingBrowserShell.cloudVms ?? {
      list: () => requestOne(client, 'agent.cloudVmAction', { op: 'list' }),
      listMachines: () => requestOne(client, 'agent.cloudVmAction', { op: 'listMachines' }),
      create: (input: { name?: string; identityTier?: 'agent_only' | 'subset' | 'full' }) =>
        requestOne(client, 'agent.cloudVmAction', { op: 'create', ...input }),
      wake: (vmId: string) => requestOne<boolean>(client, 'agent.cloudVmAction', { op: 'wake', vmId }),
      stop: (vmId: string) => requestOne<boolean>(client, 'agent.cloudVmAction', { op: 'stop', vmId }),
      delete: (vmId: string) => requestOne<boolean>(client, 'agent.cloudVmAction', { op: 'delete', vmId }),
      getHealth: (vmId: string) => requestOne(client, 'agent.cloudVmAction', { op: 'getHealth', vmId }),
      getConversationMachine: (conversationId: string) =>
        requestOne(client, 'agent.cloudVmAction', { op: 'getConversationMachine', conversationId }),
      setInitialMachine: (input: {
        conversationId: string
        kind: 'local' | 'other-mac' | 'cloud-mac'
        name?: string
        target?: string
        vmId?: string
      }) => requestOne(client, 'agent.cloudVmAction', { op: 'setInitialMachine', ...input }),
      getTurnCredentials: (vmId: string) => requestOne(client, 'agent.cloudVmAction', { op: 'getTurnCredentials', vmId }),
      openWebRtcOffer: (input: { vmId: string; sdp: string }) =>
        requestOne(client, 'agent.cloudVmAction', { op: 'openWebRtcOffer', ...input }),
      sendWebRtcIce: (input: { sessionId: string; candidate: Record<string, unknown> }) =>
        requestOne<boolean>(client, 'agent.cloudVmAction', { op: 'sendWebRtcIce', ...input }),
      closeWebRtcSession: (sessionId: string) =>
        requestOne<boolean>(client, 'agent.cloudVmAction', { op: 'closeWebRtcSession', sessionId }),
      launchGuestRadius: (vmId: string) => requestOne<boolean>(client, 'agent.cloudVmAction', { op: 'launchGuestRadius', vmId }),
      getSession: (conversationId: string) => requestOne(client, 'agent.cloudVmAction', { op: 'getSession', conversationId }),
      attachConversation: (input: { conversationId: string; vmId: string; vmName: string }) =>
        requestOne(client, 'agent.cloudVmAction', { op: 'attachConversation', ...input }),
      detachConversation: (conversationId: string) =>
        requestOne<boolean>(client, 'agent.cloudVmAction', { op: 'detachConversation', conversationId }),
      setKeyboardCapture: (active: boolean) =>
        requestOne<boolean>(client, 'agent.cloudVmAction', { op: 'setKeyboardCapture', active }),
      getEnvironmentStatus: (projectPath: string) =>
        requestOne<import('@shared/cloud-agents/viewer-contracts').CloudEnvStatusSummary>(
          client,
          'agent.cloudVmAction',
          { op: 'getEnvironmentStatus', projectPath },
        ),
      prepareEnvironmentReview: (projectPath: string) =>
        requestOne<import('@shared/cloud-agents/viewer-contracts').CloudEnvReviewDraft>(
          client,
          'agent.cloudVmAction',
          { op: 'prepareEnvironmentReview', projectPath },
        ),
      saveEnvironmentReview: (request: import('@shared/cloud-agents/viewer-contracts').CloudEnvSaveRequest) =>
        requestOne<import('@shared/cloud-agents/viewer-contracts').CloudEnvSaveResult>(
          client,
          'agent.cloudVmAction',
          { op: 'saveEnvironmentReview', request },
        ),
      bindEnvironmentToVm: (request: import('@shared/cloud-agents/viewer-contracts').CloudEnvBindVmRequest) =>
        requestOne<import('@shared/cloud-agents/viewer-contracts').CloudEnvBindVmResult>(
          client,
          'agent.cloudVmAction',
          { op: 'bindEnvironmentToVm', request },
        ),
      onSessionChanged: (callback: (event: import('@shared/cloud-agents/viewer-contracts').CloudVmViewerSession) => void) =>
        client.subscribe('agent.cloudVm', ['session'], (payload) =>
          callback(payload as import('@shared/cloud-agents/viewer-contracts').CloudVmViewerSession)),
      onMachineChanged: (callback: (event: import('@shared/cloud-agents/viewer-contracts').ConversationMachineState) => void) =>
        client.subscribe('agent.cloudVm', ['machine'], (payload) =>
          callback(payload as import('@shared/cloud-agents/viewer-contracts').ConversationMachineState)),
      onWebRtcIce: (callback: (event: import('@shared/cloud-agents/viewer-contracts').CloudVmWebRtcIceEvent) => void) =>
        client.subscribe('agent.cloudVm', ['ice'], (payload) =>
          callback(payload as import('@shared/cloud-agents/viewer-contracts').CloudVmWebRtcIceEvent)),
    },
    debugLog: existingBrowserShell.debugLog ?? debugLog,
    writeClipboardText: existingBrowserShell.writeClipboardText ?? ((text: string) =>
      requestOne<boolean>(client, 'clipboard.writeText', { text })),
    // The radius-core contentview preload exposes webUtils.getPathForFile so
    // internal pages can resolve dropped Files to absolute paths.
    getPathForFile: existingBrowserShell.getPathForFile ?? root.radiusGetPathForFile,
    readTextFile: existingBrowserShell.readTextFile ?? ((request: unknown) => requestOne(client, 'fs.read', request)),
    visualizations: existingBrowserShell.visualizations ?? {
      load: (request: unknown) => requestOne(client, 'chat.visualizationLoad', request),
      saveState: (request: unknown) => requestOne(client, 'chat.visualizationSaveState', request),
      prepareFrame: (request: unknown) => requestOne(client, 'chat.visualizationPrepareFrame', request),
      releaseFrame: (request: unknown) => requestOne(client, 'chat.visualizationReleaseFrame', request),
    },
    writeTextFile: existingBrowserShell.writeTextFile ?? ((request: unknown) => requestOne(client, 'fs.write', request)),
    listWorkspaceFiles: existingBrowserShell.listWorkspaceFiles ?? ((request: unknown) => requestOne(client, 'fs.list', request)),
    skills: existingBrowserShell.skills ?? skills,
    projectGit: existingBrowserShell.projectGit ?? projectGit,
    projectSettings: existingBrowserShell.projectSettings ?? projectSettings,
    worktrees: existingBrowserShell.worktrees ?? worktrees,
    // Prefer the direct contentview preload terminal bridge when it exists.
    // Main fans terminal events out to contentview WebContents, so direct
    // listeners survive host-renderer subscription churn in fullscreen tabs.
    terminal: existingBrowserShell.terminal ?? terminal,
  }
}
