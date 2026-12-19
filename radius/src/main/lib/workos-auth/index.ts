import { app, BrowserWindow, shell } from 'electron'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { promisify } from 'node:util'

import {
  WORKOS_AUTH_CHANGED_EVENT,
  type BrowserShellWorkOSAuthActionResult,
  type BrowserShellWorkOSAuthPasswordRequest,
  type BrowserShellWorkOSAuthPasswordResult,
  type BrowserShellWorkOSAuthSession,
  type BrowserShellWorkOSAuthSignInRequest,
  type BrowserShellWorkOSAuthVerifyEmailRequest,
  type BrowserShellWorkOSAuthPendingEmailVerification,
} from '@shared/workos-auth/contracts'

import {
  clearSession,
  getLogoutUrl,
  getSession,
  getSessionId,
  getSignInUrl,
  handleCallbackUrl,
  isWorkOSAuthCallbackUrl,
  isWorkOSAuthConfigured,
  isWorkOSAuthSavedSignInUnreadable,
  passwordSignIn,
  passwordSignUp,
  setWorkOSAuthStoreReadRecoveredListener,
  verifyEmail,
  WORKOS_AUTH_PROTOCOL,
  workOSAuthUserFacingErrorMessage,
  type WorkOSAuthCallbackResult,
} from './auth'
import {
  registerWorkOSAuthIpcHandlers as registerWorkOSAuthIpcAdapters,
  type WorkOSAuthIpcHandlers,
} from './ipc-handlers'
import {
  getWorkOSAuthDebugContext,
  runWithWorkOSAuthDebugContext,
  workOSAuthDebug,
  type WorkOSAuthDebugContext,
} from './debug'

import {
  createScopedVmAuthSession,
  resolveActiveScopedVmClaims,
} from './scoped-vm-session'

export { isWorkOSAuthCallbackUrl, isWorkOSAuthConfigured, WORKOS_AUTH_PROTOCOL } from './auth'
export { getAccessToken as getWorkOSAuthAccessToken, type WorkOSAuthCallbackResult } from './auth'
export {
  hasScopedVmScope,
  isControlActionForbiddenInVm,
  resolveActiveScopedVmClaims,
  verifyScopedVmToken,
} from './scoped-vm-session'

export type WorkOSAuthWindowResult =
  | { type: 'success'; callbackUrl: string }
  | { type: 'canceled' }
  | { type: 'error'; error: string }

export type WorkOSAuthWindowOptions = WorkOSAuthDebugContext & {
  focusSourceWindowOnClose?: boolean
  signal?: AbortSignal
}

type WorkOSAuthRuntime = {
  onChanged?: () => void
  /** Quit and reopen Radius. Only called while the saved sign-in is unreadable. */
  restartApp?: () => void
  openAuthWindow?: (
    authorizationUrl: string,
    options?: WorkOSAuthWindowOptions,
  ) => Promise<WorkOSAuthWindowResult>
}

type WorkOSAuthCallbackOptions = {
  focusFirstWindowOnSuccess?: boolean
  openInDefaultBrowser?: boolean
  onExternalCallback?: (result: WorkOSAuthCallbackResult) => void
}

type WorkOSAuthSignInOptions = {
  focusFirstWindowOnCallback?: boolean
  openInDefaultBrowser?: boolean
  onExternalCallback?: WorkOSAuthCallbackOptions['onExternalCallback']
  signal?: AbortSignal
  surface?: WorkOSAuthDebugContext['surface']
}

type WorkOSAuthAuthorizationLaunchResult =
  | { type: 'callback'; callbackUrl: string }
  | { type: 'external-browser' }
  | { type: 'canceled' }
  | { type: 'error'; error: string }

let runtime: WorkOSAuthRuntime = {}
const execFileAsync = promisify(execFile)
const AUTH_BYPASS_ENABLED = process.env.RADIUS_AUTH_BYPASS === '1' && !app.isPackaged
const LOGOUT_HTTP_TIMEOUT_MS = 10_000
const HANDLED_CALLBACK_TTL_MS = 60_000
const handledWorkOSAuthCallbackUrls = new Map<string, number>()
let externalAuthAttempt: {
  state: string
  context: WorkOSAuthDebugContext
  options: WorkOSAuthCallbackOptions
} | undefined

function authDebug(event: string, detail: Record<string, unknown> = {}): void {
  workOSAuthDebug(event, detail)
}

function createAuthBypassSession(): BrowserShellWorkOSAuthSession {
  return {
    authenticated: true,
    expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    pendingEmailVerification: null,
    sessionId: 'radius-auth-bypass',
    user: {
      email: 'dev@radius.local',
      emailVerified: true,
      firstName: 'Radius',
      id: 'radius-auth-bypass-user',
      lastName: 'Dev',
    },
  }
}

function pruneHandledWorkOSAuthCallbackUrls(now = Date.now()): void {
  for (const [url, expiresAt] of handledWorkOSAuthCallbackUrls) {
    if (expiresAt <= now) handledWorkOSAuthCallbackUrls.delete(url)
  }
}

function rememberHandledWorkOSAuthCallbackUrl(url: string): void {
  if (!isWorkOSAuthCallbackUrl(url)) return
  handledWorkOSAuthCallbackUrls.set(url, Date.now() + HANDLED_CALLBACK_TTL_MS)
}

export function shouldHandleWorkOSAuthOpenUrlCallback(url: string): boolean {
  if (!isWorkOSAuthCallbackUrl(url)) return false
  pruneHandledWorkOSAuthCallbackUrls()
  authDebug('callback-url:open-url-received', {
    handledCallbackCount: handledWorkOSAuthCallbackUrls.size,
  })

  if (handledWorkOSAuthCallbackUrls.has(url)) {
    authDebug('callback-url:open-url-ignored-already-handled')
    return false
  }

  return true
}

function isDefaultAppProcess(): boolean {
  return Boolean((process as NodeJS.Process & { defaultApp?: boolean }).defaultApp)
}

function errorMessage(error: unknown): string {
  return workOSAuthUserFacingErrorMessage(error)
}

function describeActionError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { error: String(error) }
  const withCause = error as Error & { cause?: unknown; code?: string }
  return {
    name: error.name,
    message: error.message,
    code: withCause.code,
    cause: withCause.cause instanceof Error
      ? {
          name: withCause.cause.name,
          message: withCause.cause.message,
          code: (withCause.cause as Error & { code?: string }).code,
        }
      : withCause.cause,
  }
}

function authNavigationUrlSummary(rawUrl: string): Record<string, unknown> {
  try {
    const parsed = new URL(rawUrl)
    return {
      protocol: parsed.protocol,
      origin: parsed.origin === 'null' ? undefined : parsed.origin,
      host: parsed.host,
      pathname: parsed.pathname,
      queryKeys: Array.from(parsed.searchParams.keys()),
      isWorkOSCallback: isWorkOSAuthCallbackUrl(rawUrl),
    }
  } catch {
    return {
      invalidUrl: true,
      isWorkOSCallback: false,
    }
  }
}

function authWindowSummary(window: BrowserWindow): Record<string, unknown> {
  const destroyed = window.isDestroyed()
  const webContentsDestroyed = destroyed || window.webContents.isDestroyed()
  return {
    windowId: window.id,
    webContentsId: webContentsDestroyed ? null : window.webContents.id,
    destroyed,
    webContentsDestroyed,
    visible: destroyed ? null : window.isVisible(),
    focused: destroyed ? null : window.isFocused(),
    minimized: destroyed ? null : window.isMinimized(),
    url: webContentsDestroyed ? null : authNavigationUrlSummary(window.webContents.getURL()),
  }
}

function authWindowSnapshot(): Record<string, unknown>[] {
  return BrowserWindow.getAllWindows().map(authWindowSummary)
}

function focusFirstWindow(): void {
  const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  authDebug('window:focus-first:resolve', {
    selectedWindowId: window?.id ?? null,
    windows: authWindowSnapshot(),
  })
  if (!window || window.isDestroyed()) {
    authDebug('window:focus-first:skip', { reason: 'missing-or-destroyed' })
    return
  }
  if (window.isMinimized()) window.restore()
  window.focus()
  authDebug('window:focus-first:complete', authWindowSummary(window))
}

async function emitWorkOSAuthChanged(): Promise<void> {
  const startedAt = Date.now()
  authDebug('auth-changed:start', { windows: authWindowSnapshot() })
  const session = await getSession()
  authDebug('auth-changed:emit', {
    authenticated: session.authenticated,
    sessionId: session.sessionId,
    windowCount: BrowserWindow.getAllWindows().length,
    windows: authWindowSnapshot(),
  })
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      authDebug('auth-changed:window-skip', {
        windowId: window.id,
        reason: 'destroyed',
      })
      continue
    }
    authDebug('auth-changed:window-send:start', authWindowSummary(window))
    try {
      window.webContents.send(WORKOS_AUTH_CHANGED_EVENT, session)
      authDebug('auth-changed:window-send:complete', authWindowSummary(window))
    } catch (error) {
      authDebug('auth-changed:window-send:failed', {
        ...authWindowSummary(window),
        ...describeActionError(error),
      })
      throw error
    }
  }
  authDebug('auth-changed:runtime-callback:start', {
    hasCallback: Boolean(runtime.onChanged),
    windows: authWindowSnapshot(),
  })
  runtime.onChanged?.()
  authDebug('auth-changed:complete', {
    elapsedMs: Date.now() - startedAt,
    windows: authWindowSnapshot(),
  })
}

/**
 * Hand pending OAuth email verification to the renderer AuthGate, which owns
 * the code-entry UI. Broadcast it as an unauthenticated session so existing
 * auth-changed subscribers can show the verify-email step.
 */
export function handOffWorkOSAuthPendingEmailVerification(
  pendingEmailVerification: BrowserShellWorkOSAuthPendingEmailVerification,
): void {
  handOffWorkOSAuthSignInState({ pendingEmailVerification })
}

function handOffWorkOSAuthSignInState(
  state: Pick<BrowserShellWorkOSAuthSession, 'pendingEmailVerification' | 'signInError'>,
): void {
  const session: BrowserShellWorkOSAuthSession = {
    authenticated: false,
    user: null,
    expiresAt: null,
    sessionId: null,
    ...state,
  }
  authDebug('auth-changed:sign-in-result', {
    provider: state.pendingEmailVerification?.provider,
    hasError: Boolean(state.signInError),
    windows: authWindowSnapshot(),
  })
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue
    window.webContents.send(WORKOS_AUTH_CHANGED_EVENT, session)
  }
  focusFirstWindow()
}

export function registerWorkOSAuthProtocol(): void {
  if (!isWorkOSAuthConfigured()) {
    authDebug('protocol:register:skipped-unconfigured')
    return
  }
  if (isDefaultAppProcess() && process.argv.length >= 2) {
    authDebug('protocol:register-default-app', {
      protocol: WORKOS_AUTH_PROTOCOL,
      execPath: process.execPath,
      appPath: resolve(process.argv[1]),
    })
    app.setAsDefaultProtocolClient(WORKOS_AUTH_PROTOCOL, process.execPath, [resolve(process.argv[1])])
    return
  }
  authDebug('protocol:register', {
    protocol: WORKOS_AUTH_PROTOCOL,
    execPath: process.execPath,
  })
  app.setAsDefaultProtocolClient(WORKOS_AUTH_PROTOCOL)
}

export async function getWorkOSAuthSession(options: { rejectIfUnavailable?: boolean } = {}): Promise<BrowserShellWorkOSAuthSession> {
  if (AUTH_BYPASS_ENABLED) return createAuthBypassSession()
  // Packaged cloud VMs authenticate with a KMS-signed Scoped VM Token (never a raw WorkOS token).
  const vmClaims = resolveActiveScopedVmClaims()
  if (vmClaims && vmClaims.scopes.includes('vm:onboarding_bypass')) {
    return createScopedVmAuthSession(vmClaims)
  }
  return getSession(options)
}

async function openWorkOSAuthorizationUrl(
  url: string,
  options: WorkOSAuthSignInOptions = {},
): Promise<WorkOSAuthAuthorizationLaunchResult> {
  if (options.signal?.aborted) return { type: 'canceled' }
  if (runtime.openAuthWindow && !options.openInDefaultBrowser) {
    const context = getWorkOSAuthDebugContext()
    authDebug('sign-in:radius-window:start', {
      ...authNavigationUrlSummary(url),
      focusSourceWindowOnClose: options.focusFirstWindowOnCallback !== false,
      windows: authWindowSnapshot(),
    })
    const result = await runtime.openAuthWindow(url, {
      ...context,
      focusSourceWindowOnClose: options.focusFirstWindowOnCallback !== false,
      signal: options.signal,
    })
    authDebug('sign-in:radius-window:result', {
      type: result.type,
      hasCallbackUrl: result.type === 'success',
      error: result.type === 'error' ? result.error : undefined,
      windows: authWindowSnapshot(),
    })
    if (result.type === 'success') {
      return { type: 'callback', callbackUrl: result.callbackUrl }
    }
    return result
  }

  const navigationUrl = new URL(url)
  // Provider retries can first visit WorkOS logout, which wraps the authorization URL.
  const returnTo = navigationUrl.searchParams.get('return_to')
  const state = (returnTo ? new URL(returnTo) : navigationUrl).searchParams.get('state')
  const attempt = state ? {
    state,
    context: getWorkOSAuthDebugContext(),
    options: {
      focusFirstWindowOnSuccess: options.focusFirstWindowOnCallback,
      onExternalCallback: options.onExternalCallback,
    },
  } : undefined
  externalAuthAttempt = attempt
  authDebug('sign-in:external-browser:start', authNavigationUrlSummary(url))
  try {
    // A signed-out Radius cannot present its own browser tab during sign-in.
    if (process.platform === 'darwin' && app.isDefaultProtocolClient('https')) {
      authDebug('sign-in:external-browser:radius-is-default')
      await execFileAsync('/usr/bin/open', ['-b', 'com.apple.Safari', url])
    } else {
      await shell.openExternal(url)
    }
  } catch {
    if (externalAuthAttempt === attempt) externalAuthAttempt = undefined
    authDebug('sign-in:external-browser:failed')
    return { type: 'error', error: 'Radius could not open a browser for sign-in.' }
  }
  if (options.signal?.aborted) return { type: 'canceled' }
  authDebug('sign-in:external-browser:opened')
  return { type: 'external-browser' }
}

export async function signInToWorkOSAuth(
  request: BrowserShellWorkOSAuthSignInRequest = {},
  options: WorkOSAuthSignInOptions = {},
): Promise<BrowserShellWorkOSAuthActionResult> {
  if (!isWorkOSAuthConfigured()) {
    return { success: false, error: 'Radius account sign-in is disabled in this build.' }
  }
  // Radius running inside a Cloud Mac is already linked to the user via its
  // KMS-signed Scoped VM Token; never open an interactive WorkOS sign-in prompt.
  const vmClaims = resolveActiveScopedVmClaims()
  if (vmClaims && vmClaims.scopes.includes('vm:onboarding_bypass')) {
    return {
      success: true,
      session: createScopedVmAuthSession(vmClaims),
    }
  }
  const provider = request.provider ?? 'authkit'
  const context: WorkOSAuthDebugContext = {
    attemptId: request.debugRequestId?.trim() || `oauth-${randomUUID()}`,
    provider,
    surface: options.surface
      ?? (options.focusFirstWindowOnCallback === false ? 'nux' : 'general'),
  }
  return await runWithWorkOSAuthDebugContext(context, async () => {
    const startedAt = Date.now()
    authDebug('sign-in:attempt-created', {
      hasRuntimeAuthWindow: Boolean(runtime.openAuthWindow),
      focusFirstWindowOnCallback: options.focusFirstWindowOnCallback !== false,
      windows: authWindowSnapshot(),
    })
    try {
    authDebug('sign-in:start', {
      provider,
      launchStrategy: runtime.openAuthWindow && !options.openInDefaultBrowser ? 'radius-window' : 'external-browser',
      hasLoginHint: Boolean(request.loginHint?.trim()),
      screenHint: request.screenHint,
    })
    const url = await getSignInUrl(request)
    const parsedUrl = new URL(url)
    authDebug('sign-in:url-ready', {
      authorizationOrigin: parsedUrl.origin,
      authorizationPath: parsedUrl.pathname,
      authorizationSearchParams: Array.from(parsedUrl.searchParams.keys()),
    })

    const launchResult = await openWorkOSAuthorizationUrl(url, options)
    if (launchResult.type === 'external-browser') {
      return { success: true, pendingExternalBrowser: true }
    }
    if (launchResult.type === 'canceled') {
      return { success: false, error: 'Sign-in was canceled.' }
    }
    if (launchResult.type === 'error') {
      return { success: false, error: launchResult.error }
    }

    const callbackResult = await handleWorkOSAuthCallbackUrl(launchResult.callbackUrl, {
      focusFirstWindowOnSuccess: options.focusFirstWindowOnCallback,
    })
    authDebug('sign-in:callback-result', {
      success: callbackResult.success,
      error: callbackResult.success ? undefined : callbackResult.error,
      hasRetryExternalUrl: callbackResult.success ? false : Boolean(callbackResult.retryExternalUrl),
    })
    if (callbackResult.success) {
      authDebug('sign-in:complete', {
        success: true,
        elapsedMs: Date.now() - startedAt,
        windows: authWindowSnapshot(),
      })
      return { success: true, session: callbackResult.session }
    }
    if (callbackResult.retryExternalUrl && !runtime.openAuthWindow) {
      return { success: true, pendingExternalBrowser: true }
    }
    if (callbackResult.pendingEmailVerification) {
      authDebug('sign-in:complete', {
        success: false,
        elapsedMs: Date.now() - startedAt,
        pendingEmailVerification: true,
        windows: authWindowSnapshot(),
      })
      return {
        success: false,
        error: callbackResult.error,
        pendingEmailVerification: callbackResult.pendingEmailVerification,
      }
    }
    authDebug('sign-in:complete', {
      success: false,
      elapsedMs: Date.now() - startedAt,
      error: callbackResult.error,
      windows: authWindowSnapshot(),
    })
    return { success: false, error: callbackResult.error }
  } catch (error) {
    authDebug('sign-in:failed', {
      elapsedMs: Date.now() - startedAt,
      windows: authWindowSnapshot(),
      ...describeActionError(error),
    })
    return { success: false, error: errorMessage(error) }
  }
  })
}

export async function passwordSignInToWorkOSAuth(
  request: BrowserShellWorkOSAuthPasswordRequest,
): Promise<BrowserShellWorkOSAuthPasswordResult> {
  authDebug('password-sign-in:ipc', {
    hasEmail: Boolean(request.email?.trim()),
    hasPassword: Boolean(request.password),
  })
  const result = await passwordSignIn(request)
  if (result.success) {
    await emitWorkOSAuthChanged()
  }
  return result
}

export async function passwordSignUpToWorkOSAuth(
  request: BrowserShellWorkOSAuthPasswordRequest,
): Promise<BrowserShellWorkOSAuthPasswordResult> {
  authDebug('password-sign-up:ipc', {
    hasEmail: Boolean(request.email?.trim()),
    hasPassword: Boolean(request.password),
  })
  const result = await passwordSignUp(request)
  if (result.success) {
    await emitWorkOSAuthChanged()
  }
  return result
}

export async function verifyWorkOSAuthEmail(
  request: BrowserShellWorkOSAuthVerifyEmailRequest,
): Promise<BrowserShellWorkOSAuthPasswordResult> {
  authDebug('verify-email:ipc', {
    hasPendingAuthenticationToken: Boolean(request.pendingAuthenticationToken?.trim()),
    hasCode: Boolean(request.code?.trim()),
  })
  const result = await verifyEmail(request)
  if (result.success) {
    await emitWorkOSAuthChanged()
  }
  return result
}

async function signOutWorkOSBrowserSession(sessionId: string): Promise<void> {
  if (!isWorkOSAuthConfigured()) return
  const url = await getLogoutUrl(sessionId)
  if (!url) return
  const parsedUrl = new URL(url)
  authDebug('sign-out:workos-logout:start', {
    logoutOrigin: parsedUrl.origin,
    logoutPath: parsedUrl.pathname,
  })

  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(LOGOUT_HTTP_TIMEOUT_MS),
    })
    authDebug('sign-out:workos-logout:complete', {
      status: response.status,
      redirected: response.redirected,
    })
  } catch (error) {
    authDebug('sign-out:workos-logout:failed', describeActionError(error))
  }
}

export async function signOutOfWorkOSAuth(): Promise<BrowserShellWorkOSAuthActionResult> {
  try {
    if (AUTH_BYPASS_ENABLED) {
      await emitWorkOSAuthChanged()
      return { success: true }
    }
    const sessionId = await getSessionId()
    authDebug('sign-out:start', { hasSessionId: Boolean(sessionId) })
    if (sessionId) {
      await signOutWorkOSBrowserSession(sessionId)
    }
    await clearSession()
    await emitWorkOSAuthChanged()
    return { success: true }
  } catch (error) {
    return { success: false, error: errorMessage(error) }
  }
}

export async function handleWorkOSAuthCallbackUrl(
  rawUrl: string,
  options: WorkOSAuthCallbackOptions = {},
): Promise<WorkOSAuthCallbackResult> {
  const startedAt = Date.now()
  rememberHandledWorkOSAuthCallbackUrl(rawUrl)
  authDebug('callback-url:handle', {
    isWorkOSCallback: rawUrl.startsWith(`${WORKOS_AUTH_PROTOCOL}://`),
    windows: authWindowSnapshot(),
  })
  const result = await handleCallbackUrl(rawUrl)
  authDebug('callback-url:handle-result', {
    success: result.success,
    hasRetryExternalUrl: result.success ? false : Boolean(result.retryExternalUrl),
    elapsedMs: Date.now() - startedAt,
    windows: authWindowSnapshot(),
  })
  if (result.success) {
    if (options.focusFirstWindowOnSuccess !== false) {
      focusFirstWindow()
    }
    authDebug('callback-url:before-auth-changed', {
      focusFirstWindowOnSuccess: options.focusFirstWindowOnSuccess !== false,
      windows: authWindowSnapshot(),
    })
    await emitWorkOSAuthChanged()
    authDebug('callback-url:after-auth-changed', {
      elapsedMs: Date.now() - startedAt,
      windows: authWindowSnapshot(),
    })
  } else if (result.retryExternalUrl) {
    authDebug('callback-url:retry-authorization:start', {
      ...authNavigationUrlSummary(result.retryExternalUrl),
    })
    const retryResult = await openWorkOSAuthorizationUrl(result.retryExternalUrl, {
      focusFirstWindowOnCallback: options.focusFirstWindowOnSuccess,
      openInDefaultBrowser: options.openInDefaultBrowser,
      onExternalCallback: options.onExternalCallback,
    })
    if (retryResult.type === 'callback') {
      return handleWorkOSAuthCallbackUrl(retryResult.callbackUrl, options)
    }
    if (retryResult.type === 'canceled') {
      return { success: false, error: 'Sign-in was canceled.' }
    }
    if (retryResult.type === 'error') {
      return { success: false, error: retryResult.error }
    }
    authDebug('callback-url:retry-external-browser:opened')
  }
  return result
}

export async function handleExternalWorkOSAuthCallbackUrl(
  url: string,
  onUnclaimedCallback?: (result: WorkOSAuthCallbackResult) => boolean,
): Promise<WorkOSAuthCallbackResult> {
  const state = new URL(url).searchParams.get('state')
  const attempt = externalAuthAttempt?.state === state
    ? externalAuthAttempt
    : undefined
  if (attempt) externalAuthAttempt = undefined
  const onExternalCallback = attempt?.options.onExternalCallback ?? ((result: WorkOSAuthCallbackResult) => {
    if (!attempt && onUnclaimedCallback?.(result)) return
    if (!result.success) {
      if (result.pendingEmailVerification) {
        handOffWorkOSAuthPendingEmailVerification(result.pendingEmailVerification)
      } else if (attempt) {
        // An unsolicited deep link cannot publish an error to the sign-in form.
        handOffWorkOSAuthSignInState({ signInError: result.error })
      }
    }
  })
  return runWithWorkOSAuthDebugContext(attempt?.context ?? { surface: 'callback' }, async () => {
    // Carry the completion handler across any WorkOS provider retry.
    const result = await handleWorkOSAuthCallbackUrl(url, {
      ...attempt?.options,
      onExternalCallback,
      openInDefaultBrowser: true,
    })
    if (result.success || !result.retryExternalUrl) onExternalCallback(result)
    return result
  })
}

export function registerWorkOSAuthIpcHandlers(options: WorkOSAuthRuntime = {}): void {
  runtime = options
  const handlers: WorkOSAuthIpcHandlers = {
    getSession: getWorkOSAuthSession,
    signIn: (request) => signInToWorkOSAuth(request, { openInDefaultBrowser: true }),
    passwordSignIn: passwordSignInToWorkOSAuth,
    passwordSignUp: passwordSignUpToWorkOSAuth,
    verifyEmail: verifyWorkOSAuthEmail,
    signOut: signOutOfWorkOSAuth,
    restartToRecover: () => {
      // The gate offers this only for an unreadable saved sign-in. Check here
      // too, so no page can restart the browser for any other reason.
      if (!runtime.restartApp || !isWorkOSAuthSavedSignInUnreadable()) return false
      authDebug('restart-to-recover:requested')
      runtime.restartApp()
      return true
    },
  }
  // The gate fell back to the sign-in screen when the saved session could not
  // be read. Once the keychain answers, tell every window so it lets the user
  // back in without a restart or a fresh sign-in.
  setWorkOSAuthStoreReadRecoveredListener(() => {
    void emitWorkOSAuthChanged().catch((error) => {
      authDebug('auth-changed:store-read-recovered:failed', describeActionError(error))
    })
  })
  registerWorkOSAuthIpcAdapters(handlers)
}
