import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import type { WebContents } from 'electron'
import type { BrowserTelemetryEvent, BrowserTelemetryProperties } from '@inspector/contracts'

import { withBrowserCursorActivity } from '../../src/main/features/browser-harness/cursor/activity-scope.ts'
import { releaseBrowserPageSession } from '../../src/main/features/browser-harness/page-session/index.ts'
import { runBrowserHarnessCode } from '../../src/main/features/browser-harness/user-runtime/main.ts'
import { createOperationReview } from '../../src/main/features/browser-harness/user-runtime/operation-review.ts'
import { withLocatorVerbsLazy } from '../../src/main/features/browser-harness/user-runtime/facades/radiuswright.ts'
import { traceBrowserTool } from '../../src/main/features/browser-harness/telemetry/scope.ts'
import { makeHarnessContext } from './helpers/session-fakes.ts'

const telemetryMetadata = {
  tool: 'browser_run',
  provider: 'codex',
  app_version: '1.0.0',
  build_sha: 'unknown',
  release_channel: 'nightly',
  environment: 'eval',
  timeout_ms: 1000,
  unresolved_after_ms: 61000,
} as const

let nextWcId = 998100

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeFakeWebContents() {
  const sentCommands: Array<{ method: string; params: Record<string, unknown> }> = []
  let attached = false
  const dbg = Object.assign(new EventEmitter(), {
    isAttached: () => attached,
    attach: () => { attached = true },
    detach: () => { attached = false },
    sendCommand: async (method: string, params: Record<string, unknown> = {}) => {
      sentCommands.push({ method, params })
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main-frame' } } }
      return {}
    },
  })
  const wc = Object.assign(new EventEmitter(), {
    id: ++nextWcId,
    isDestroyed: () => false,
    getZoomFactor: () => 1,
    getURL: () => 'https://fixture.test/',
    getTitle: () => 'Fixture',
    debugger: dbg,
  }) as unknown as WebContents
  return { wc, sentCommands }
}

function makeRuntimeOptions(
  wc: WebContents,
  code: string,
  overrides: Partial<Parameters<typeof runBrowserHarnessCode>[0]> = {},
): Parameters<typeof runBrowserHarnessCode>[0] {
  return {
    code,
    timeoutMs: 1_000,
    wc,
    helpers: {},
    actionTraceMode: 'off',
    context: makeHarnessContext({ conversationId: `cancel-repro-${wc.id}`, scopeId: `cancel-repro-${wc.id}` }),
    getDomSummary: async () => ({}),
    getVisibleDom: async () => ({}),
    getObservation: async () => ({}),
    captureScreenshot: async () => ({}),
    captureTargetDelta: async () => ({}),
    ...overrides,
  }
}

async function captureUnhandledRejections(run: () => Promise<void>, isolateFromRunner = false): Promise<unknown[]> {
  const rejections: unknown[] = []
  const onUnhandled = (reason: unknown) => {
    rejections.push(reason)
  }
  const previousListeners = isolateFromRunner
    ? process.rawListeners('unhandledRejection')
    : []
  if (isolateFromRunner) {
    process.removeAllListeners('unhandledRejection')
  }
  process.on('unhandledRejection', onUnhandled)
  try {
    await run()
    // Flush several macrotask + microtask turns so Node emits any pending unhandledRejection.
    await delay(20)
    await delay(20)
  } finally {
    process.off('unhandledRejection', onUnhandled)
    for (const listener of previousListeners) {
      process.on('unhandledRejection', listener as NodeJS.UnhandledRejectionListener)
    }
  }
  return rejections
}

test('fire-and-forget cdp input canceled after cell ends does not emit unhandledRejection and still blocks dispatch', async () => {
  const prevObserved = process.env.RADIUS_HARNESS_OBSERVED_FACTS
  process.env.RADIUS_HARNESS_OBSERVED_FACTS = '0'
  const { wc, sentCommands } = makeFakeWebContents()
  const cursorArrival = createDeferred<void>()
  const events: Array<{ event: BrowserTelemetryEvent; properties: BrowserTelemetryProperties }> = []

  try {
    const unhandled = await captureUnhandledRejections(async () => {
      // Keep the outer cursor activity scope alive past the cell end so CdpTransport.send
      // passes validateBrowserCursorInput and hits assertBrowserOperationActive() directly.
      await withBrowserCursorActivity(
        async (_targetId, activity) => {
          if (activity.waitForArrival) await cursorArrival.promise
        },
        async () => {
          const result = await traceBrowserTool(
            telemetryMetadata,
            (event, properties) => { events.push({ event, properties }) },
            async (admit) => {
              admit()
              return runBrowserHarnessCode(makeRuntimeOptions(
                wc,
                `void cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 50, y: 50, button: 'left', clickCount: 1 }); return 'done'`,
              ))
            },
          )
          assert.equal(result.ok, true)
          assert.equal(result.result, 'done')

          // Cell has ended (cellGuard.isCurrent() is false). Release cursor prep now.
          cursorArrival.resolve()
          await delay(20)
        },
      )
    })

    assert.deepEqual(unhandled, [], `expected no unhandledRejection, got: ${unhandled.map(String).join('; ')}`)
    assert.equal(
      sentCommands.some((cmd) => cmd.method === 'Input.dispatchMouseEvent'),
      false,
      'late input must still be blocked from reaching debugger.sendCommand',
    )
    assert.equal(
      events.some((entry) => entry.event === 'radius_browser_tool_late_effect_blocked'),
      true,
      'late_effects_blocked telemetry must still record the blocked late input',
    )
  } finally {
    releaseBrowserPageSession(wc)
    if (prevObserved === undefined) delete process.env.RADIUS_HARNESS_OBSERVED_FACTS
    else process.env.RADIUS_HARNESS_OBSERVED_FACTS = prevObserved
  }
})

test('fire-and-forget cdp input waking after outer cursor scope ends does not emit unhandledRejection', async () => {
  const prevObserved = process.env.RADIUS_HARNESS_OBSERVED_FACTS
  process.env.RADIUS_HARNESS_OBSERVED_FACTS = '0'
  const { wc, sentCommands } = makeFakeWebContents()
  const cursorArrival = createDeferred<void>()

  try {
    const unhandled = await captureUnhandledRejections(async () => {
      await withBrowserCursorActivity(
        async (_targetId, activity) => {
          if (activity.waitForArrival) await cursorArrival.promise
        },
        async () => {
          const result = await runBrowserHarnessCode(makeRuntimeOptions(
            wc,
            `void cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 30, y: 30, button: 'left', clickCount: 1 }); return 'done'`,
          ))
          assert.equal(result.ok, true)
        },
      )
      // Outer cursor activity scope has already closed before cursor arrival resolves.
      cursorArrival.resolve()
      await delay(20)
    })

    assert.deepEqual(unhandled, [], `expected no unhandledRejection, got: ${unhandled.map(String).join('; ')}`)
    assert.equal(
      sentCommands.some((cmd) => cmd.method === 'Input.dispatchMouseEvent'),
      false,
      'late input must still be blocked',
    )
  } finally {
    releaseBrowserPageSession(wc)
    if (prevObserved === undefined) delete process.env.RADIUS_HARNESS_OBSERVED_FACTS
    else process.env.RADIUS_HARNESS_OBSERVED_FACTS = prevObserved
  }
})

test('timed-out cell with pending input (awaited and unawaited) does not emit unhandledRejection when cursor resolves late', async () => {
  const prevObserved = process.env.RADIUS_HARNESS_OBSERVED_FACTS
  process.env.RADIUS_HARNESS_OBSERVED_FACTS = '0'
  const { wc, sentCommands } = makeFakeWebContents()
  const cursorArrival = createDeferred<void>()

  try {
    const unhandled = await captureUnhandledRejections(async () => {
      await withBrowserCursorActivity(
        async (_targetId, activity) => {
          if (activity.waitForArrival) await cursorArrival.promise
        },
        async () => {
          const result = await runBrowserHarnessCode(makeRuntimeOptions(
            wc,
            `
              const lateClick = cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 40, y: 40, button: 'left', clickCount: 1 });
              await new Promise(() => {});
              await lateClick;
            `,
            { timeoutMs: 20 },
          ))
          assert.equal(result.ok, false)
          assert.match(String(result.error), /timed out/i)

          cursorArrival.resolve()
          await delay(20)
        },
      )
    })

    assert.deepEqual(unhandled, [], `expected no unhandledRejection, got: ${unhandled.map(String).join('; ')}`)
    assert.equal(
      sentCommands.some((cmd) => cmd.method === 'Input.dispatchMouseEvent'),
      false,
      'timed-out cell late input must still be blocked',
    )
  } finally {
    releaseBrowserPageSession(wc)
    if (prevObserved === undefined) delete process.env.RADIUS_HARNESS_OBSERVED_FACTS
    else process.env.RADIUS_HARNESS_OBSERVED_FACTS = prevObserved
  }
})

test('operationReview consumes expected cell cancellation on close while still surfacing unexpected late rejections', async () => {
  const expectedDeferred = createDeferred<void>()
  const unexpectedDeferred = createDeferred<void>()
  const lazyDeferred = createDeferred<Array<{ text: string }>>()

  const unhandled = await captureUnhandledRejections(async () => {
    const review = createOperationReview(() => 'https://example.test/')
    const api = review.wrap({
      tab: {
        click: () => expectedDeferred.promise,
        buggy: () => unexpectedDeferred.promise,
        findLinks: () => withLocatorVerbsLazy(lazyDeferred.promise),
      },
    })
    review.run(() => {
      void api.tab.click()
      void api.tab.buggy()
      void api.tab.findLinks().all()
    })
    review.close()

    expectedDeferred.reject(new Error('browser_run cell ended; pending input was canceled. Previously dispatched input may still complete; observe before retrying.'))
    lazyDeferred.reject(new Error('browser_run cell ended; pending input was canceled. Previously dispatched input may still complete; observe before retrying.'))
    unexpectedDeferred.reject(new Error('unexpected driver crash'))
  }, true)

  assert.equal(unhandled.length, 1, `expected exactly 1 unexpected rejection, got: ${unhandled.map(String).join('; ')}`)
  assert.match(String(unhandled[0]), /unexpected driver crash/)

  // Also verify callers that still hold a reference to a canceled promise observe its rejection,
  // and that onUnexpectedLateRejection receives non-cancellation errors when supplied.
  const reported: Array<{ error: unknown; method: string }> = []
  const expectedHeld = createDeferred<void>()
  const unexpectedReported = createDeferred<void>()
  const reviewWithReporter = createOperationReview(
    () => 'https://example.test/',
    undefined,
    { onUnexpectedLateRejection: (error, method) => { reported.push({ error, method }) } },
  )
  const apiWithReporter = reviewWithReporter.wrap({
    tab: {
      click: () => expectedHeld.promise,
      buggy: () => unexpectedReported.promise,
    },
  })
  const heldPromise = reviewWithReporter.run(() => {
    void apiWithReporter.tab.buggy()
    return apiWithReporter.tab.click()
  })
  reviewWithReporter.close()
  expectedHeld.reject(new Error('browser_run cell ended; pending input was canceled. Previously dispatched input may still complete; observe before retrying.'))
  unexpectedReported.reject(new Error('late transport bug'))
  await assert.rejects(heldPromise, /browser_run cell ended/)
  await delay(10)
  assert.equal(reported.length, 1)
  assert.equal(reported[0].method, 'tab.buggy')
  assert.match(String(reported[0].error), /late transport bug/)
})

test('unawaited input resolving during the timeout abort grace window does not emit unhandledRejection', async () => {
  const prevObserved = process.env.RADIUS_HARNESS_OBSERVED_FACTS
  process.env.RADIUS_HARNESS_OBSERVED_FACTS = '0'
  const { wc, sentCommands } = makeFakeWebContents()
  const cursorArrival = createDeferred<void>()

  try {
    const unhandled = await captureUnhandledRejections(async () => {
      await withBrowserCursorActivity(
        async (_targetId, activity) => {
          if (activity.waitForArrival) await cursorArrival.promise
        },
        async () => {
          // Resolve cursorArrival ~1700ms in: after cellAbort.abort() (20ms + 1500ms natural grace)
          // and BEFORE finally { operationReview.close() } (which waits 1000ms abort grace).
          const releaseTimer = setTimeout(() => cursorArrival.resolve(), 1_700)
          try {
            const result = await runBrowserHarnessCode(makeRuntimeOptions(
              wc,
              `
                void cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 60, y: 60, button: 'left', clickCount: 1 });
                await new Promise(() => {});
              `,
              { timeoutMs: 20 },
            ))
            assert.equal(result.ok, false)
            assert.match(String(result.error), /timed out/i)
          } finally {
            clearTimeout(releaseTimer)
          }
        },
      )
    })

    assert.deepEqual(unhandled, [], `expected no unhandledRejection, got: ${unhandled.map(String).join('; ')}`)
    assert.equal(
      sentCommands.some((cmd) => cmd.method === 'Input.dispatchMouseEvent'),
      false,
      'late input during abort grace window must still be blocked',
    )
  } finally {
    releaseBrowserPageSession(wc)
    if (prevObserved === undefined) delete process.env.RADIUS_HARNESS_OBSERVED_FACTS
    else process.env.RADIUS_HARNESS_OBSERVED_FACTS = prevObserved
  }
})

test('post-close zombie continuation invoking cdp input inside stale cell scope does not emit unhandledRejection', async () => {
  const prevObserved = process.env.RADIUS_HARNESS_OBSERVED_FACTS
  process.env.RADIUS_HARNESS_OBSERVED_FACTS = '0'
  const { wc, sentCommands } = makeFakeWebContents()
  const triggerLate = createDeferred<void>()

  try {
    const unhandled = await captureUnhandledRejections(async () => {
      const result = await runBrowserHarnessCode(makeRuntimeOptions(
        wc,
        `
          void helpers.waitForLate().then(() => {
            void cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 10, y: 10, button: 'left', clickCount: 1 });
          });
          return 'done';
        `,
        { helpers: { waitForLate: () => triggerLate.promise } },
      ))
      assert.equal(result.ok, true)
      triggerLate.resolve()
      await delay(20)
    })

    assert.deepEqual(unhandled, [], `expected no unhandledRejection, got: ${unhandled.map(String).join('; ')}`)
    assert.equal(
      sentCommands.some((cmd) => cmd.method === 'Input.dispatchMouseEvent'),
      false,
      'zombie continuation input must still be blocked',
    )
  } finally {
    releaseBrowserPageSession(wc)
    if (prevObserved === undefined) delete process.env.RADIUS_HARNESS_OBSERVED_FACTS
    else process.env.RADIUS_HARNESS_OBSERVED_FACTS = prevObserved
  }
})

test('saved locator called in a later cell tracks teardown against the invoking cell', async () => {
  const deferred = createDeferred<void>()
  const unhandled = await captureUnhandledRejections(async () => {
    const first = createOperationReview(() => 'https://example.test/one')
    const api = first.wrap({
      tab: {
        locator: () => ({ click: () => deferred.promise }),
      },
    })
    const button = first.run(() => api.tab.locator())
    first.close()

    const second = createOperationReview(() => 'https://example.test/two')
    second.run(() => {
      void button.click()
    })
    second.close()

    deferred.reject(new Error('browser_run cell ended; pending input was canceled. Previously dispatched input may still complete; observe before retrying.'))
  })

  assert.deepEqual(unhandled, [])
})

test('operationReview handles chained .then(), caller-caught late failures, and pre-close lazy verb failures without spurious rejections', async () => {
  const chainedCanceled = createDeferred<string>()
  const chainedUnexpected = createDeferred<string>()
  const callerCaughtLate = createDeferred<void>()
  const lazyPreCloseFail = createDeferred<Array<{ text: string }>>()

  const caughtByCaller: unknown[] = []
  const unhandled = await captureUnhandledRejections(async () => {
    const review = createOperationReview(() => 'https://example.test/')
    const api = review.wrap({
      tab: {
        clickCanceled: () => chainedCanceled.promise,
        clickUnexpected: () => chainedUnexpected.promise,
        clickCaughtLate: () => callerCaughtLate.promise,
        findLinks: () => withLocatorVerbsLazy(lazyPreCloseFail.promise),
      },
    })

    // 1. Lazy verb rejection caught BEFORE close() must not re-fire on close().
    const lazyPromise = review.run(() => api.tab.findLinks().all())
    lazyPreCloseFail.reject(new Error('bad selector before close'))
    await assert.rejects(lazyPromise, /bad selector before close/)

    // 2. Unawaited `.then()` chains and a caller-caught late promise still pending at close().
    review.run(() => {
      void api.tab.clickCanceled().then((value) => value.toUpperCase())
      void api.tab.clickUnexpected().then((value) => value.toUpperCase())
      api.tab.clickCaughtLate().catch((error: unknown) => { caughtByCaller.push(error) })
    })
    review.close()

    chainedCanceled.reject(new Error('browser_run cell ended; pending input was canceled. Previously dispatched input may still complete; observe before retrying.'))
    callerCaughtLate.reject(new Error('late error already caught by caller'))
    chainedUnexpected.reject(new Error('unexpected failure on unawaited then chain'))
  }, true)

  assert.equal(caughtByCaller.length, 1)
  assert.match(String(caughtByCaller[0]), /late error already caught by caller/)
  assert.equal(unhandled.length, 1, `expected only the unawaited unexpected rejection, got: ${unhandled.map(String).join('; ')}`)
  assert.match(String(unhandled[0]), /unexpected failure on unawaited then chain/)
})

test('a throwing then getter rejects the tracked chain without leaking a rejection', { timeout: 2000 }, async () => {
  const failure = new Error('cannot inspect then')
  const unhandled = await captureUnhandledRejections(async () => {
    const review = createOperationReview(() => 'https://example.test/')
    const api = review.wrap({ tab: { click: async () => 'ok' } })
    const chain = review.run(() => api.tab.click().then(() => ({
      get then(): never { throw failure },
    })))
    await assert.rejects(chain, (error) => error === failure)
    review.close()
  })
  assert.deepEqual(unhandled, [])
})

test('chained browser operations read a returned thenable only once', async () => {
  const review = createOperationReview(() => 'https://example.test/')
  const api = review.wrap({ tab: { click: async () => 'ok' } })
  let reads = 0
  const source = Promise.resolve('done')
  const result = await review.run(() => api.tab.click().then(() => ({
    get then() {
      reads++
      return source.then.bind(source)
    },
  })))
  assert.equal(result, 'done')
  assert.equal(reads, 1)
  review.close()
})

test('same-turn .catch() attached after microtask hops does not emit unhandledRejection after teardown', async () => {
  const deferred = createDeferred<void>()
  const caught: unknown[] = []
  const unhandled = await captureUnhandledRejections(async () => {
    const review = createOperationReview(() => 'https://example.test/')
    const api = review.wrap({ tab: { buggy: () => deferred.promise } })
    const promise = review.run(() => api.tab.buggy())
    review.close()
    deferred.reject(new Error('handled later in same turn'))
    await Promise.resolve()
    await Promise.resolve()
    promise.catch((error: unknown) => { caught.push(error) })
  }, true)
  assert.equal(caught.length, 1)
  assert.match(String(caught[0]), /handled later in same turn/)
  assert.deepEqual(unhandled, [])
})

test('unstringifiable rejection values do not leak unhandledRejection from receipt bookkeeping', async () => {
  const unstringifiable = Object.create(null) as Record<string, unknown>
  unstringifiable.detail = 'null-proto'
  const unhandled = await captureUnhandledRejections(async () => {
    const review = createOperationReview(() => 'https://example.test/')
    const api = review.wrap({
      tab: {
        fail: async () => { throw unstringifiable },
      },
    })
    await assert.rejects(
      review.run(() => api.tab.fail()),
      (error) => error === unstringifiable,
    )
    review.close()
  }, true)
  assert.deepEqual(unhandled, [])
})

test('rejected object with throwing code/message getters does not leak unhandledRejection', async () => {
  const hostileError = {
    get code(): never { throw new Error('code getter threw') },
    get message(): never { throw new Error('message getter threw') },
  }
  const deferred = createDeferred<void>()
  const caught: unknown[] = []
  const unhandled = await captureUnhandledRejections(async () => {
    const review = createOperationReview(() => 'https://example.test/')
    const api = review.wrap({ tab: { step: () => deferred.promise } })
    const chain = review.run(() => api.tab.step().then(() => { throw hostileError }))
    chain.catch((error: unknown) => { caught.push(error) })
    review.close()
    deferred.resolve()
    await delay(10)
  }, true)
  assert.equal(caught.length, 1)
  assert.equal(caught[0], hostileError)
  assert.deepEqual(unhandled, [])
})

test('.finally() cleanup chains consume expected cancellations, preserve caller-caught errors, and surface unexpected errors', async () => {
  const canceledDeferred = createDeferred<void>()
  const callerCaughtDeferred = createDeferred<void>()
  const unexpectedDeferred = createDeferred<void>()
  const cleanups: string[] = []
  const caughtByCaller: unknown[] = []

  const unhandled = await captureUnhandledRejections(async () => {
    const review = createOperationReview(() => 'https://example.test/')
    const api = review.wrap({
      tab: {
        clickCanceled: () => canceledDeferred.promise,
        clickCaught: () => callerCaughtDeferred.promise,
        clickUnexpected: () => unexpectedDeferred.promise,
      },
    })
    review.run(() => {
      void api.tab.clickCanceled().finally(() => { cleanups.push('canceled') })
      api.tab.clickCaught()
        .finally(() => { cleanups.push('caught') })
        .catch((error: unknown) => { caughtByCaller.push(error) })
      void api.tab.clickUnexpected().finally(() => { cleanups.push('unexpected') })
    })
    review.close()

    canceledDeferred.reject(new Error('browser_run cell ended; pending input was canceled. Previously dispatched input may still complete; observe before retrying.'))
    callerCaughtDeferred.reject(new Error('caller-handled failure after finally'))
    unexpectedDeferred.reject(new Error('unhandled failure after finally'))
  }, true)

  assert.deepEqual(cleanups.sort(), ['canceled', 'caught', 'unexpected'])
  assert.equal(caughtByCaller.length, 1)
  assert.match(String(caughtByCaller[0]), /caller-handled failure after finally/)
  assert.equal(unhandled.length, 1, `expected only the unhandled unexpected rejection, got: ${unhandled.map(String).join('; ')}`)
  assert.match(String(unhandled[0]), /unhandled failure after finally/)
})
