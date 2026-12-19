import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { SecureJsonStore, type SecureJsonStoreRuntime } from '../../src/main/lib/storage/secure-json-store'
import { SecureJsonStoreTransientCryptoError } from '../../src/main/lib/storage/secure-json-store-errors'
import type {
  BrowserShellWorkOSAuthPasswordResult,
  BrowserShellWorkOSAuthSession,
} from '../../src/shared/workos-auth/contracts'

const require = createRequire(import.meta.url)
const { transformSync } = createRequire(require.resolve('tsx/package.json'))('esbuild')

function makeJwt(payload: { exp: number; sid: string }): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.sig`
}

type StoredState = {
  session: {
    accessToken: string
    refreshToken: string
    user: { id: string; email: string }
    sessionId: string
    expiresAt: number
  } | null
  pkce: {
    codeVerifier: string
    state: string
    expiresAt: number
    provider?: string
    loginHint?: string
    providerRetryCount?: number
  } | null
}

type AuthHarnessExports = {
  getAccessToken(): Promise<string | null>
  getSession(options?: { rejectIfUnavailable?: boolean }): Promise<BrowserShellWorkOSAuthSession>
  clearSession(): Promise<void>
  passwordSignIn(request: { email: string; password: string }): Promise<BrowserShellWorkOSAuthPasswordResult>
  getSignInUrl(request?: { provider?: string }): Promise<string>
}

function loadAuthModule(options: {
  initialState?: StoredState | null
  loadHook?: (attempt: number, current: StoredState | null) => Promise<StoredState | null>
  saveHook?: (next: StoredState) => Promise<void>
  clearHook?: () => Promise<void>
  /** Replaces the in-memory store double, e.g. with the real SecureJsonStore. */
  storeModule?: { SecureJsonStore: unknown }
  fetchImpl?: (url: string, init: { body: string }) => Promise<{
    ok: boolean
    status: number
    headers: { get: (name: string) => string | null }
    text: () => Promise<string>
  }>
}) {
  let state: StoredState | null = options.initialState ? structuredClone(options.initialState) : null
  let loadAttempt = 0
  const saveCount = { value: 0 }
  const clearCount = { value: 0 }
  const reported: { error: unknown; context: Record<string, unknown> }[] = []

  const { code } = transformSync(
    readFileSync(new URL('../../src/main/lib/workos-auth/auth.ts', import.meta.url), 'utf8'),
    {
      loader: 'ts',
      format: 'cjs',
      define: {
        'import.meta': JSON.stringify({
          env: {
            MAIN_VITE_WORKOS_CLIENT_ID: 'test-client',
            MAIN_VITE_INSPECTOR_API_BASE_URL: 'https://auth.invalid',
          },
        }),
      },
    },
  )

  const module = { exports: {} as AuthHarnessExports }
  const dependencies: Record<string, unknown> = {
    electron: {
      net: {
        fetch: options.fetchImpl ?? (async () => {
          throw new Error('Unexpected fetch call')
        }),
      },
    },
    '@main/lib/observability/operation': {
      observeOperation: (_opts: unknown, fn: () => unknown) => fn(),
      ownedServiceTraceHeaders: () => ({}),
    },
    './client-loader': {
      createWorkOSClientLoader: () => async () => ({
        pkce: {
          generate: async () => ({ codeVerifier: 'verifier-1', codeChallenge: 'challenge-1' }),
        },
        userManagement: {
          getAuthorizationUrl: (params: Record<string, string>) =>
            `https://auth.invalid/authorize?state=${encodeURIComponent(params.state)}`,
          getLogoutUrl: () => 'https://auth.invalid/logout',
        },
      }),
    },
    './callback-url': {},
    './protocol': { WORKOS_AUTH_REDIRECT_URI: 'radius://auth/callback' },
    './debug': { workOSAuthDebug: () => {} },
    '../observability/sentry-platform': {
      captureMainException: (error: unknown, context: Record<string, unknown> = {}) => {
        reported.push({ error, context })
      },
    },
    '../storage/secure-json-store-errors': { SecureJsonStoreTransientCryptoError },
    '../storage/secure-json-store': options.storeModule ?? {
      SecureJsonStore: class {
        async load() {
          loadAttempt += 1
          if (options.loadHook) {
            return await options.loadHook(loadAttempt, state ? structuredClone(state) : null)
          }
          return state ? structuredClone(state) : null
        }
        async save(next: StoredState) {
          saveCount.value += 1
          if (options.saveHook) {
            await options.saveHook(structuredClone(next))
          }
          state = structuredClone(next)
        }
        // Like the real store, a read keeps returning the old state until the
        // write has finished.
        async clear() {
          clearCount.value += 1
          if (options.clearHook) {
            await options.clearHook()
          }
          state = null
        }
      },
    },
  }

  runInNewContext(code, {
    module,
    exports: module.exports,
    console,
    Buffer,
    URL,
    AbortSignal,
    setTimeout,
    clearTimeout,
    process: { platform: process.platform, env: {} },
    require: (name: string) => (name in dependencies ? dependencies[name] : require(name)),
  })

  return {
    auth: module.exports,
    getState: () => (state ? structuredClone(state) : null),
    saveCount,
    clearCount,
    reported,
  }
}

function expiredSession(sid = 'sid-old') {
  return {
    accessToken: makeJwt({ exp: Math.floor((Date.now() - 60_000) / 1000), sid }),
    refreshToken: 'refresh-old',
    user: { id: 'user_1', email: 'user@example.com' },
    sessionId: sid,
    expiresAt: Date.now() - 60_000,
  }
}

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify(body),
  }
}

/** A promise the test settles by hand, to hold a store write or a request open. */
function gate() {
  let open!: () => void
  let markReached!: () => void
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  const reached = new Promise<void>((resolve) => {
    markReached = resolve
  })
  return {
    /** Resolves once something is waiting at the gate. */
    reached,
    open,
    async wait() {
      markReached()
      await opened
    },
  }
}

/** Lets already-queued promise callbacks and store reads run. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20))
}

test('getAccessToken returns null when the first read of the store fails transiently', async () => {
  const harness = loadAuthModule({
    initialState: { session: expiredSession(), pkce: null },
    loadHook: async () => {
      throw new SecureJsonStoreTransientCryptoError('Keychain timeout on initial read')
    },
  })

  assert.equal(await harness.auth.getAccessToken(), null)
  assert.equal(harness.saveCount.value, 0)
})

test('getAccessToken returns null when the read after a saved refresh fails transiently', async () => {
  const freshJwt = makeJwt({ exp: Math.floor((Date.now() + 300_000) / 1000), sid: 'sid-fresh' })
  const harness = loadAuthModule({
    initialState: { session: expiredSession(), pkce: null },
    // Every read works until the refreshed tokens are stored; the read that
    // follows hits a locked keychain.
    loadHook: async (_attempt, current) => {
      if (current?.session?.refreshToken === 'refresh-new') {
        throw new SecureJsonStoreTransientCryptoError('Keychain locked after refresh')
      }
      return current
    },
    fetchImpl: async () => jsonResponse(200, {
      accessToken: freshJwt,
      refreshToken: 'refresh-new',
      user: { id: 'user_1', email: 'user@example.com' },
    }),
  })

  assert.equal(await harness.auth.getAccessToken(), null)
  assert.equal(harness.saveCount.value, 1)
  assert.equal(harness.getState()?.session?.refreshToken, 'refresh-new')
})

test('clearSession prevents an in-flight refresh from resurrecting a signed-out session', async () => {
  let releaseRefreshFetch!: () => void
  let notifyFetchStarted!: () => void
  const waitForFetchStart = new Promise<void>((resolve) => {
    notifyFetchStarted = resolve
  })

  const expiredSession = {
    accessToken: makeJwt({ exp: Math.floor((Date.now() - 60_000) / 1000), sid: 'sid-old' }),
    refreshToken: 'refresh-old',
    user: { id: 'user_1', email: 'user@example.com' },
    sessionId: 'sid-old',
    expiresAt: Date.now() - 60_000,
  }
  const freshJwt = makeJwt({ exp: Math.floor((Date.now() + 300_000) / 1000), sid: 'sid-resurrected' })

  const harness = loadAuthModule({
    initialState: { session: expiredSession, pkce: null },
    fetchImpl: async () => {
      notifyFetchStarted()
      await new Promise<void>((resolve) => {
        releaseRefreshFetch = resolve
      })
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({
          accessToken: freshJwt,
          refreshToken: 'refresh-new',
          user: { id: 'user_1', email: 'user@example.com' },
        }),
      }
    },
  })

  const refreshPromise = harness.auth.getSession()
  await waitForFetchStart

  await harness.auth.clearSession()
  assert.equal(harness.getState(), null)

  releaseRefreshFetch()
  const sessionAfterRefresh = await refreshPromise
  assert.equal(sessionAfterRefresh.authenticated, false)
  assert.equal(harness.getState(), null)
})

test('a rejected refresh cannot clear a newer session created while refresh was in flight', async () => {
  let releaseRefreshFetch!: () => void
  let notifyRefreshStarted!: () => void
  const waitForRefreshStart = new Promise<void>((resolve) => {
    notifyRefreshStarted = resolve
  })

  const expiredSession = {
    accessToken: makeJwt({ exp: Math.floor((Date.now() - 60_000) / 1000), sid: 'sid-old' }),
    refreshToken: 'refresh-old',
    user: { id: 'user_1', email: 'user@example.com' },
    sessionId: 'sid-old',
    expiresAt: Date.now() - 60_000,
  }
  const loginJwt = makeJwt({ exp: Math.floor((Date.now() + 300_000) / 1000), sid: 'sid-new-login' })

  const harness = loadAuthModule({
    initialState: { session: expiredSession, pkce: null },
    fetchImpl: async (url) => {
      if (url.endsWith('/refresh')) {
        notifyRefreshStarted()
        await new Promise<void>((resolve) => {
          releaseRefreshFetch = resolve
        })
        return {
          ok: false,
          status: 401,
          headers: { get: () => 'application/json' },
          text: async () => JSON.stringify({ error: 'invalid refresh token' }),
        }
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({
          accessToken: loginJwt,
          refreshToken: 'refresh-login',
          user: { id: 'user_2', email: 'new@example.com' },
        }),
      }
    },
  })

  const staleRefresh = harness.auth.getSession()
  await waitForRefreshStart

  const signInResult = await harness.auth.passwordSignIn({
    email: 'new@example.com',
    password: 'secret-password',
  })
  assert.equal(signInResult.success, true)

  releaseRefreshFetch()
  const refreshOutcome = await staleRefresh
  assert.equal(refreshOutcome.authenticated, true)
  assert.equal(refreshOutcome.sessionId, 'sid-new-login')
  assert.equal(harness.getState()?.session?.sessionId, 'sid-new-login')
})

test('concurrent updateWorkOSAuthStore calls serialize without overwriting the saved session', async () => {
  const loginJwt = makeJwt({ exp: Math.floor((Date.now() + 300_000) / 1000), sid: 'sid-concurrent' })
  let releaseFirstSave!: () => void
  let notifyFirstSaveStarted!: () => void
  const waitForFirstSaveStarted = new Promise<void>((resolve) => {
    notifyFirstSaveStarted = resolve
  })
  let saveCall = 0
  const harness = loadAuthModule({
    initialState: { session: null, pkce: null },
    saveHook: async () => {
      saveCall += 1
      if (saveCall === 1) {
        notifyFirstSaveStarted()
        await new Promise<void>((resolve) => {
          releaseFirstSave = resolve
        })
      }
    },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({
        accessToken: loginJwt,
        refreshToken: 'refresh-concurrent',
        user: { id: 'user_3', email: 'concurrent@example.com' },
      }),
    }),
  })

  const signInPromise = harness.auth.passwordSignIn({
    email: 'concurrent@example.com',
    password: 'password-123',
  })
  await waitForFirstSaveStarted

  // Starts while persistTokenResponse is mid-write; without serialization this
  // read/modify/write would load `{ session: null }` and clobber the session.
  const pkceUrlPromise = harness.auth.getSignInUrl({ provider: 'GoogleOAuth' })
  await new Promise((resolve) => setTimeout(resolve, 20))
  releaseFirstSave()

  const [signInResult, signInUrl] = await Promise.all([signInPromise, pkceUrlPromise])
  assert.equal(signInResult.success, true)
  assert.match(signInUrl, /^https:\/\/auth\.invalid\/authorize\?/)
  const finalState = harness.getState()
  assert.equal(finalState?.session?.sessionId, 'sid-concurrent')
  assert.equal(finalState?.pkce?.provider, 'GoogleOAuth')
})

test('a getSession that starts while sign-out is still clearing cannot bring the session back', async () => {
  const clearing = gate()
  let refreshRequests = 0
  const harness = loadAuthModule({
    initialState: { session: expiredSession(), pkce: null },
    clearHook: () => clearing.wait(),
    fetchImpl: async () => {
      refreshRequests += 1
      return jsonResponse(200, {
        accessToken: makeJwt({ exp: Math.floor((Date.now() + 300_000) / 1000), sid: 'sid-resurrected' }),
        refreshToken: 'refresh-new',
        user: { id: 'user_1', email: 'user@example.com' },
      })
    },
  })

  const signOut = harness.auth.clearSession()
  await clearing.reached

  // The store still returns the old, expired session here.
  const sessionDuringSignOut = harness.auth.getSession()
  await settle()
  clearing.open()
  await signOut

  assert.equal((await sessionDuringSignOut).authenticated, false)
  assert.equal(refreshRequests, 0)
  assert.equal(harness.getState(), null)
  assert.equal(harness.saveCount.value, 0)
})

for (const refreshStatus of [200, 401]) {
  test(`a getSession that starts while a new sign-in is still saving cannot replace it (old refresh would answer ${refreshStatus})`, async () => {
    const saving = gate()
    let refreshRequests = 0
    let saves = 0
    const loginJwt = makeJwt({ exp: Math.floor((Date.now() + 300_000) / 1000), sid: 'sid-new-login' })
    const harness = loadAuthModule({
      initialState: { session: expiredSession(), pkce: null },
      saveHook: async () => {
        saves += 1
        if (saves === 1) await saving.wait()
      },
      fetchImpl: async (url) => {
        if (url.endsWith('/refresh')) {
          refreshRequests += 1
          return refreshStatus === 200
            ? jsonResponse(200, {
                accessToken: makeJwt({ exp: Math.floor((Date.now() + 300_000) / 1000), sid: 'sid-old-refreshed' }),
                refreshToken: 'refresh-old-rotated',
                user: { id: 'user_1', email: 'user@example.com' },
              })
            : jsonResponse(401, { error: 'invalid refresh token' })
        }
        return jsonResponse(200, {
          accessToken: loginJwt,
          refreshToken: 'refresh-login',
          user: { id: 'user_2', email: 'new@example.com' },
        })
      },
    })

    const signIn = harness.auth.passwordSignIn({ email: 'new@example.com', password: 'secret-password' })
    await saving.reached

    // The store still returns the previous account's expired session here.
    const sessionDuringSignIn = harness.auth.getSession()
    await settle()
    saving.open()

    assert.equal((await signIn).success, true)
    const seen = await sessionDuringSignIn
    assert.equal(seen.authenticated, true)
    assert.equal(seen.sessionId, 'sid-new-login')
    assert.equal(refreshRequests, 0)
    assert.equal(harness.getState()?.session?.sessionId, 'sid-new-login')
    assert.equal(harness.clearCount.value, 0)
  })
}

test('a refresh whose save fails is reported and keeps the stored session', async () => {
  const stored = expiredSession()
  const harness = loadAuthModule({
    initialState: { session: stored, pkce: null },
    saveHook: async () => {
      throw new Error('ENOSPC: no space left on device')
    },
    fetchImpl: async () => jsonResponse(200, {
      accessToken: makeJwt({ exp: Math.floor((Date.now() + 300_000) / 1000), sid: 'sid-fresh' }),
      refreshToken: 'refresh-new',
      user: { id: 'user_1', email: 'user@example.com' },
    }),
  })

  const session = await harness.auth.getSession()

  // The write failed, so nothing newer exists: this is a failed refresh, not
  // a refresh that lost to a newer session.
  assert.equal(session.authenticated, true)
  assert.equal(session.sessionId, 'sid-old')
  assert.equal(harness.getState()?.session?.refreshToken, 'refresh-old')
  const refreshFailures = harness.reported.filter((report) => report.context.scope === 'workos-auth:refresh-failed')
  assert.equal(refreshFailures.length, 1)
  assert.equal(refreshFailures[0].context.transient, true)
  assert.equal(refreshFailures[0].context.sessionCleared, false)
  assert.match(String((refreshFailures[0].error as Error).message), /ENOSPC/)
})

test('a refresh that succeeds after a newer sign-in finished does not replace it', async () => {
  const refreshing = gate()
  const loginJwt = makeJwt({ exp: Math.floor((Date.now() + 300_000) / 1000), sid: 'sid-new-login' })
  const harness = loadAuthModule({
    initialState: { session: expiredSession(), pkce: null },
    fetchImpl: async (url) => {
      if (url.endsWith('/refresh')) {
        await refreshing.wait()
        return jsonResponse(200, {
          accessToken: makeJwt({ exp: Math.floor((Date.now() + 300_000) / 1000), sid: 'sid-old-refreshed' }),
          refreshToken: 'refresh-old-rotated',
          user: { id: 'user_1', email: 'user@example.com' },
        })
      }
      return jsonResponse(200, {
        accessToken: loginJwt,
        refreshToken: 'refresh-login',
        user: { id: 'user_2', email: 'new@example.com' },
      })
    },
  })

  const staleRefresh = harness.auth.getSession()
  await refreshing.reached
  assert.equal((await harness.auth.passwordSignIn({ email: 'new@example.com', password: 'pw' })).success, true)
  refreshing.open()

  assert.equal((await staleRefresh).sessionId, 'sid-new-login')
  assert.equal(harness.getState()?.session?.sessionId, 'sid-new-login')
  assert.equal(harness.saveCount.value, 1)
})

test('a rejected refresh that lands while a newer sign-in is still saving cannot clear it', async () => {
  const refreshing = gate()
  const saving = gate()
  const loginJwt = makeJwt({ exp: Math.floor((Date.now() + 300_000) / 1000), sid: 'sid-new-login' })
  const harness = loadAuthModule({
    initialState: { session: expiredSession(), pkce: null },
    saveHook: () => saving.wait(),
    fetchImpl: async (url) => {
      if (url.endsWith('/refresh')) {
        await refreshing.wait()
        return jsonResponse(401, { error: 'invalid refresh token' })
      }
      return jsonResponse(200, {
        accessToken: loginJwt,
        refreshToken: 'refresh-login',
        user: { id: 'user_2', email: 'new@example.com' },
      })
    },
  })

  const staleRefresh = harness.auth.getSession()
  await refreshing.reached
  const signIn = harness.auth.passwordSignIn({ email: 'new@example.com', password: 'pw' })
  await saving.reached

  // The 401 arrives before the sign-in has been written. Its clear has to
  // wait for that write and then stand down.
  refreshing.open()
  await settle()
  saving.open()

  assert.equal((await signIn).success, true)
  assert.equal((await staleRefresh).sessionId, 'sid-new-login')
  assert.equal(harness.getState()?.session?.sessionId, 'sid-new-login')
  assert.equal(harness.clearCount.value, 0)
})

test('an old refresh that settles does not detach the refresh that replaced it', async () => {
  const oldRefresh = gate()
  const newRefresh = gate()
  const refreshTokensSent: string[] = []
  // The sign-in hands back a token that is already expired, so the session it
  // stores needs a refresh of its own while the old one is still out.
  const expiredLoginJwt = makeJwt({ exp: Math.floor((Date.now() - 60_000) / 1000), sid: 'sid-new-login' })
  const harness = loadAuthModule({
    initialState: { session: expiredSession(), pkce: null },
    fetchImpl: async (url, init) => {
      if (!url.endsWith('/refresh')) {
        return jsonResponse(200, {
          accessToken: expiredLoginJwt,
          refreshToken: 'refresh-login',
          user: { id: 'user_2', email: 'new@example.com' },
        })
      }
      const { refreshToken } = JSON.parse(init.body) as { refreshToken: string }
      refreshTokensSent.push(refreshToken)
      if (refreshToken === 'refresh-old') {
        await oldRefresh.wait()
        return jsonResponse(401, { error: 'invalid refresh token' })
      }
      await newRefresh.wait()
      return jsonResponse(200, {
        accessToken: makeJwt({ exp: Math.floor((Date.now() + 300_000) / 1000), sid: 'sid-new-login-refreshed' }),
        refreshToken: 'refresh-login-rotated',
        user: { id: 'user_2', email: 'new@example.com' },
      })
    },
  })

  const first = harness.auth.getSession()
  await oldRefresh.reached
  assert.equal((await harness.auth.passwordSignIn({ email: 'new@example.com', password: 'pw' })).success, true)
  const second = harness.auth.getSession()
  await newRefresh.reached

  oldRefresh.open()
  await first
  // The newer refresh is still out. A caller now must join it, not send the
  // same refresh token a second time.
  const third = harness.auth.getSession()
  await settle()
  newRefresh.open()

  assert.equal((await second).sessionId, 'sid-new-login-refreshed')
  assert.equal((await third).sessionId, 'sid-new-login-refreshed')
  assert.deepEqual(refreshTokensSent, ['refresh-old', 'refresh-login'])
  assert.equal(harness.getState()?.session?.refreshToken, 'refresh-login-rotated')
})

test('a failed store write does not block the sign-out and sign-in that follow', async () => {
  let saves = 0
  const loginJwt = makeJwt({ exp: Math.floor((Date.now() + 300_000) / 1000), sid: 'sid-new-login' })
  const harness = loadAuthModule({
    initialState: { session: expiredSession(), pkce: null },
    saveHook: async () => {
      saves += 1
      if (saves === 1) throw new Error('ENOSPC: no space left on device')
    },
    fetchImpl: async () => jsonResponse(200, {
      accessToken: loginJwt,
      refreshToken: 'refresh-login',
      user: { id: 'user_2', email: 'new@example.com' },
    }),
  })

  assert.equal((await harness.auth.passwordSignIn({ email: 'new@example.com', password: 'pw' })).success, false)
  await harness.auth.clearSession()
  assert.equal(harness.getState(), null)
  assert.equal((await harness.auth.passwordSignIn({ email: 'new@example.com', password: 'pw' })).success, true)
  assert.equal(harness.getState()?.session?.sessionId, 'sid-new-login')
})

test('callers that ask together share one failed refresh', async () => {
  let refreshRequests = 0
  const harness = loadAuthModule({
    initialState: { session: expiredSession(), pkce: null },
    fetchImpl: async () => {
      refreshRequests += 1
      throw new Error('net::ERR_NETWORK_CHANGED')
    },
  })

  const sessions = await Promise.all(Array.from({ length: 5 }, () => harness.auth.getSession()))

  assert.equal(refreshRequests, 1)
  assert.equal(harness.reported.filter((report) => report.context.scope === 'workos-auth:refresh-failed').length, 1)
  // A transport failure keeps the user signed in on the stored session.
  assert.deepEqual(sessions.map((session) => session.sessionId), Array(5).fill('sid-old'))
  assert.equal(harness.getState()?.session?.refreshToken, 'refresh-old')
})

test('with the real store, a getSession during sign-out cannot bring the session back', async (t) => {
  const userData = mkdtempSync(join(tmpdir(), 'radius-workos-auth-'))
  t.after(() => rmSync(userData, { recursive: true, force: true }))
  const storePath = join(userData, 'workos-auth-session.json')

  // The real store answers reads from its cache until a clear has unlinked
  // the file. Holding the app "not ready" parks the clear before the unlink.
  let appReady = true
  const clearing = gate()
  const runtime: SecureJsonStoreRuntime = {
    app: {
      getPath: () => userData,
      isPackaged: false,
      isReady: () => appReady,
      whenReady: async () => {
        await clearing.wait()
        return undefined
      },
    },
    safeStorage: {
      isAsyncEncryptionAvailable: () => true,
      encryptStringAsync: async (plaintext) => Buffer.from(plaintext),
      decryptStringAsync: async (buffer) => ({ result: buffer.toString('utf8') }),
    },
  }
  class TestRuntimeStore<T> extends SecureJsonStore<T> {
    constructor(options: ConstructorParameters<typeof SecureJsonStore<T>>[0]) {
      super(options, runtime)
    }
  }

  let refreshRequests = 0
  const loginJwt = makeJwt({ exp: Math.floor((Date.now() - 60_000) / 1000), sid: 'sid-old' })
  const harness = loadAuthModule({
    storeModule: { SecureJsonStore: TestRuntimeStore },
    fetchImpl: async (url) => {
      if (url.endsWith('/refresh')) {
        refreshRequests += 1
        return jsonResponse(200, {
          accessToken: makeJwt({ exp: Math.floor((Date.now() + 300_000) / 1000), sid: 'sid-resurrected' }),
          refreshToken: 'refresh-new',
          user: { id: 'user_1', email: 'user@example.com' },
        })
      }
      // The sign-in stores a session whose access token has already expired.
      return jsonResponse(200, {
        accessToken: loginJwt,
        refreshToken: 'refresh-old',
        user: { id: 'user_1', email: 'user@example.com' },
      })
    },
  })
  assert.equal((await harness.auth.passwordSignIn({ email: 'user@example.com', password: 'pw' })).success, true)
  assert.equal(existsSync(storePath), true)

  appReady = false
  const signOut = harness.auth.clearSession()
  await clearing.reached

  const sessionDuringSignOut = harness.auth.getSession()
  await settle()
  appReady = true
  clearing.open()
  await signOut

  assert.equal((await sessionDuringSignOut).authenticated, false)
  assert.equal(refreshRequests, 0)
  assert.equal(existsSync(storePath), false)
  assert.equal((await harness.auth.getSession()).authenticated, false)
})
