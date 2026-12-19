import type { BrowserShellWorkOSAuthSession } from '../../../shared/workos-auth/contracts'
import { buildRadiusSentryUserContext, type RadiusSentryUserContext } from './sentry-user-context'

type SentryUserSyncSink = {
  setTag: (key: string, value: string) => void
  setUser: (user: RadiusSentryUserContext) => void
}

type SentryUserSynchronizerRuntime = {
  getInstallId: () => string
  getWorkOSAuthSession: () => Promise<BrowserShellWorkOSAuthSession>
  onSessionReadError?: (error: unknown) => void
  onUserChanged?: (user: RadiusSentryUserContext) => void
  scheduleRetry?: (callback: () => void, delayMs: number) => () => void
  withSentryMain: (fn: (sentry: SentryUserSyncSink) => void) => void | undefined
}

const INITIAL_RETRY_DELAY_MS = 1_000
// A keychain that is still unavailable after the first few retries usually
// stays that way until the app restarts. Keep checking, but rarely: at the
// old 30 second ceiling one stuck install re-read the session about a
// hundred times an hour for days.
const MAX_RETRY_DELAY_MS = 5 * 60_000

export function createSentryUserSynchronizer(runtime: SentryUserSynchronizerRuntime): () => Promise<void> {
  let syncGeneration = 0
  let retryDelayMs = INITIAL_RETRY_DELAY_MS
  let cancelRetry: (() => void) | undefined
  const scheduleRetry = runtime.scheduleRetry ?? ((callback, delayMs) => {
    const timer = setTimeout(callback, delayMs)
    timer.unref()
    return () => clearTimeout(timer)
  })

  return async function syncSentryUser(): Promise<void> {
    cancelRetry?.()
    cancelRetry = undefined
    const generation = ++syncGeneration
    const installId = runtime.getInstallId()
    runtime.withSentryMain((Sentry) => {
      Sentry.setTag('installId', installId)
    })

    const session = await runtime.getWorkOSAuthSession().catch((error) => {
      runtime.onSessionReadError?.(error)
      return null
    })

    if (generation !== syncGeneration) {
      return
    }

    if (!session) {
      // Keep the last verified identity (including the cached startup ID).
      // A later successful read need not emit an auth-change event, so retry
      // independently. Back off while Keychain remains unavailable.
      cancelRetry = scheduleRetry(() => {
        if (generation === syncGeneration) void syncSentryUser()
      }, retryDelayMs)
      retryDelayMs = Math.min(retryDelayMs * 2, MAX_RETRY_DELAY_MS)
      return
    }
    retryDelayMs = INITIAL_RETRY_DELAY_MS
    const user = buildRadiusSentryUserContext(session, installId)
    runtime.onUserChanged?.(user)
    runtime.withSentryMain((Sentry) => {
      Sentry.setUser(user)
      Sentry.setTag('installId', installId)
    })
  }
}
