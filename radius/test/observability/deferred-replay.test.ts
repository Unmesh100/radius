import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import test from 'node:test'
const require = createRequire(import.meta.url)
const { transformSync } = createRequire(require.resolve('tsx/package.json'))('esbuild')
function evaluate(path: string, dependencies: Record<string, unknown>, globals = {}) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const { code } = transformSync(source, { loader: 'ts', format: 'cjs', supported: { 'dynamic-import': false }, define: { 'import.meta.env.DEV': 'false' } })
  const module = { exports: {} as Record<string, (...args: unknown[]) => unknown> }
  vm.runInNewContext(code, { module, exports: module.exports, ...globals, require(name: string) {
    assert(name in dependencies, 'Unexpected dependency: ' + name)
    return dependencies[name]
  } })
  return module.exports
}

function fixture(enabled = true, failReplay = false, splitReplay = false) {
  const calls: string[] = []
  let options: Record<string, unknown> = {}, replayOptions: unknown
  const sdk = {
    addBreadcrumb() {}, captureEvent() {}, captureException() {}, captureMessage() {},
    logger: { info() {}, warn() {}, error() {} }, metrics: { count() {}, distribution() {} },
    spanToBaggageHeader() {}, spanToTraceHeader() {}, startInactiveSpan() {}, withActiveSpan() {},
    init(value: { integrations: (defaults: unknown[]) => unknown[] }) { options = value; calls.push('errors'); value.integrations([]) },
    browserTracingIntegration: () => ({}), feedbackIntegration: () => ({}),
    replayIntegration(value: unknown) { calls.push('replay'); replayOptions = value; if (failReplay) throw Error('Replay failed'); return {} },
    addIntegration: () => calls.push('install'), getClient: () => ({ on() {} }), setTag() {},
  }
  const privacy = { maskAllText: true, maskAllInputs: true, blockAllMedia: true }
  const runtime = evaluate('../../src/renderer/lib/observability/sentry-runtime.ts', {
    get './deferred-replay'() {
      calls.push('load')
      return evaluate('../../src/renderer/lib/observability/deferred-replay.ts', {
        '@sentry/electron/renderer': sdk, './replay-policy': { privateReplayOptions: privacy },
      })
    },
    './feedback-correlation': { createFeedbackCorrelation: () => ({ remember() {}, attach() {} }) },
    './replay-policy': { privateReplayOptions: privacy }, '@inspector/logger': { setDiagnosticReporter() {} },
    '@inspector/observability': {}, '@sentry/electron/renderer': sdk, '@sentry/react': { init() {} },
    '@renderer/features/radius-core-surfaces/browser-shell-shim': {},
    '@shared/observability/chat-delivery-diagnostics': { setChatDeliveryReporter() {}, createChatDeliveryReporter() {}, recordChatDeliveryDiagnostic() {} },
    '@shared/observability/chat-failure-sentry-filter': {},
    '@shared/observability/sentry-diagnostics': {},
    '@shared/observability/sentry-config': { readRadiusBrowserSentryDsn: () => 'https://public@sentry.invalid/1',
      shouldEnableRadiusBrowserSentry: () => enabled, getRadiusBrowserSentryEnvironment() {}, buildRadiusBrowserSentryRelease() {},
      buildRadiusBrowserSentryTags() {}, RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_RENDERER: [] },
  }, { __RADIUS_SPLIT_REPLAY__: splitReplay, window: {}, console: { warn: () => calls.push('warning') },
    __RADIUS_BROWSER_RELEASE_LANE__: 'test', __RADIUS_BROWSER_RELEASE_CHANNEL__: 'test',
    __RADIUS_BROWSER_UPDATE_CHECKS_ENABLED__: false, __RADIUS_BROWSER_SENTRY_DSN__: '',
    __RADIUS_BROWSER_SENTRY_ENABLE_DEV__: false, __RADIUS_BROWSER_VERSION__: '1' })
  return { runtime, sdk, calls, privacy, options: () => options, replayOptions: () => replayOptions }
}

test('renderer adapter exposes original telemetry operations without leaking the SDK namespace', () => {
  const f = fixture()
  let invoked = false
  assert.equal(f.runtime.withSentryRenderer(() => { invoked = true }), undefined)
  assert.equal(invoked, false)
  f.runtime.initSentryRenderer({ deferReplay: true })
  const adapter = f.runtime.withSentryRenderer((sdk: Record<string, unknown>) => sdk) as Record<string, unknown>
  assert.deepEqual(Object.keys(adapter).sort(), [
    'addBreadcrumb', 'captureEvent', 'captureException', 'captureMessage', 'logger', 'metrics',
    'spanToBaggageHeader', 'spanToTraceHeader', 'startInactiveSpan', 'withActiveSpan',
  ].sort())
  for (const key of Object.keys(adapter)) assert.equal(adapter[key], f.sdk[key as keyof typeof f.sdk])
  assert.equal(adapter.init, undefined)
  assert.equal(adapter.replayIntegration, undefined)
  const disabled = fixture(false)
  disabled.runtime.initSentryRenderer()
  disabled.runtime.withSentryRenderer(() => { invoked = true })
  assert.equal(invoked, false)
})

test('deferred replay keeps early errors and sampling/privacy policy, installs once after handoff', () => {
  const f = fixture()
  f.runtime.startSentryReplay()
  assert.deepEqual(f.calls, [])
  f.runtime.initSentryRenderer({ deferReplay: true })
  assert.equal(f.runtime.isSentryRendererEnabled(), true)
  assert.deepEqual(f.calls, ['errors'])
  assert.equal(f.options().replaysSessionSampleRate, .005)
  assert.equal(f.options().replaysOnErrorSampleRate, .01)
  f.runtime.startSentryReplay(); f.runtime.startSentryReplay(); f.runtime.initSentryRenderer()
  assert.deepEqual(f.calls, ['errors', 'replay', 'install'])
  assert.equal(f.replayOptions(), f.privacy)
})

test('chat loads the optional recorder only once, after handoff, with the same privacy policy', async () => {
  for (const fail of [false, true]) {
    const f = fixture(true, fail, true)
    f.runtime.initSentryRenderer({ deferReplay: true })
    assert.deepEqual(f.calls, ['errors'])
    f.runtime.startSentryReplay()
    f.runtime.startSentryReplay()
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.deepEqual(f.calls, ['errors', 'load', 'replay', fail ? 'warning' : 'install'])
    assert.equal(f.replayOptions(), f.privacy)
    assert.equal(f.runtime.isSentryRendererEnabled(), true)
  }
})

test('ordinary entrypoints retain immediate replay, disabled telemetry installs nothing', () => {
  const f = fixture(); f.runtime.initSentryRenderer(); f.runtime.startSentryReplay()
  assert.deepEqual(f.calls, ['errors', 'replay'])
  const disabled = fixture(false); disabled.runtime.initSentryRenderer({ deferReplay: true }); disabled.runtime.startSentryReplay()
  assert.deepEqual(disabled.calls, [])
})

test('optional replay failure leaves error reporting enabled and does not retry', () => {
  const f = fixture(true, true); f.runtime.initSentryRenderer({ deferReplay: true })
  f.runtime.startSentryReplay(); f.runtime.startSentryReplay()
  assert.equal(f.runtime.isSentryRendererEnabled(), true)
  assert.deepEqual(f.calls, ['errors', 'replay', 'warning'])
})

for (const alreadyDismissed of [false, true]) test(`chat replay waits for input handoff and idle (dismissed=${alreadyDismissed})`, () => {
  let handoff = () => {}, idle = () => {}, hide = () => {}, started = 0, retired = 0
  const runtime = evaluate('../../src/renderer/internal-pages/chat/replay-startup.ts', {
    './prelaunch-composer': { onPrelaunchBootShellDismiss(callback: () => void) {
      handoff = callback; if (alreadyDismissed) callback(); return () => retired++
    } },
  }, { window: { requestIdleCallback(callback: () => void) { idle = callback; return 1 }, cancelIdleCallback() { idle = () => {} },
    addEventListener(_name: string, callback: () => void) { hide = callback }, removeEventListener() {} } })
  runtime.startChatReplayAfterHandoff(() => started++)
  assert.equal(started, 0)
  if (!alreadyDismissed) { idle(); assert.equal(started, 0); handoff() }
  assert.equal(started, 0)
  idle(); assert.equal(started, 1)
  // A second document retires before idle: no optional work after navigation.
  runtime.startChatReplayAfterHandoff(() => started++)
  handoff(); hide(); idle()
  assert.equal(started, 1)
  assert.equal(retired, 1)
})
