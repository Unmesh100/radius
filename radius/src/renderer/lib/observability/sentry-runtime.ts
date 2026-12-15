import { createFeedbackCorrelation } from './feedback-correlation'
import { privateReplayOptions } from './replay-policy'
import { setDiagnosticReporter } from '@inspector/logger'
import { sanitizeSentryBreadcrumb, sanitizeSentryEvent, sanitizeSentryLog, safeErrorAttributes } from '@inspector/observability'
import * as Sentry from '@sentry/electron/renderer'
import { init as reactInit } from '@sentry/react'
import { getRadiusCoreSentryDiagnostics } from '@renderer/features/radius-core-surfaces/browser-shell-shim'
import { createChatDeliveryReporter, recordChatDeliveryDiagnostic, setChatDeliveryReporter } from '@shared/observability/chat-delivery-diagnostics'
import { shouldFilterRendererExtensionError } from '@shared/observability/chat-failure-sentry-filter'
import {
  sentryDiagnosticTraceSampleRate,
  trackSentryDiagnosticState,
  withSentryDiagnosticFilter,
} from '@shared/observability/sentry-diagnostics'

import {
  buildRadiusBrowserSentryRelease,
  buildRadiusBrowserSentryTags,
  getRadiusBrowserSentryEnvironment,
  readRadiusBrowserSentryDsn,
  shouldEnableRadiusBrowserSentry,
  RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_RENDERER,
} from '@shared/observability/sentry-config'

type FrameworkInit = NonNullable<Parameters<typeof Sentry.init>[1]>

// Only the chat build always hands off replay after the composer is ready.
// A build-time condition keeps the recorder out of its initial import graph.
declare const __RADIUS_SPLIT_REPLAY__: boolean
const inlineReplay = typeof __RADIUS_SPLIT_REPLAY__ !== 'undefined' && __RADIUS_SPLIT_REPLAY__
  ? undefined
  : Sentry.replayIntegration

let initialized = false
let enabled = false
let diagnosticsEnabled = false
let replayStarted = false
const feedbackCorrelation = createFeedbackCorrelation()

// Passing the entire SDK namespace to callbacks keeps every re-export alive
// in each renderer bundle. Expose only the operations our adapters use; these
// are the original SDK functions, with the same client and privacy filters.
const rendererSdk = {
  addBreadcrumb: Sentry.addBreadcrumb,
  captureEvent: Sentry.captureEvent,
  captureException: Sentry.captureException,
  captureMessage: Sentry.captureMessage,
  logger: Sentry.logger,
  metrics: Sentry.metrics,
  spanToBaggageHeader: Sentry.spanToBaggageHeader,
  spanToTraceHeader: Sentry.spanToTraceHeader,
  startInactiveSpan: Sentry.startInactiveSpan,
  withActiveSpan: Sentry.withActiveSpan,
}

function fullDiagnostics(): boolean {
  return diagnosticsEnabled
}

export function initSentryRenderer(options: { feedback?: boolean; deferReplay?: boolean } = {}): void {
  if (initialized) return

  const metadata = {
    releaseLane: __RADIUS_BROWSER_RELEASE_LANE__,
    releaseChannel: __RADIUS_BROWSER_RELEASE_CHANNEL__,
    updateChecksEnabled: __RADIUS_BROWSER_UPDATE_CHECKS_ENABLED__,
  }
  const dsn = readRadiusBrowserSentryDsn(__RADIUS_BROWSER_SENTRY_DSN__, '')
  enabled = shouldEnableRadiusBrowserSentry({
    dsn,
    forceEnableInDev: __RADIUS_BROWSER_SENTRY_ENABLE_DEV__,
    isPackaged: !import.meta.env.DEV,
  })

  if (!enabled) {
    initialized = true
    return
  }

  try {
    Sentry.init(
      {
        dsn,
        environment: getRadiusBrowserSentryEnvironment({ ...metadata, version: __RADIUS_BROWSER_VERSION__ }, !import.meta.env.DEV),
        release: buildRadiusBrowserSentryRelease(__RADIUS_BROWSER_VERSION__),
        tracesSampler: ({ inheritOrSampleWith }) => sentryDiagnosticTraceSampleRate(
          fullDiagnostics(), 0.3, inheritOrSampleWith,
        ),
        enableLogs: true,
        sendDefaultPii: false,
        maxBreadcrumbs: 60,
        maxValueLength: 1024,
        beforeBreadcrumb: sanitizeSentryBreadcrumb,
        beforeSendLog: sanitizeSentryLog,
        beforeSendTransaction: sanitizeSentryEvent,
        tracePropagationTargets: [/^https:\/\/(?:www\.)?(?:radiusbrowser\.com|tryinspector\.com|release-kit\.dev)(?:\/|$)/],
        integrations: (integrations) => [
          ...integrations.map((integration) => withSentryDiagnosticFilter(integration, fullDiagnostics)),
          Sentry.browserTracingIntegration(),
          // No renderer eventLoopBlockIntegration: @sentry/electron 7.10 reports visibility only at init and
          // pauses its main-side watchdog on the first blur only, so throttled background renderers emit an
          // ANR every few seconds (RADIUS-AA, ~53k events in 7 days). Main-process blocks are covered by
          // main-block-reporter.ts.
          ...(!inlineReplay || options.deferReplay ? [] : [inlineReplay(privateReplayOptions)]),
          Sentry.feedbackIntegration({ autoInject: options.feedback === true, showName: false, showEmail: false, useSentryUser: { name: '', email: '' }, enableScreenshot: false, buttonLabel: 'Report a problem', formTitle: 'Report a problem' }),
        ],
        replaysSessionSampleRate: 0.005,
        replaysOnErrorSampleRate: 0.01,
        ignoreErrors: [...RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_RENDERER],
        initialScope: {
          tags: buildRadiusBrowserSentryTags(metadata),
        },
        beforeSend(event) {
          if (!fullDiagnostics() && shouldFilterRendererExtensionError(event)) {
            return null
          }
          if (event.event_id && event.exception) feedbackCorrelation.remember(event.event_id)
          return sanitizeSentryEvent(event)
        },
      },
      reactInit as FrameworkInit,
    )
    Sentry.getClient()?.on('beforeSendFeedback', feedbackCorrelation.attach)
    // Electron's renderer SDK ignores initialScope; set this after init.
    Sentry.setTag('chatDeliveryRuntime', import.meta.env.DEV || __RADIUS_BROWSER_SENTRY_ENABLE_DEV__ ? 'development' : 'packaged')
    // Main owns the verified diagnostic state, including auth-read recovery.
    // Internal pages have a ContentView bridge before their browserShell shim.
    const diagnostics = window.browserShell?.sentryDiagnostics
      ?? (window.contentViewPage ? getRadiusCoreSentryDiagnostics() : undefined)
    if (diagnostics) {
      trackSentryDiagnosticState(diagnostics, (active) => {
        diagnosticsEnabled = active
        Sentry.setTag('fullDiagnostics', String(active))
      })
    }
    setDiagnosticReporter((level, component, args) => Sentry.logger[level]('renderer.operational_warning', { component, argumentCount: args.length, ...safeErrorAttributes(args.find(value => value instanceof Error)) }))
    setChatDeliveryReporter(createChatDeliveryReporter(rendererSdk))
    recordChatDeliveryDiagnostic('diagnostics.ready')
    initialized = true
    replayStarted = Boolean(inlineReplay) && !options.deferReplay
  } catch (error) {
    console.warn('[radius:sentry-runtime] Failed to initialize:', error)
    initialized = true
    enabled = false
  }
}

/** Error capture is initialized synchronously. Pages with an interactive boot
 * shell can install the optional DOM recorder after their input handoff. */
export function startSentryReplay(): void {
  if (!initialized || !enabled || replayStarted) return
  replayStarted = true
  if (!inlineReplay) {
    void import('./deferred-replay')
      .then(({ installReplay }) => installReplay())
      .catch((error) => console.warn('[radius:sentry-runtime] Failed to start replay:', error))
    return
  }
  try {
    Sentry.addIntegration(inlineReplay(privateReplayOptions))
  } catch (error) {
    console.warn('[radius:sentry-runtime] Failed to start replay:', error)
  }
}

export function isSentryRendererEnabled(): boolean {
  return enabled
}

// Single gated entry point to the Sentry SDK from the renderer. All
// renderer-side adapters should call `withSentryRenderer` rather than
// reading the SDK directly, so the enabled-check is consolidated.
export function withSentryRenderer<T>(fn: (sentry: SentryRendererSdk) => T): T | undefined {
  if (!enabled) return undefined
  return fn(rendererSdk)
}

export type SentryRendererSdk = typeof rendererSdk
