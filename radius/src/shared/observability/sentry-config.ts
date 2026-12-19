import { ADE_UPDATE_CHANNEL, WRECKING_BALL_UPDATE_CHANNEL } from '../updates/channels.ts'

export const RADIUS_BROWSER_APP_ID = 'radiusbrowser'
export const RADIUS_BROWSER_SENTRY_DSN =
  ''
export const RADIUS_BROWSER_SENTRY_PROJECT = 'radius'
// Environment for agent-harness (eval fleet) launches, kept apart from the
// release channels real users report under.
export const RADIUS_BROWSER_SENTRY_EVAL_ENVIRONMENT = 'eval'

export type RadiusBrowserSentryMetadata = {
  version?: string
  releaseLane?: string
  releaseChannel?: string
  updateChecksEnabled?: boolean
}

// Patterns shared by both processes — these can come from either side and
// rarely indicate an actionable issue.
export const RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_SHARED: Array<string | RegExp> = [
  'Non-Error promise rejection captured',
  'AbortError',
  'Request aborted',
]

// Main-process-only noise: macOS power management, Rosetta sysctl probes.
export const RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_MAIN_ONLY: Array<string | RegExp> = [
  /sysctl\.proc_translated/,
  /powerMonitor/,
]

// Renderer-only noise: browser-internal layout warnings and offline-network
// errors that the user already sees in the UI.
export const RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_RENDERER_ONLY: Array<string | RegExp> = [
  /ResizeObserver loop/,
  /Failed to fetch/,
  /ERR_NETWORK/,
  /ERR_INTERNET_DISCONNECTED/,
  /net::ERR_/,
]

export const RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_MAIN: ReadonlyArray<string | RegExp> = [
  ...RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_SHARED,
  ...RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_MAIN_ONLY,
]

export const RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_RENDERER: ReadonlyArray<string | RegExp> = [
  ...RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_SHARED,
  ...RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_RENDERER_ONLY,
]

export function buildRadiusBrowserSentryRelease(version: string | null | undefined): string {
  const normalized = typeof version === 'string' && version.trim() ? version.trim() : '0.0.0'
  return `${RADIUS_BROWSER_APP_ID}@${normalized}`
}

export function getRadiusBrowserSentryEnvironment(
  metadata: RadiusBrowserSentryMetadata,
  isPackaged: boolean,
): string {
  if (!isPackaged) return 'local'
  // A build packaged on a developer machine carries no release metadata and
  // defaults to the development lane. It shares a nightly's version string,
  // but its reports are not a release channel's users.
  if (metadata.releaseLane?.trim() === 'development') return 'local'
  if (metadata.version?.includes('-nightly.')) return 'nightly'
  if (metadata.version?.includes(`-${WRECKING_BALL_UPDATE_CHANNEL}.`)) return WRECKING_BALL_UPDATE_CHANNEL
  if (metadata.version?.includes(`-${ADE_UPDATE_CHANNEL}.`)) return ADE_UPDATE_CHANNEL
  const env = metadata.releaseChannel?.trim()
  if (env) return env
  return 'stable'
}

export function buildRadiusBrowserSentryTags(
  metadata: RadiusBrowserSentryMetadata,
): Record<string, string> {
  return {
    appId: RADIUS_BROWSER_APP_ID,
    releaseLane: metadata.releaseLane || 'unknown',
    releaseChannel: metadata.releaseChannel || 'stable',
    updateChecksEnabled: String(Boolean(metadata.updateChecksEnabled)),
  }
}

export function shouldEnableRadiusBrowserSentry(input: {
  dsn: string | null | undefined
  isPackaged: boolean
  forceEnableInDev?: boolean
}): boolean {
  const hasDsn = Boolean(input.dsn?.trim())
  return hasDsn && (input.isPackaged || input.forceEnableInDev === true)
}

export function readRadiusBrowserSentryDsn(
  primary: string | null | undefined,
  fallback: string | null | undefined,
): string {
  return primary?.trim() || fallback?.trim() || ''
}
