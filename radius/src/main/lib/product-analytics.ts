import { isBrowserTelemetryEvent, normalizeBrowserTelemetryProperties, type BrowserTelemetryEvent, type BrowserTelemetryProperties } from '@inspector/contracts'
import { telemetryDisabled } from './observability/telemetry-switch'
import { createBrowserTelemetryDelivery, type BrowserTelemetryDeliveryResult } from './browser-telemetry-delivery'
import { withSentryMain } from './observability/sentry-runtime'

import { app, BrowserWindow, ipcMain, net, powerMonitor } from 'electron'
import { join } from 'node:path'
import { createNuxAnalyticsOutbox } from './nux-analytics-outbox'

import { getInstallId } from '@main/lib/install-id'
import { getInstallMethod } from '@main/lib/install-method'
import { getWorkOSAuthAccessToken } from '@main/lib/workos-auth'
import {
  createProductAnalyticsActivityTracker,
  PRODUCT_ANALYTICS_ACTIVE_INTERVAL_MS,
} from '@main/lib/product-analytics-activity'
import {
  isProductAnalyticsNuxEvent,
  normalizeProductAnalyticsProperties,
  PRODUCT_ANALYTICS_CAPTURE_CHANNEL,
  PRODUCT_ANALYTICS_NUX_EVENTS,
  shouldLoadProductAnalyticsAuthentication,
  type ProductAnalyticsEvent,
  type ProductAnalyticsNuxEvent,
  type ProductAnalyticsNuxProperties,
} from '@shared/product-analytics/contracts'

const ANALYTICS_ENDPOINT_PATH = '/api/analytics/events'
const PRODUCT_ANALYTICS_EVENTS = new Set<ProductAnalyticsEvent>([
  'radius_active_interval',
  'radius_message_sent',
  'radius_omnibox_search',
  ...PRODUCT_ANALYTICS_NUX_EVENTS,
])

let registered = false
let nuxDelivery: ReturnType<typeof createNuxAnalyticsOutbox> | undefined

function getBackendBaseUrl(): string | null {
  if (telemetryDisabled()) return null
  const value = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.MAIN_VITE_INSPECTOR_API_BASE_URL?.trim()
  return value ? value.replace(/\/$/, '') : null
}

function isProductAnalyticsEvent(value: unknown): value is ProductAnalyticsEvent {
  return typeof value === 'string' && PRODUCT_ANALYTICS_EVENTS.has(value as ProductAnalyticsEvent)
}

async function sendProductAnalyticsEvent(
  event: ProductAnalyticsEvent,
  rawProperties?: unknown,
  options: { includeAuthentication?: boolean } = {},
): Promise<boolean> {
  const backendBaseUrl = getBackendBaseUrl()
  if (!backendBaseUrl) return false

  const isNuxEvent = isProductAnalyticsNuxEvent(event)
  const accessToken = shouldLoadProductAnalyticsAuthentication(event, options.includeAuthentication)
    ? await getWorkOSAuthAccessToken().catch(() => null)
    : null
  if (!accessToken && !isNuxEvent) return false
  const properties = normalizeProductAnalyticsProperties(event, rawProperties)
  if (isNuxEvent && !properties) return false

  try {
    const response = await postAnalyticsEvent(backendBaseUrl, event, properties, accessToken)
    return response.ok
  } catch {
    return false
  }
}

async function postAnalyticsEvent(
  baseUrl: string,
  event: ProductAnalyticsEvent,
  properties: unknown,
  accessToken: string | null,
  signal?: AbortSignal,
): Promise<Response> {
  return net.fetch(new URL(ANALYTICS_ENDPOINT_PATH, `${baseUrl}/`).toString(), {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      'X-Install-Id': getInstallId(),
      // Website, install script or Homebrew: lets onboarding and retention be split by how Radius was installed.
      'X-Install-Method': await getInstallMethod(),
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify({ event, ...(properties ? { properties } : {}) }),
  })
}

function getNuxDelivery() {
  return nuxDelivery ??= createNuxAnalyticsOutbox({
    path: join(app.getPath('userData'), 'nux-analytics-outbox'),
    send: async ({ event, properties }, liveAccessToken) => {
      const baseUrl = getBackendBaseUrl()
      if (!baseUrl) return 'retry'
      const response = await postAnalyticsEvent(baseUrl, event, properties, await liveAccessToken ?? null, AbortSignal.timeout(10_000))
      if (response.ok) return 'sent'
      return response.status === 408 || response.status === 429 || response.status >= 500 ? 'retry' : 'rejected'
    },
    report: reason => {
      if (Date.now() - lastNuxDeliveryHealthAt < 30_000) return
      lastNuxDeliveryHealthAt = Date.now()
      withSentryMain(Sentry => Sentry.logger.warn('nux.telemetry.delivery_loss', { reason }))
    },
  })
}
let lastNuxDeliveryHealthAt = 0

// The browser RPC is the producer. Renderer IPC cannot invent tool starts.
const browserDelivery = createBrowserTelemetryDelivery({
  send: async ({ event, properties }) => {
    const baseUrl = getBackendBaseUrl()
    if (!baseUrl) return 'rejected'
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race<BrowserTelemetryDeliveryResult>([
        (async () => {
          const token = await getWorkOSAuthAccessToken().catch(() => null)
          if (controller.signal.aborted) return 'retry'
          if (!token) return 'unauthenticated'
          const response = await net.fetch(new URL(ANALYTICS_ENDPOINT_PATH, `${baseUrl}/`).toString(), {
            method: 'POST', signal: controller.signal,
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ event, properties }),
          })
          if (response.ok) return 'sent'
          return response.status === 408 || response.status === 429 || response.status >= 500 ? 'retry' : 'rejected'
        })(),
        new Promise<BrowserTelemetryDeliveryResult>(resolve => {
          timer = setTimeout(() => { controller.abort(); resolve('retry') }, 5_000)
          timer.unref?.()
        }),
      ])
    } catch { return 'retry' }
    finally { if (timer) clearTimeout(timer) }
  },
  health: (health) => {
    // No payloads/credentials. Aggregate losses so an outage cannot flood Sentry.
    browserDeliveryDropped += health.dropped
    if (Date.now() - lastBrowserDeliveryHealthAt < 30_000) return
    lastBrowserDeliveryHealthAt = Date.now()
    withSentryMain(Sentry => Sentry.logger.warn('browser.telemetry.delivery_loss', {
      ...health, dropped: browserDeliveryDropped, component: 'browser-telemetry',
    }))
    browserDeliveryDropped = 0
  },
})
let browserDeliveryDropped = 0
let lastBrowserDeliveryHealthAt = 0

export function captureBrowserProductAnalyticsEvent(event: BrowserTelemetryEvent, raw: BrowserTelemetryProperties): void {
  if (!getBackendBaseUrl()) return
  if (!isBrowserTelemetryEvent(event)) return
  const properties = normalizeBrowserTelemetryProperties(event, raw)
  if (properties) browserDelivery.enqueue({ event, properties })
}

export function captureNuxProductAnalyticsEvent(
  event: ProductAnalyticsNuxEvent,
  properties: ProductAnalyticsNuxProperties,
  options?: { includeAuthentication?: boolean },
): void {
  if (!getBackendBaseUrl()) return
  const normalized = normalizeProductAnalyticsProperties(event, properties)
  if (!normalized || !('nux_run_id' in normalized)) return
  const accessToken = options?.includeAuthentication
    ? getWorkOSAuthAccessToken().catch(() => null)
    : undefined
  getNuxDelivery().enqueue(event, normalized, accessToken)
}

// Requiring both focus and recent system input keeps background update checks and
// hidden/prewarmed surfaces out of the active-user signal.
const captureActiveInterval = createProductAnalyticsActivityTracker({
  capture: () => sendProductAnalyticsEvent('radius_active_interval'),
  getSystemIdleTimeSeconds: () => powerMonitor.getSystemIdleTime(),
  hasFocusedWindow: () => Boolean(BrowserWindow.getFocusedWindow()),
  now: Date.now,
})

export function registerProductAnalyticsHandlers(): void {
  if (registered) return
  registered = true
  ipcMain.on(PRODUCT_ANALYTICS_CAPTURE_CHANNEL, (_ipcEvent, event: unknown, properties: unknown) => {
    if (isProductAnalyticsEvent(event)) void sendProductAnalyticsEvent(event, properties)
  })
  if (!getBackendBaseUrl()) return
  getNuxDelivery().start()
  app.on('browser-window-focus', () => void captureActiveInterval())
  const activeIntervalTimer = setInterval(
    () => void captureActiveInterval(),
    PRODUCT_ANALYTICS_ACTIVE_INTERVAL_MS,
  )
  activeIntervalTimer.unref()
}
