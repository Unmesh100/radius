import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { BrowserShellWorkOSAuthSession } from '../../src/shared/workos-auth/contracts.ts'
import { buildRadiusSentryUserContext } from '../../src/main/lib/observability/sentry-user-context.ts'
import { createSentryUserSynchronizer } from '../../src/main/lib/observability/sentry-user-sync.ts'
import { readSentryDiagnosticUser, writeSentryDiagnosticUser } from '../../src/main/lib/observability/sentry-diagnostic-state.ts'

const MAIN_PROCESS_SOURCE = readFileSync(join(process.cwd(), 'src/main/index.ts'), 'utf8')

function workOSSession(
  user: Partial<NonNullable<BrowserShellWorkOSAuthSession['user']>>,
): BrowserShellWorkOSAuthSession {
  return {
    authenticated: true,
    user: {
      id: 'user_123',
      email: 'Ada@Example.COM',
      firstName: 'Ada',
      lastName: 'Lovelace',
      ...user,
    } as NonNullable<BrowserShellWorkOSAuthSession['user']>,
    expiresAt: Date.now() + 60_000,
    sessionId: 'session_123',
    pendingEmailVerification: null,
  }
}

test('Sentry user context prefers authenticated WorkOS identity', () => {
  assert.deepEqual(
    buildRadiusSentryUserContext(workOSSession({}), 'install_123'),
    {
      id: 'user_123',
      email: 'ada@example.com',
      username: 'Ada Lovelace',
    },
  )
})

test('Sentry user context falls back to install id when signed out', () => {
  assert.deepEqual(
    buildRadiusSentryUserContext({
      authenticated: false,
      user: null,
      expiresAt: null,
      sessionId: null,
      pendingEmailVerification: null,
    }, 'install_123'),
    { id: 'install_123' },
  )
})

test('Sentry user context keeps an anonymous fallback id for malformed sessions', () => {
  assert.deepEqual(
    buildRadiusSentryUserContext(workOSSession({ id: '  ', firstName: '', lastName: '', email: 'User@Example.com' }), 'install_123'),
    {
      id: 'install_123',
      email: 'user@example.com',
      username: 'User@Example.com',
    },
  )
})

test('Sentry user sync ignores stale WorkOS session reads', async () => {
  const sessionReads: Array<(session: BrowserShellWorkOSAuthSession) => void> = []
  const sentryUsers: unknown[] = []
  const diagnosticUsers: string[] = []
  const syncSentryUser = createSentryUserSynchronizer({
    getInstallId: () => 'install_123',
    onUserChanged: (user) => diagnosticUsers.push(user.id),
    getWorkOSAuthSession: () => new Promise<BrowserShellWorkOSAuthSession>((resolve) => {
      sessionReads.push(resolve)
    }),
    withSentryMain: (fn) => {
      fn({
        setTag: () => undefined,
        setUser: (user) => sentryUsers.push(user),
      })
    },
  })

  const staleSync = syncSentryUser()
  const latestSync = syncSentryUser()

  assert.equal(sessionReads.length, 2)
  sessionReads[1]({
    authenticated: false,
    user: null,
    expiresAt: null,
    sessionId: null,
    pendingEmailVerification: null,
  })
  await latestSync
  assert.deepEqual(sentryUsers.at(-1), { id: 'install_123' })

  sessionReads[0](workOSSession({ id: 'stale_user', email: 'stale@example.com' }))
  await staleSync

  assert.deepEqual(sentryUsers.at(-1), { id: 'install_123' })
  assert.equal(
    sentryUsers.some((user) => typeof user === 'object' && user !== null && 'id' in user && user.id === 'stale_user'),
    false,
  )
  assert.deepEqual(diagnosticUsers, ['install_123'])
})

test('main process resyncs Sentry user context after WorkOS auth changes', () => {
  assert.match(
    MAIN_PROCESS_SOURCE,
    /registerWorkOSAuthIpcHandlers\(\{\s*openAuthWindow: openWorkOSAuthPagePopup,\s*(?:restartApp: \(\) => \{[\s\S]*?\n {4}\},\s*)?onChanged:\s*\(\) => \{[\s\S]*?void syncSentryUser\(\)[\s\S]*?\n {4}\},\s*\}\)/,
  )
})

test('unavailable auth keeps the cached diagnostic account and recovers without an auth event', async (t) => {
  const previous = process.env.RADIUS_SENTRY_FULL_DIAGNOSTICS_USER_IDS
  const diagnosticAccount = { id: 'user_01TESTDIAGNOSTIC0000000000' }
  process.env.RADIUS_SENTRY_FULL_DIAGNOSTICS_USER_IDS = diagnosticAccount.id
  const userData = mkdtempSync(join(tmpdir(), 'sentry-auth-recovery-'))
  t.after(() => {
    if (previous === undefined) delete process.env.RADIUS_SENTRY_FULL_DIAGNOSTICS_USER_IDS
    else process.env.RADIUS_SENTRY_FULL_DIAGNOSTICS_USER_IDS = previous
    rmSync(userData, { recursive: true, force: true })
  })
  writeSentryDiagnosticUser(userData, diagnosticAccount)
  const retries: Array<{ callback: () => void; delayMs: number; canceled: boolean }> = []
  const users: string[] = []
  let available = false
  let authSession = workOSSession(diagnosticAccount)
  const sync = createSentryUserSynchronizer({
    getInstallId: () => 'install_123',
    getWorkOSAuthSession: async () => {
      if (!available) throw new Error('Keychain unavailable')
      return authSession
    },
    onUserChanged: (user) => writeSentryDiagnosticUser(userData, user),
    withSentryMain: (fn) => fn({ setUser: (user) => users.push(user.id), setTag: () => {} }),
    scheduleRetry: (callback, delayMs) => {
      const retry = { callback, delayMs, canceled: false }
      retries.push(retry)
      return () => { retry.canceled = true }
    },
  })

  await sync()
  assert.deepEqual(readSentryDiagnosticUser(userData), diagnosticAccount)
  assert.deepEqual(users, [])
  assert.equal(retries[0].delayMs, 1_000)
  retries[0].callback()
  await new Promise(setImmediate)
  assert.equal(retries[1].delayMs, 2_000)
  available = true
  retries[1].callback()
  await new Promise(setImmediate)
  assert.deepEqual(users, [diagnosticAccount.id])
  assert.deepEqual(readSentryDiagnosticUser(userData), diagnosticAccount)

  available = false
  await sync()
  const staleRetry = retries.at(-1)!
  assert.equal(staleRetry.delayMs, 1_000, 'successful recovery resets backoff')
  available = true
  authSession = { authenticated: false, user: null, expiresAt: null, sessionId: null }
  await sync()
  assert.equal(staleRetry.canceled, true)
  assert.equal(readSentryDiagnosticUser(userData), null)
  assert.deepEqual(users, [diagnosticAccount.id, 'install_123'])
  authSession = workOSSession(diagnosticAccount)
  staleRetry.callback()
  await new Promise(setImmediate)
  assert.deepEqual(users, [diagnosticAccount.id, 'install_123'], 'canceled retry cannot re-enable after sign-out')
})

test('a stale failed auth read does not retry after a confirmed account change', async () => {
  let rejectRead!: (error: Error) => void
  let reads = 0
  let retries = 0
  const users: string[] = []
  const sync = createSentryUserSynchronizer({
    getInstallId: () => 'install_123',
    getWorkOSAuthSession: () => ++reads === 1
      ? new Promise((_resolve, reject) => { rejectRead = reject })
      : Promise.resolve(workOSSession({ id: 'other' })),
    onUserChanged: (user) => users.push(user.id),
    withSentryMain: () => {},
    scheduleRetry: () => { retries += 1; return () => {} },
  })
  const pending = sync()
  await sync()
  rejectRead(new Error('stale Keychain failure'))
  await pending
  assert.deepEqual(users, ['other'])
  assert.equal(retries, 0)
})

test('auth that stays unavailable is re-read ever more rarely, up to once every five minutes', async () => {
  const delays: number[] = []
  let retry: (() => void) | undefined
  let reads = 0
  const sync = createSentryUserSynchronizer({
    getInstallId: () => 'install_123',
    getWorkOSAuthSession: async () => {
      reads += 1
      throw new Error('Keychain unavailable')
    },
    withSentryMain: (fn) => fn({ setUser: () => assert.fail('no identity was read'), setTag: () => {} }),
    scheduleRetry: (callback, delayMs) => {
      delays.push(delayMs)
      retry = callback
      return () => {}
    },
  })

  await sync()
  for (let attempt = 0; attempt < 11; attempt += 1) {
    retry!()
    await new Promise(setImmediate)
  }
  assert.deepEqual(delays, [
    1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 64_000, 128_000, 256_000, 300_000, 300_000, 300_000,
  ])
  assert.equal(reads, 12)
  // One hour of a stuck keychain at the ceiling is 12 reads; the old 30 second
  // ceiling made it 120.
  assert.equal(3_600_000 / delays.at(-1)!, 12)
})
