import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { SecureJsonStoreTransientCryptoError } from '../../src/main/lib/storage/secure-json-store-errors'
import type { BrowserShellWorkOSAuthSession } from '../../src/shared/workos-auth/contracts'

const require = createRequire(import.meta.url)
const { transformSync } = createRequire(require.resolve('tsx/package.json'))('esbuild')

test('strict session reads distinguish temporary Keychain failures from confirmed sign-out', async () => {
  const failure = new SecureJsonStoreTransientCryptoError('Keychain locked')
  let unavailable = true
  let storedSession: Record<string, unknown> | null = null
  const { code } = transformSync(readFileSync(new URL('../../src/main/lib/workos-auth/auth.ts', import.meta.url), 'utf8'), {
    loader: 'ts', format: 'cjs',
    define: { 'import.meta': JSON.stringify({ env: {
      MAIN_VITE_WORKOS_CLIENT_ID: 'test-client',
      MAIN_VITE_INSPECTOR_API_BASE_URL: 'https://auth.invalid',
    } }) },
  })
  const module = { exports: {} as {
    getSession(options?: { rejectIfUnavailable?: boolean }): Promise<BrowserShellWorkOSAuthSession>
    getAccessToken(): Promise<string | null>
    getSessionId(): Promise<string | null>
  } }
  const dependencies: Record<string, unknown> = {
    electron: { net: {} },
    '@main/lib/observability/operation': {},
    './client-loader': { createWorkOSClientLoader: () => () => assert.fail('Cached session reads must not load WorkOS') },
    './callback-url': {},
    './protocol': {},
    './debug': { workOSAuthDebug: () => {} },
    '@main/lib/observability/operation': {
      observeOperation: (_opts: unknown, fn: () => unknown) => fn(),
      ownedServiceTraceHeaders: () => ({}),
    },
    '../observability/sentry-platform': { captureMainException: () => {} },
    '../storage/secure-json-store-errors': { SecureJsonStoreTransientCryptoError },
    '../storage/secure-json-store': { SecureJsonStore: class {
      async load() {
        if (unavailable) throw failure
        return { session: storedSession, pkce: null }
      }
    } },
  }
  runInNewContext(code, {
    module, exports: module.exports, console, process: { platform: process.platform, env: {} },
    require: (name: string) => name in dependencies ? dependencies[name] : require(name),
  })

  const fallback = await module.exports.getSession()
  assert.equal(fallback.authenticated, false, 'existing UI callers keep their fallback')
  assert.equal(fallback.savedSignInUnreadable, true, 'the sign-in screen can tell an unreadable sign-in from a sign-out')
  await assert.rejects(module.exports.getSession({ rejectIfUnavailable: true }), (error) => error === failure)
  // Token readers answer "no token right now" for every transient keychain
  // failure, not only timeouts. (This check used an identifier the module
  // never imported, so any failed read threw a ReferenceError here.)
  assert.equal(await module.exports.getAccessToken(), null)
  assert.equal(await module.exports.getSessionId(), null)
  unavailable = false
  storedSession = {
    accessToken: 'test-access', refreshToken: 'test-refresh', sessionId: 'test-session',
    expiresAt: Date.now() + 60_000, user: { id: 'user_01TESTDIAGNOSTIC0000000000' },
  }
  assert.equal((await module.exports.getSession({ rejectIfUnavailable: true })).user?.id, 'user_01TESTDIAGNOSTIC0000000000')
  storedSession = null
  const signedOut = await module.exports.getSession({ rejectIfUnavailable: true })
  assert.equal(signedOut.authenticated, false, 'a successful empty read confirms sign-out')
  assert.equal(signedOut.savedSignInUnreadable, undefined)
  assert.equal((await module.exports.getSession()).savedSignInUnreadable, undefined)
})

test('an unreadable saved session is re-read when the store cool-down ends, without anyone asking', async () => {
  const failure = new SecureJsonStoreTransientCryptoError('Keychain locked')
  const timers: Array<{ callback: () => void; delayMs: number }> = []
  let unavailable = true
  let loads = 0
  let recoveredListenerCalls = 0
  const { code } = transformSync(readFileSync(new URL('../../src/main/lib/workos-auth/auth.ts', import.meta.url), 'utf8'), {
    loader: 'ts', format: 'cjs',
    define: { 'import.meta': JSON.stringify({ env: {
      MAIN_VITE_WORKOS_CLIENT_ID: 'test-client',
      MAIN_VITE_INSPECTOR_API_BASE_URL: 'https://auth.invalid',
    } }) },
  })
  const module = { exports: {} as {
    getSession(): Promise<BrowserShellWorkOSAuthSession>
    isWorkOSAuthSavedSignInUnreadable(): boolean
    setWorkOSAuthStoreReadRecoveredListener(listener: () => void): void
  } }
  const dependencies: Record<string, unknown> = {
    electron: { net: {} },
    './client-loader': { createWorkOSClientLoader: () => () => assert.fail('Cached session reads must not load WorkOS') },
    './callback-url': {},
    './protocol': {},
    './debug': { workOSAuthDebug: () => {} },
    '@main/lib/observability/operation': {
      observeOperation: (_opts: unknown, fn: () => unknown) => fn(),
      ownedServiceTraceHeaders: () => ({}),
    },
    '../observability/sentry-platform': { captureMainException: () => {} },
    '../storage/secure-json-store-errors': { SecureJsonStoreTransientCryptoError },
    '../storage/secure-json-store': { SecureJsonStore: class {
      constructor(private readonly options: { onReadRecovered?: () => void }) {}
      get readUnavailable() {
        return unavailable ? { kind: 'decrypt-failed', consecutiveFailures: loads, retryAt: Date.now() + 5_000 } : null
      }
      async load() {
        loads += 1
        if (unavailable) throw failure
        this.options.onReadRecovered?.()
        return { session: null, pkce: null }
      }
    } },
  }
  runInNewContext(code, {
    module, exports: module.exports, console, process: { platform: process.platform, env: {} }, Date, Math,
    setTimeout: (callback: () => void, delayMs: number) => {
      timers.push({ callback, delayMs })
      return { unref: () => {} }
    },
    require: (name: string) => name in dependencies ? dependencies[name] : require(name),
  })
  module.exports.setWorkOSAuthStoreReadRecoveredListener(() => { recoveredListenerCalls += 1 })

  // Several callers hit the unreadable store; one retry is pending, not one each.
  await module.exports.getSession()
  await module.exports.getSession()
  assert.equal(module.exports.isWorkOSAuthSavedSignInUnreadable(), true)
  assert.equal(timers.length, 1)
  assert.ok(timers[0].delayMs >= 5_000 && timers[0].delayMs <= 5_100, `waits out the cool-down, got ${timers[0].delayMs}`)
  assert.equal(loads, 2)

  // Still unreadable when the cool-down ends: try again after the next one.
  timers[0].callback()
  await new Promise(setImmediate)
  assert.equal(loads, 3)
  assert.equal(timers.length, 2)
  assert.equal(recoveredListenerCalls, 0)

  // The keychain answers: the retry loads the session, the windows are told,
  // and the loop stops.
  unavailable = false
  timers[1].callback()
  await new Promise(setImmediate)
  assert.equal(loads, 4)
  assert.equal(recoveredListenerCalls, 1)
  assert.equal(module.exports.isWorkOSAuthSavedSignInUnreadable(), false)
  assert.equal(timers.length, 2)
})
