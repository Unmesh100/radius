import { observeOperation, ownedServiceTraceHeaders } from '@main/lib/observability/operation'
import { randomBytes } from 'node:crypto'

import { net } from 'electron'

import { createWorkOSClientLoader } from './client-loader'

import type {
  BrowserShellWorkOSAuthOAuthProvider,
  BrowserShellWorkOSAuthPasswordRequest,
  BrowserShellWorkOSAuthPendingEmailVerification,
  BrowserShellWorkOSAuthPasswordResult,
  BrowserShellWorkOSAuthSession,
  BrowserShellWorkOSAuthSignInRequest,
  BrowserShellWorkOSAuthVerifyEmailRequest,
} from '@shared/workos-auth/contracts'
import {
  isWorkOSAuthCallbackUrl,
  parseWorkOSAuthCallbackUrl,
  validateWorkOSAuthCallbackState,
} from './callback-url'
import { WORKOS_AUTH_REDIRECT_URI } from './protocol'
import { captureMainException } from '../observability/sentry-platform'
import { SecureJsonStore } from '../storage/secure-json-store'
import { SecureJsonStoreTransientCryptoError } from '../storage/secure-json-store-errors'
import type {
  AccessTokenPayload,
  StoredWorkOSAuthPkce,
  StoredWorkOSAuthSession,
  BrowserShellWorkOSAuthBackendResponse,
  WorkOSAuthCallbackResult,
  WorkOSAuthEndpoint,
  WorkOSAuthSessionTokenResponse,
  WorkOSAuthStoreSchema,
} from './types'
import { workOSAuthDebug } from './debug'

export { isWorkOSAuthCallbackUrl, WORKOS_AUTH_REDIRECT_URI }
export { WORKOS_AUTH_PROTOCOL } from './protocol'
export type { WorkOSAuthCallbackResult } from './types'

function optionalConfig(value: string | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed || null
}

type ViteMainEnv = {
  MAIN_VITE_WORKOS_CLIENT_ID?: string
  MAIN_VITE_INSPECTOR_API_BASE_URL?: string
}
type ImportMetaWithViteMainEnv = ImportMeta & {
  readonly env?: ViteMainEnv
}

const viteMainEnv = (import.meta as ImportMetaWithViteMainEnv).env ?? {}
const CLIENT_ID = optionalConfig(viteMainEnv.MAIN_VITE_WORKOS_CLIENT_ID)
const BACKEND_BASE_URL = optionalConfig(viteMainEnv.MAIN_VITE_INSPECTOR_API_BASE_URL)?.replace(/\/$/, '') ?? null
const WORKOS_AUTH_DISABLED_ERROR = 'Radius account sign-in is disabled in this build.'
const PKCE_TTL_MS = 10 * 60 * 1000
const TOKEN_REFRESH_BUFFER_MS = 10 * 1000
const AUTH_HTTP_TIMEOUT_MS = 30_000
const MAX_PROVIDER_MISMATCH_RETRIES = 1

export function isWorkOSAuthConfigured(): boolean {
  return Boolean(CLIENT_ID && BACKEND_BASE_URL)
}

const getWorkOSClient = CLIENT_ID ? createWorkOSClientLoader(CLIENT_ID) : null

async function requireWorkOSClient() {
  if (!getWorkOSClient || !CLIENT_ID || !BACKEND_BASE_URL) {
    throw new Error(WORKOS_AUTH_DISABLED_ERROR)
  }
  return getWorkOSClient()
}
const workOSAuthStore = new SecureJsonStore<WorkOSAuthStoreSchema>({
  fileName: 'workos-auth-session.json',
  validate: isWorkOSAuthStoreSchema,
  onExistingStateDiscarded: (detail) => {
    // An auth store file existed but could not be read back — the user is
    // about to be silently signed out without any backend rejection. Surface
    // it in Sentry with the failure classification (ISSUE-0).
    captureMainException(
      new Error(`WorkOS auth store discarded existing state: ${detail.reason}`),
      { scope: 'workos-auth:store-discarded', ...detail },
    )
  },
  onReadTransientFailure: (detail) => {
    // Reading the session file failed transiently — a slow, stuck, or denying
    // keychain, classically the first launch after an auto-update while macOS
    // re-verifies the bundle signature before honoring the Keychain ACL. The
    // session is NOT lost: the file stays on disk and a later load retries
    // the decrypt. The store calls this for the first failure of a streak
    // only, so an install whose keychain stays unavailable reports once
    // rather than on every retry.
    captureMainException(
      new Error(detail.kind === 'timeout'
        ? 'WorkOS auth store read timed out; keeping stored session for retry'
        : 'WorkOS auth store decrypt blocked by unhealthy keychain; keeping stored session for retry'),
      {
        scope: detail.kind === 'timeout'
          ? 'workos-auth:store-read-timeout'
          : 'workos-auth:store-decrypt-blocked',
        transient: true,
        sessionCleared: false,
        ...detail,
      },
    )
  },
  onReadRecovered: () => {
    // Callers that were told "unavailable" fell back to signed-out. Nothing
    // else tells them the saved session is readable again.
    storeReadRecoveredListener?.()
  },
})

let storeReadRecoveredListener: (() => void) | undefined

/** Called when the saved session becomes readable after a keychain failure. */
export function setWorkOSAuthStoreReadRecoveredListener(listener: (() => void) | undefined): void {
  storeReadRecoveredListener = listener
}

/** True while the saved session exists but the keychain will not decrypt it. */
export function isWorkOSAuthSavedSignInUnreadable(): boolean {
  return workOSAuthStore.readUnavailable != null
}

let inflightRefresh: Promise<BrowserShellWorkOSAuthSession> | null = null
// Counts completed changes to the stored session: a sign-in, a refresh, or a
// sign-out. A refresh remembers the count it started from, and its result is
// dropped if the count has moved by the time it comes back.
let sessionGeneration = 0
let storeMutationQueue: Promise<void> = Promise.resolve()

function enqueueStoreMutation<T>(operation: () => Promise<T>): Promise<T> {
  const run = storeMutationQueue.then(operation)
  storeMutationQueue = run.then(() => undefined, () => undefined)
  return run
}

// Call only after the save or clear has finished. Counting earlier would let a
// failed write look like a newer session, and would let a read that still sees
// the old session pair it with the new count.
function noteStoredSessionReplaced(): void {
  sessionGeneration += 1
  inflightRefresh = null
}

type StoredSessionSnapshot = {
  session: WorkOSAuthStoreSchema['session']
  generation: number
}

let inflightSessionSnapshot: Promise<StoredSessionSnapshot> | null = null

// Reads the stored session together with its generation. It runs on the
// mutation queue, so it waits for any save or clear already under way and the
// two values always describe the same stored state.
//
// Callers that ask while a read is pending share it. They then continue
// together, so the first one starts the refresh and the rest join it before
// that refresh can fail, instead of each retrying after it does.
function readSessionSnapshot(): Promise<StoredSessionSnapshot> {
  if (!inflightSessionSnapshot) {
    const read = enqueueStoreMutation(async () => {
      const { session } = await loadWorkOSAuthStore()
      return { session, generation: sessionGeneration }
    }).finally(() => {
      if (inflightSessionSnapshot === read) inflightSessionSnapshot = null
    })
    inflightSessionSnapshot = read
  }
  return inflightSessionSnapshot
}

function emptyWorkOSAuthStore(): WorkOSAuthStoreSchema {
  return { session: null, pkce: null }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStoredWorkOSAuthSession(value: unknown): value is StoredWorkOSAuthSession {
  return isRecord(value)
    && typeof value.accessToken === 'string'
    && typeof value.refreshToken === 'string'
    && isRecord(value.user)
    && typeof value.sessionId === 'string'
    && typeof value.expiresAt === 'number'
}

function isStoredWorkOSAuthPkce(value: unknown): value is StoredWorkOSAuthPkce {
  if (!isRecord(value)) return false
  if (typeof value.codeVerifier !== 'string') return false
  if (typeof value.state !== 'string') return false
  if (typeof value.expiresAt !== 'number') return false
  if (value.provider !== undefined && typeof value.provider !== 'string') return false
  if (value.loginHint !== undefined && typeof value.loginHint !== 'string') return false
  if (value.providerRetryCount !== undefined && typeof value.providerRetryCount !== 'number') return false
  return true
}

function isWorkOSAuthStoreSchema(value: unknown): value is WorkOSAuthStoreSchema {
  if (!isRecord(value)) return false
  return (value.session === null || isStoredWorkOSAuthSession(value.session))
    && (value.pkce === null || isStoredWorkOSAuthPkce(value.pkce))
}

async function loadWorkOSAuthStore(): Promise<WorkOSAuthStoreSchema> {
  const startedAt = Date.now()
  authDebug('store:load:start')
  try {
    const store = (await workOSAuthStore.load()) ?? emptyWorkOSAuthStore()
    authDebug('store:load:complete', {
      elapsedMs: Date.now() - startedAt,
      hasSession: Boolean(store.session),
      hasPkce: Boolean(store.pkce),
      pkceProvider: store.pkce?.provider,
      pkceExpiresInMs: store.pkce ? store.pkce.expiresAt - Date.now() : null,
    })
    return store
  } catch (error) {
    authDebug('store:load:failed', {
      elapsedMs: Date.now() - startedAt,
      ...describeAuthError(error),
    })
    if (error instanceof SecureJsonStoreTransientCryptoError) scheduleStoreReadRetry()
    throw error
  }
}

let storeReadRetryTimer: ReturnType<typeof setTimeout> | undefined

// While the saved session is unreadable, read it again each time the store's
// cool-down ends. Nothing else is guaranteed to ask: the sign-in screen asked
// once and is now waiting, and a keychain that recovers by itself (the window
// after an auto-update) would otherwise leave the user on that screen. The
// store's cool-down sets the pace, so this is at most one attempt every five
// minutes once a failure has lasted.
function scheduleStoreReadRetry(): void {
  if (storeReadRetryTimer) return
  const retryAt = workOSAuthStore.readUnavailable?.retryAt
  if (retryAt == null) return
  storeReadRetryTimer = setTimeout(() => {
    storeReadRetryTimer = undefined
    // A failure reschedules through the catch above; a success reaches
    // onReadRecovered, which tells the windows.
    void loadWorkOSAuthStore().catch(() => {})
  }, Math.max(0, retryAt - Date.now()) + 50)
  storeReadRetryTimer.unref?.()
}

async function updateWorkOSAuthStore(
  updater: (current: WorkOSAuthStoreSchema) => WorkOSAuthStoreSchema | null,
  onSaved?: () => void,
): Promise<WorkOSAuthStoreSchema> {
  return await enqueueStoreMutation(async () => {
    const startedAt = Date.now()
    authDebug('store:update:start')
    try {
      const current = await loadWorkOSAuthStore()
      const next = updater(current)
      if (next === null) {
        return current
      }
      authDebug('store:update:save-start', {
        currentHasSession: Boolean(current.session),
        currentHasPkce: Boolean(current.pkce),
        nextHasSession: Boolean(next.session),
        nextHasPkce: Boolean(next.pkce),
        nextPkceProvider: next.pkce?.provider,
      })
      await workOSAuthStore.save(next)
      onSaved?.()
      authDebug('store:update:complete', {
        elapsedMs: Date.now() - startedAt,
        hasSession: Boolean(next.session),
        hasPkce: Boolean(next.pkce),
      })
      return next
    } catch (error) {
      authDebug('store:update:failed', {
        elapsedMs: Date.now() - startedAt,
        ...describeAuthError(error),
      })
      throw error
    }
  })
}

function authDebug(event: string, detail: Record<string, unknown> = {}): void {
  workOSAuthDebug(event, detail)
}

function redactedTextPreview(text: string): string {
  return text
    .slice(0, 700)
    .replace(/("(?:accessToken|refreshToken|pendingAuthenticationToken|codeVerifier|password)"\s*:\s*")[^"]+/gi, '$1[redacted]')
}

function describeAuthError(error: unknown, depth = 0): Record<string, unknown> {
  if (!(error instanceof Error)) return { error: String(error) }
  const withCause = error as Error & {
    cause?: unknown
    code?: string
    errno?: number
    syscall?: string
    address?: string
    port?: number
    errors?: unknown[]
  }
  return {
    name: error.name,
    message: error.message,
    code: withCause.code,
    errno: withCause.errno,
    syscall: withCause.syscall,
    address: withCause.address,
    port: withCause.port,
    cause: depth < 3 && withCause.cause instanceof Error
      ? describeAuthError(withCause.cause, depth + 1)
      : withCause.cause,
    errors: depth < 3 && Array.isArray(withCause.errors)
      ? withCause.errors.map((nestedError) => describeAuthError(nestedError, depth + 1))
      : undefined,
  }
}

function authRequestUrl(path: WorkOSAuthEndpoint): string {
  if (!BACKEND_BASE_URL) throw new Error(WORKOS_AUTH_DISABLED_ERROR)
  return `${BACKEND_BASE_URL}/api/auth/workos/${path}`
}

function describeRequestBody(body: Record<string, unknown>): Record<string, unknown> {
  return {
    bodyKeys: Object.keys(body),
    hasEmail: typeof body.email === 'string' && body.email.length > 0,
    hasPassword: typeof body.password === 'string' && body.password.length > 0,
    hasCode: typeof body.code === 'string' && body.code.length > 0,
    hasCodeVerifier: typeof body.codeVerifier === 'string' && body.codeVerifier.length > 0,
    hasRefreshToken: typeof body.refreshToken === 'string' && body.refreshToken.length > 0,
    expectedAuthenticationMethod:
      typeof body.expectedAuthenticationMethod === 'string' ? body.expectedAuthenticationMethod : undefined,
    hasPendingAuthenticationToken:
      typeof body.pendingAuthenticationToken === 'string' && body.pendingAuthenticationToken.length > 0,
  }
}

authDebug('config:loaded', {
  clientId: CLIENT_ID,
  backendBaseUrl: BACKEND_BASE_URL,
  redirectUri: WORKOS_AUTH_REDIRECT_URI,
  timeoutMs: AUTH_HTTP_TIMEOUT_MS,
  platform: process.platform,
})

function parseJwtPayload(token: string): AccessTokenPayload {
  const parts = token.split('.')
  if (parts.length !== 3 || !parts[1]) throw new Error('WorkOS access token is not a JWT')
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>
  if (typeof payload.exp !== 'number') throw new Error('WorkOS access token is missing exp')
  if (typeof payload.sid !== 'string' || !payload.sid) throw new Error('WorkOS access token is missing sid')
  return { exp: payload.exp, sid: payload.sid }
}

function getTokenExpiresAt(accessToken: string): number {
  return parseJwtPayload(accessToken).exp * 1000
}

function getSessionIdFromToken(accessToken: string): string {
  const { sid } = parseJwtPayload(accessToken)
  return sid
}

function assertStoredSession(session: StoredWorkOSAuthSession): void {
  if (typeof session.sessionId !== 'string' || !session.sessionId) {
    throw new Error('Stored WorkOS session is missing sessionId')
  }
  if (typeof session.expiresAt !== 'number') {
    throw new Error('Stored WorkOS session is missing expiresAt')
  }
}

export async function getSessionId(): Promise<string | null> {
  if (!isWorkOSAuthConfigured()) return null
  let session: WorkOSAuthStoreSchema['session']
  try {
    session = (await loadWorkOSAuthStore()).session
  } catch (error) {
    if (error instanceof SecureJsonStoreTransientCryptoError) return null
    throw error
  }
  if (!session?.accessToken) return null
  assertStoredSession(session)
  return session.sessionId
}

export async function getAccessToken(): Promise<string | null> {
  if (!isWorkOSAuthConfigured()) return null
  let session: WorkOSAuthStoreSchema['session']
  try {
    session = (await loadWorkOSAuthStore()).session
  } catch (error) {
    if (error instanceof SecureJsonStoreTransientCryptoError) return null
    throw error
  }
  if (!session?.accessToken) return null
  assertStoredSession(session)

  if (Date.now() > session.expiresAt - TOKEN_REFRESH_BUFFER_MS) {
    const refreshed = await getSession()
    if (!refreshed.authenticated) return null

    try {
      session = (await loadWorkOSAuthStore()).session
    } catch (error) {
      if (error instanceof SecureJsonStoreTransientCryptoError) return null
      throw error
    }
    if (!session?.accessToken) return null
    assertStoredSession(session)
    if (Date.now() > session.expiresAt - TOKEN_REFRESH_BUFFER_MS) return null
  }

  return session.accessToken
}

function toPublicSession(session: StoredWorkOSAuthSession | null): BrowserShellWorkOSAuthSession {
  if (!session) {
    return {
      authenticated: false,
      user: null,
      expiresAt: null,
      sessionId: null,
      pendingEmailVerification: null,
    }
  }

  assertStoredSession(session)
  return {
    authenticated: true,
    user: session.user,
    expiresAt: session.expiresAt,
    sessionId: session.sessionId,
    pendingEmailVerification: null,
  }
}

function createStoredSession(
  response: WorkOSAuthSessionTokenResponse,
): StoredWorkOSAuthSession {
  return {
    accessToken: response.accessToken,
    refreshToken: response.refreshToken,
    user: response.user,
    sessionId: getSessionIdFromToken(response.accessToken),
    expiresAt: getTokenExpiresAt(response.accessToken),
  }
}

async function persistTokenResponse(
  response: BrowserShellWorkOSAuthBackendResponse,
  options: { expectedGeneration?: number } = {},
): Promise<BrowserShellWorkOSAuthSession> {
  authDebug('token-response:received', {
    hasAccessToken: 'accessToken' in response && Boolean(response.accessToken),
    hasRefreshToken: 'refreshToken' in response && Boolean(response.refreshToken),
    hasUser: 'user' in response && Boolean(response.user),
    authenticationMethod: 'authenticationMethod' in response ? response.authenticationMethod : undefined,
    needsEmailVerification: 'needsEmailVerification' in response ? response.needsEmailVerification : undefined,
  })
  if (!('accessToken' in response) || !response.accessToken || !response.refreshToken) {
    throw new Error('Auth response did not include tokens')
  }

  authDebug('session:persist:start', {
    authenticationMethod: response.authenticationMethod,
    userId: response.user.id,
    emailDomain: response.user.email.split('@')[1] || null,
  })
  const session = createStoredSession(response)
  let skippedStaleRefresh = false
  const stored = await updateWorkOSAuthStore((current) => {
    if (
      options.expectedGeneration !== undefined &&
      options.expectedGeneration !== sessionGeneration
    ) {
      skippedStaleRefresh = true
      return null
    }
    return {
      ...current,
      session,
      pkce: null,
    }
  }, noteStoredSessionReplaced)
  if (skippedStaleRefresh) {
    return toPublicSession(stored.session)
  }
  authDebug('session:persisted', {
    userId: session.user.id,
    sessionId: session.sessionId,
    expiresAt: session.expiresAt,
  })
  return toPublicSession(session)
}

class WorkOSAuthEmailVerificationRequiredError extends Error {
  readonly pendingEmailVerification: BrowserShellWorkOSAuthPendingEmailVerification

  constructor(pendingEmailVerification: BrowserShellWorkOSAuthPendingEmailVerification) {
    super(`Enter the verification code WorkOS emailed to ${pendingEmailVerification.email} to finish signing in.`)
    this.name = 'WorkOSAuthEmailVerificationRequiredError'
    this.pendingEmailVerification = pendingEmailVerification
  }
}

class WorkOSAuthProviderMismatchRetryError extends Error {
  readonly retryExternalUrl: string

  constructor(message: string, retryExternalUrl: string) {
    super(message)
    this.name = 'WorkOSAuthProviderMismatchRetryError'
    this.retryExternalUrl = retryExternalUrl
  }
}

function randomState(): string {
  return randomBytes(32).toString('base64url')
}

class WorkOSAuthHttpError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'WorkOSAuthHttpError'
    this.status = status
  }
}

async function postAuthJson(
  path: WorkOSAuthEndpoint,
  body: Record<string, unknown>,
): Promise<BrowserShellWorkOSAuthBackendResponse> {
  return observeOperation(`auth.${path}`, () => postAuthJsonImpl(path, body))
}

async function postAuthJsonImpl(
  path: WorkOSAuthEndpoint,
  body: Record<string, unknown>,
): Promise<BrowserShellWorkOSAuthBackendResponse> {
  const url = authRequestUrl(path)
  const startedAt = Date.now()
  authDebug('backend-request:start', {
    path,
    url,
    clientId: CLIENT_ID,
    timeoutMs: AUTH_HTTP_TIMEOUT_MS,
    ...describeRequestBody(body),
  })
  let response: Response
  try {
    // Use Electron's net.fetch (Chromium network stack) rather than Node's
    // global fetch (undici). undici ignores the OS/system proxy, PAC files, and
    // OS-trusted CAs, so users behind a corporate proxy, VPN, or TLS-intercepting
    // network complete the OAuth browser login (proxy-aware) but then fail this
    // code exchange ("fetch failed" → no session.created). net.fetch shares the
    // same proxy/DNS/CA config the browser already used.
    response = await net.fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...ownedServiceTraceHeaders(url) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(AUTH_HTTP_TIMEOUT_MS),
    })
  } catch (error) {
    authDebug('backend-request:fetch-error', {
      path,
      url,
      elapsedMs: Date.now() - startedAt,
      ...describeAuthError(error),
    })
    const errorName = (error as { name?: string })?.name
    if (errorName === 'TimeoutError' || errorName === 'AbortError') {
      throw new Error(`Radius auth timed out after ${AUTH_HTTP_TIMEOUT_MS / 1000}s. Check your connection and try again.`)
    }
    // Transport failure — no HTTP response was received (proxy/VPN/DNS/TLS/
    // offline). Record the underlying cause for telemetry and surface an
    // actionable message instead of the raw "fetch failed".
    captureMainException(error, { scope: 'workos-auth:transport', path, ...describeAuthError(error) })
    throw new Error(
      "Radius couldn't reach the sign-in server. Check your connection — if you're on a VPN or restricted network, try switching it off or changing networks, then sign in again.",
      { cause: error },
    )
  }

  let text = ''
  try {
    text = await response.text()
  } catch (error) {
    authDebug('backend-request:read-error', {
      path,
      url,
      elapsedMs: Date.now() - startedAt,
      status: response.status,
      ...describeAuthError(error),
    })
    throw error
  }

  authDebug('backend-request:response', {
    path,
    url,
    elapsedMs: Date.now() - startedAt,
    status: response.status,
    ok: response.ok,
    contentType: response.headers.get('content-type'),
    responseBytes: Buffer.byteLength(text),
    responsePreview: response.ok ? undefined : redactedTextPreview(text),
  })
  let parsed: Partial<BrowserShellWorkOSAuthBackendResponse> = {}
  try {
    parsed = text
      ? JSON.parse(text) as Partial<BrowserShellWorkOSAuthBackendResponse>
      : {}
  } catch (error) {
    authDebug('backend-request:json-error', {
      path,
      url,
      status: response.status,
      responsePreview: redactedTextPreview(text),
      ...describeAuthError(error),
    })
    throw error
  }

  if (!response.ok) {
    throw new WorkOSAuthHttpError(
      parsed.error || text || `Radius auth failed with HTTP ${response.status}`,
      response.status,
    )
  }
  return parsed as BrowserShellWorkOSAuthBackendResponse
}

type WorkOSAuthSignInUrlRequest = BrowserShellWorkOSAuthSignInRequest & {
  providerRetryCount?: number
}

export async function getSignInUrl(request: WorkOSAuthSignInUrlRequest = {}): Promise<string> {
  const client = await requireWorkOSClient()
  const startedAt = Date.now()
  const { codeVerifier, codeChallenge } = await client.pkce.generate()
  const state = randomState()
  const provider: BrowserShellWorkOSAuthOAuthProvider = request.provider ?? 'authkit'
  const loginHint = request.loginHint?.trim()
  const screenHint = provider === 'authkit' ? request.screenHint : undefined

  authDebug('authorization-url:pkce-save:start', {
    provider,
    hasLoginHint: Boolean(loginHint),
    providerRetryCount: request.providerRetryCount ?? 0,
  })
  await updateWorkOSAuthStore((current) => ({
    ...current,
    pkce: {
      codeVerifier,
      state,
      expiresAt: Date.now() + PKCE_TTL_MS,
      provider,
      loginHint: loginHint || undefined,
      providerRetryCount: request.providerRetryCount ?? 0,
    },
  }))
  authDebug('authorization-url:pkce-save:complete', {
    provider,
    elapsedMs: Date.now() - startedAt,
  })
  authDebug('authorization-url:create', {
    provider,
    clientId: CLIENT_ID,
    backendBaseUrl: BACKEND_BASE_URL,
    redirectUri: WORKOS_AUTH_REDIRECT_URI,
    hasLoginHint: Boolean(loginHint),
    screenHint,
    stateLength: state.length,
    providerRetryCount: request.providerRetryCount ?? 0,
    pkceExpiresAt: Date.now() + PKCE_TTL_MS,
    codeChallengeLength: codeChallenge.length,
  })

  const authorizationUrl = client.userManagement.getAuthorizationUrl({
    redirectUri: WORKOS_AUTH_REDIRECT_URI,
    codeChallenge,
    codeChallengeMethod: 'S256',
    provider,
    state,
    loginHint: loginHint || undefined,
    screenHint,
  })
  const parsedAuthorizationUrl = new URL(authorizationUrl)
  authDebug('authorization-url:created', {
    origin: parsedAuthorizationUrl.origin,
    pathname: parsedAuthorizationUrl.pathname,
    searchParams: Array.from(parsedAuthorizationUrl.searchParams.keys()),
  })
  return authorizationUrl
}

function getExpectedAuthenticationMethod(provider: string | undefined): string | undefined {
  if (!provider || provider === 'authkit') return undefined
  return provider
}

function shouldRetryProviderAfterAuthenticationMethodMismatch(
  provider: string | undefined,
  actualAuthenticationMethod: string | undefined,
): boolean {
  return provider === 'GitHubOAuth' && actualAuthenticationMethod !== 'GitHubOAuth'
}

export function handleCallback(code: string, state: string | null): Promise<BrowserShellWorkOSAuthSession> {
  return observeOperation('auth.callback', () => handleCallbackImpl(code, state), {}, {
    // Provider-mismatch retries and email-verification prompts are normal
    // control-flow handoffs caught by handleCallbackUrl, not runtime errors.
    isExpectedError: (error) => (
      error instanceof WorkOSAuthProviderMismatchRetryError
      || error instanceof WorkOSAuthEmailVerificationRequiredError
    ),
  })
}

async function handleCallbackImpl(code: string, state: string | null): Promise<BrowserShellWorkOSAuthSession> {
  const startedAt = Date.now()
  authDebug('callback:start', {
    hasCode: Boolean(code),
    codeLength: code.length,
    hasState: Boolean(state),
    stateLength: state?.length ?? 0,
  })
  const { pkce } = await loadWorkOSAuthStore()
  authDebug('callback:pkce-loaded', {
    hasPkce: Boolean(pkce),
    provider: pkce?.provider,
    expiresInMs: pkce ? pkce.expiresAt - Date.now() : null,
    providerRetryCount: pkce?.providerRetryCount ?? null,
  })
  if (!pkce) {
    authDebug('callback:rejected', { reason: 'missing-pkce' })
    throw new Error('No PKCE state found')
  }
  if (pkce.expiresAt < Date.now()) {
    authDebug('callback:rejected', {
      reason: 'expired-pkce',
      expiredByMs: Date.now() - pkce.expiresAt,
    })
    await updateWorkOSAuthStore((current) => ({ ...current, pkce: null }))
    throw new Error('PKCE expired')
  }
  const stateValidation = validateWorkOSAuthCallbackState(state, pkce.state)
  if (!stateValidation.ok) {
    authDebug('callback:rejected', {
      reason: 'state-mismatch',
      hasReturnedState: Boolean(state),
      returnedStateLength: state?.length ?? 0,
      expectedStateLength: pkce.state.length,
    })
    throw new Error(stateValidation.error)
  }
  authDebug('callback:validated', {
    hasCode: Boolean(code),
    codeLength: code.length,
    hasState: Boolean(state),
    stateLength: state?.length ?? 0,
    pkceExpiresInMs: pkce.expiresAt - Date.now(),
  })
  const expectedAuthenticationMethod = getExpectedAuthenticationMethod(pkce.provider)
  authDebug('callback:exchange:start', {
    expectedAuthenticationMethod,
    elapsedMs: Date.now() - startedAt,
  })
  const auth = await postAuthJson('exchange', {
    code,
    codeVerifier: pkce.codeVerifier,
    expectedAuthenticationMethod,
  })
  authDebug('callback:exchange-complete', {
    hasAccessToken: 'accessToken' in auth && Boolean(auth.accessToken),
    hasRefreshToken: 'refreshToken' in auth && Boolean(auth.refreshToken),
    hasUser: 'user' in auth && Boolean(auth.user),
    authenticationMethod: 'authenticationMethod' in auth ? auth.authenticationMethod : undefined,
    expectedAuthenticationMethod,
    needsEmailVerification: 'needsEmailVerification' in auth ? auth.needsEmailVerification : undefined,
    retryAuthentication: 'retryAuthentication' in auth ? auth.retryAuthentication : undefined,
    reason: 'reason' in auth ? auth.reason : undefined,
  })
  if ('retryAuthentication' in auth && auth.retryAuthentication) {
    const providerRetryCount = pkce.providerRetryCount ?? 0
    if (!pkce.provider || pkce.provider === 'authkit') {
      throw new Error('OAuth email verification was bypassed, but no OAuth provider was available to retry.')
    }
    if (providerRetryCount >= MAX_PROVIDER_MISMATCH_RETRIES) {
      throw new Error(
        `WorkOS marked ${auth.email} verified for ${pkce.provider}, but did not return a session after retrying.`,
      )
    }
    const retryExternalUrl = await getSignInUrl({
      provider: pkce.provider as BrowserShellWorkOSAuthOAuthProvider,
      loginHint: auth.email || pkce.loginHint,
      providerRetryCount: providerRetryCount + 1,
    })
    authDebug('callback:oauth-email-verification-bypassed:retry', {
      provider: pkce.provider,
      email: auth.email,
      expectedAuthenticationMethod,
      providerRetryCount,
    })
    throw new WorkOSAuthProviderMismatchRetryError(
      `WorkOS marked ${auth.email} verified for ${pkce.provider}. Retrying sign in.`,
      retryExternalUrl,
    )
  }
  if (auth.needsEmailVerification) {
    // WorkOS issues a pending authentication token when a new OAuth identity
    // (e.g. GitHub) must be linked to an existing user; the sign-in completes
    // once the emailed code is submitted through `verifyEmail`.
    authDebug('callback:email-verification-required', {
      provider: pkce.provider,
      expectedAuthenticationMethod,
      emailDomain: auth.email.split('@')[1] || null,
    })
    await updateWorkOSAuthStore((current) => ({ ...current, pkce: null }))
    throw new WorkOSAuthEmailVerificationRequiredError({
      pendingAuthenticationToken: auth.pendingAuthenticationToken,
      email: auth.email,
      provider: pkce.provider as BrowserShellWorkOSAuthOAuthProvider | undefined,
    })
  }
  if (
    'accessToken' in auth &&
    auth.accessToken &&
    shouldRetryProviderAfterAuthenticationMethodMismatch(pkce.provider, auth.authenticationMethod)
  ) {
    const providerRetryCount = pkce.providerRetryCount ?? 0
    if (providerRetryCount >= MAX_PROVIDER_MISMATCH_RETRIES) {
      throw new Error(
        `WorkOS returned ${auth.authenticationMethod ?? 'an existing session'} instead of ${expectedAuthenticationMethod} after retrying GitHub sign in.`,
      )
    }
    const brokerSessionId = getSessionIdFromToken(auth.accessToken)
    const retryAuthorizationUrl = await getSignInUrl({
      provider: pkce.provider as BrowserShellWorkOSAuthOAuthProvider,
      loginHint: pkce.loginHint,
      providerRetryCount: providerRetryCount + 1,
    })
    const retryExternalUrl = await getLogoutUrl(brokerSessionId, retryAuthorizationUrl)
    authDebug('callback:authentication-method-mismatch:retry', {
      provider: pkce.provider,
      authenticationMethod: auth.authenticationMethod,
      expectedAuthenticationMethod,
      brokerSessionId,
      providerRetryCount,
    })
    throw new WorkOSAuthProviderMismatchRetryError(
      `WorkOS returned ${auth.authenticationMethod ?? 'an existing session'} instead of ${expectedAuthenticationMethod}. Retrying GitHub sign in.`,
      retryExternalUrl,
    )
  }
  const session = await persistTokenResponse(auth)
  authDebug('callback:complete', {
    elapsedMs: Date.now() - startedAt,
    authenticated: session.authenticated,
    hasSessionId: Boolean(session.sessionId),
  })
  return session
}

export async function handleCallbackUrl(rawUrl: string): Promise<WorkOSAuthCallbackResult> {
  const startedAt = Date.now()
  authDebug('callback-url:parse:start', {
    rawUrlLength: rawUrl.length,
    isWorkOSCallback: isWorkOSAuthCallbackUrl(rawUrl),
  })
  const parsed = parseWorkOSAuthCallbackUrl(rawUrl)
  authDebug('callback-url:parsed', {
    ok: parsed.ok,
    hasCode: parsed.ok ? Boolean(parsed.code) : false,
    hasState: parsed.ok ? Boolean(parsed.state) : false,
    error: parsed.ok ? undefined : parsed.error,
  })
  if (!parsed.ok) {
    authDebug('callback-url:complete', {
      success: false,
      elapsedMs: Date.now() - startedAt,
      error: parsed.error,
    })
    return { success: false, error: parsed.error }
  }

  try {
    const session = await handleCallback(parsed.code, parsed.state)
    authDebug('callback-url:complete', {
      success: true,
      elapsedMs: Date.now() - startedAt,
      authenticated: session.authenticated,
    })
    return { success: true, session }
  } catch (error) {
    authDebug('callback-url:failed', {
      elapsedMs: Date.now() - startedAt,
      ...describeAuthError(error),
    })
    if (error instanceof WorkOSAuthProviderMismatchRetryError) {
      return {
        success: false,
        error: error.message,
        retryExternalUrl: error.retryExternalUrl,
      }
    }
    if (error instanceof WorkOSAuthEmailVerificationRequiredError) {
      return {
        success: false,
        error: error.message,
        pendingEmailVerification: error.pendingEmailVerification,
      }
    }
    return { success: false, error: workOSAuthUserFacingErrorMessage(error) }
  }
}

// Sign-in flows read/write the secure session store, so a stuck or unhealthy
// keychain (SecureJsonStoreTransientCryptoError) can surface here. Translate
// it for the renderer instead of leaking the internal wording.
export function workOSAuthUserFacingErrorMessage(error: unknown): string {
  if (error instanceof SecureJsonStoreTransientCryptoError) {
    return 'Radius could not access the macOS keychain to read your sign-in state. Please try again in a moment.'
  }
  return error instanceof Error ? error.message : String(error)
}

async function refreshSession(
  session: StoredWorkOSAuthSession,
  expectedGeneration: number,
): Promise<BrowserShellWorkOSAuthSession> {
  authDebug('session:refresh:start', {
    sessionId: session.sessionId,
    expiresAt: session.expiresAt,
  })
  const refreshed = await postAuthJson('refresh', {
    refreshToken: session.refreshToken,
  })
  return persistTokenResponse(refreshed, { expectedGeneration })
}

export async function getSession(options: { rejectIfUnavailable?: boolean } = {}): Promise<BrowserShellWorkOSAuthSession> {
  if (!isWorkOSAuthConfigured()) {
    return {
      authenticated: false,
      authDisabled: true,
      user: null,
      expiresAt: null,
      sessionId: null,
      pendingEmailVerification: null,
    }
  }
  let session: WorkOSAuthStoreSchema['session']
  try {
    session = (await loadWorkOSAuthStore()).session
  } catch (error) {
    return sessionForUnreadableStore(error, options)
  }
  if (!session?.accessToken) {
    authDebug('session:get', { authenticated: false })
    return toPublicSession(null)
  }
  assertStoredSession(session)

  const expiresAt = session.expiresAt
  const tokenExpired = isSessionTokenExpired(session)
  authDebug('session:get', {
    authenticated: true,
    sessionId: session.sessionId,
    expiresAt,
    tokenExpired,
  })
  if (!tokenExpired) {
    return toPublicSession(session)
  }
  if (inflightRefresh) return inflightRefresh

  // The read above does not wait for a sign-in or sign-out that is still
  // writing, so the session it returned may be about to be replaced.
  // Refreshing that one would bring a signed-out session back or overwrite
  // the new sign-in. Read again behind any write under way, and refresh only
  // the session that is really stored, with the generation that belongs to it.
  let snapshot: StoredSessionSnapshot
  try {
    snapshot = await readSessionSnapshot()
  } catch (error) {
    return sessionForUnreadableStore(error, options)
  }
  const current = snapshot.session
  if (!current?.accessToken) {
    authDebug('session:get', { authenticated: false, replacedDuringRead: true })
    return toPublicSession(null)
  }
  assertStoredSession(current)
  if (!isSessionTokenExpired(current)) {
    return toPublicSession(current)
  }

  // Failure handling lives INSIDE the shared inflight promise (which therefore
  // never rejects) so that concurrent getSession() callers awaiting the same
  // refresh produce exactly one warn / Sentry event / clearSession per logical
  // failure, not one per awaiter.
  if (!inflightRefresh) {
    const refreshGeneration = snapshot.generation
    const refreshPromise = refreshSession(current, refreshGeneration)
      .catch((error) => handleRefreshFailure(current, error, refreshGeneration))
      .finally(() => {
        if (inflightRefresh === refreshPromise) {
          inflightRefresh = null
        }
      })
    inflightRefresh = refreshPromise
  }
  return inflightRefresh
}

function isSessionTokenExpired(session: StoredWorkOSAuthSession): boolean {
  return Date.now() > session.expiresAt - TOKEN_REFRESH_BUFFER_MS
}

function sessionForUnreadableStore(
  error: unknown,
  options: { rejectIfUnavailable?: boolean },
): BrowserShellWorkOSAuthSession {
  if (!(error instanceof SecureJsonStoreTransientCryptoError)) throw error
  // Diagnostic consumers must distinguish a failed read from a sign-out.
  if (options.rejectIfUnavailable) throw error
  // The keychain was too slow or too unhealthy to decrypt the stored
  // session (Sentry: workos-auth:store-read-timeout /
  // workos-auth:store-decrypt-blocked, reported by the store hook).
  // Answer "signed out" for THIS call only — nothing is cached or
  // cleared, so a later getSession() retries the decrypt and recovers
  // the session without the user re-authenticating. The flag lets the
  // sign-in screen say what happened instead of asking for credentials.
  authDebug('session:get', { authenticated: false, storeReadTransientFailure: true })
  return { ...toPublicSession(null), savedSignInUnreadable: true }
}

async function readCurrentPublicSession(): Promise<BrowserShellWorkOSAuthSession> {
  try {
    return toPublicSession((await loadWorkOSAuthStore()).session)
  } catch (loadError) {
    if (loadError instanceof SecureJsonStoreTransientCryptoError) return toPublicSession(null)
    throw loadError
  }
}

async function handleRefreshFailure(
  session: StoredWorkOSAuthSession,
  error: unknown,
  expectedGeneration: number,
): Promise<BrowserShellWorkOSAuthSession> {
  if (expectedGeneration !== sessionGeneration) {
    return await readCurrentPublicSession()
  }
  const transient = isTransientRefreshError(error)
  // Log unconditionally (not just under RADIUS_WORKOS_AUTH_DEBUG): this is the
  // exact moment a user silently loses their session, and a post-auto-update
  // relaunch — before the network stack / Keychain are warm — is the main
  // place it bites (ISSUE-0: "logged out on every update").
  const failureContext = {
    scope: 'workos-auth:refresh-failed',
    sessionId: session.sessionId,
    expiresAt: session.expiresAt,
    transient,
    sessionCleared: !transient,
    httpStatus: error instanceof WorkOSAuthHttpError ? error.status : undefined,
    ...describeAuthError(error),
  }
  console.warn('[browser-shell:workos-auth] session refresh failed', failureContext)
  // Sentry: `sessionCleared: true` events are real user logouts; transient
  // ones are the near-misses that used to log users out before ISSUE-0.
  captureMainException(error, failureContext)
  if (transient) {
    // Transport/timeout failure — the request never reached the WorkOS
    // backend, so the refresh token is still valid. Do NOT delete it: keep
    // the stored session so the next getSession() retries, and keep the user
    // signed in instead of bouncing them to the login screen. The access
    // token is stale, but callers re-driving getSession() will refresh once
    // connectivity is restored.
    return toPublicSession(session)
  }
  // The backend actively rejected the refresh token (revoked / expired /
  // invalid) — a real, unrecoverable sign-out. Only now do we clear it.
  if (await clearStoredSession(expectedGeneration)) {
    return toPublicSession(null)
  }
  return await readCurrentPublicSession()
}

function isTransientRefreshError(error: unknown): boolean {
  // Only an HTTP 4xx from the auth backend proves the refresh token itself was
  // rejected (revoked / expired / invalid) — the one case where deleting the
  // stored session is correct. Everything else (transport failure, timeout,
  // response-read or JSON error, 5xx server error, local persistence failure)
  // leaves the token's validity unknown, so keep the session and let a later
  // getSession() retry; a genuinely revoked session still surfaces as a 4xx on
  // that retry. Deleting credentials is unrecoverable, so it must never hinge
  // on matching error-message wording.
  return !(error instanceof WorkOSAuthHttpError && error.status >= 400 && error.status < 500)
}

function classifyPasswordError(error: unknown): BrowserShellWorkOSAuthPasswordResult {
  const message = error instanceof Error ? error.message : String(error)
  const lower = message.toLowerCase()
  if (lower.includes('organization') || lower.includes('mfa') || lower.includes('sso')) {
    return {
      success: false,
      reason: 'unsupported-auth-branch',
      error: 'This account needs an additional AuthKit step. Continue in the browser to finish signing in.',
    }
  }
  if (
    lower.includes('invalid') ||
    lower.includes('password') ||
    lower.includes('credential') ||
    lower.includes('authentication') ||
    lower.includes('verification')
  ) {
    return { success: false, reason: 'invalid-credentials', error: message }
  }
  if (lower.includes('fetch') || lower.includes('network') || lower.includes('timed out')) {
    return { success: false, reason: 'network-error', error: message }
  }
  return { success: false, reason: 'unknown-error', error: message }
}

async function passwordAuth(
  endpoint: 'password' | 'signup',
  request: BrowserShellWorkOSAuthPasswordRequest,
): Promise<BrowserShellWorkOSAuthPasswordResult> {
  const email = request.email.trim().toLowerCase()
  const password = request.password
  if (!email || !password) {
    return {
      success: false,
      reason: 'invalid-credentials',
      error: 'Enter your email and password.',
    }
  }

  try {
    authDebug('password-auth:start', {
      endpoint,
      hasEmail: Boolean(email),
      hasPassword: Boolean(password),
    })
    const response = await postAuthJson(endpoint, { email, password })
    if (response.needsEmailVerification) {
      if (!response.pendingAuthenticationToken || !response.email) {
        throw new Error('Auth response did not include email verification metadata')
      }
      return {
        success: false,
        reason: 'email-verification-required',
        pendingAuthenticationToken: response.pendingAuthenticationToken,
        email: response.email,
        error: 'Enter the verification code WorkOS sent to your email.',
      }
    }
    return { success: true, session: await persistTokenResponse(response) }
  } catch (error) {
    authDebug('password-auth:failed', {
      endpoint,
      ...describeAuthError(error),
    })
    return classifyPasswordError(error)
  }
}

export function passwordSignIn(request: BrowserShellWorkOSAuthPasswordRequest): Promise<BrowserShellWorkOSAuthPasswordResult> {
  return passwordAuth('password', request)
}

export function passwordSignUp(request: BrowserShellWorkOSAuthPasswordRequest): Promise<BrowserShellWorkOSAuthPasswordResult> {
  return passwordAuth('signup', request)
}

export async function verifyEmail(
  request: BrowserShellWorkOSAuthVerifyEmailRequest,
): Promise<BrowserShellWorkOSAuthPasswordResult> {
  const pendingAuthenticationToken = request.pendingAuthenticationToken.trim()
  const code = request.code.trim()
  if (!pendingAuthenticationToken || !code) {
    return {
      success: false,
      reason: 'invalid-credentials',
      error: 'Enter the verification code from your email.',
    }
  }

  try {
    authDebug('verify-email:start', {
      hasPendingAuthenticationToken: Boolean(pendingAuthenticationToken),
      hasCode: Boolean(code),
    })
    const response = await postAuthJson('verify-email', { pendingAuthenticationToken, code })
    return { success: true, session: await persistTokenResponse(response) }
  } catch (error) {
    authDebug('verify-email:failed', describeAuthError(error))
    return classifyPasswordError(error)
  }
}

async function clearStoredSession(expectedGeneration?: number): Promise<boolean> {
  return await enqueueStoreMutation(async () => {
    if (expectedGeneration !== undefined && expectedGeneration !== sessionGeneration) {
      return false
    }
    authDebug('session:clear')
    await workOSAuthStore.clear()
    noteStoredSessionReplaced()
    return true
  })
}

export async function clearSession(): Promise<void> {
  await clearStoredSession()
}

export async function getLogoutUrl(sessionId: string, returnTo?: string): Promise<string> {
  if (!getWorkOSClient) return returnTo ?? ''
  const workos = await getWorkOSClient()
  return workos.userManagement.getLogoutUrl({ sessionId, returnTo })
}
