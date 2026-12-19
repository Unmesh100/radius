/**
 * `captcha.*` REPL global — Aside-parity helpers for CAPTCHA bypass that the
 * shipped `captcha-solver` skill depends on. The pointer methods return a
 * post-action observation so the model can verify the page state.
 *
 *   captcha.click(page?, bounds?)           -> Promise<observation>
 *   captcha.locate(page?)                   -> Promise<{ kind, bounds } | null>
 *   captcha.drag(page?, from, to, opts?)    -> Promise<observation>
 *   captcha.hold(page?, target, opts?)      -> Promise<{ heldMs, cleared }>
 *   captcha.readText(page?, bounds?)        -> Promise<string | null>
 *
 * The leading `page?` argument is optional: Aside passes a Playwright Page,
 * but in Radius everything operates on the current `tab` web contents, so we
 * accept and ignore it for signature parity.
 */
import type { Rectangle, WebContents } from 'electron'

import { BOT_CHALLENGE_PROBE_SOURCE, detectBotChallenge, type BotChallengeSignals } from '../../operations/bot-challenge-detection.ts'
import { withTimeout } from '../../operations/browser-harness-utils.ts'
import { getBrowserPageSession } from '../../page-session/index.ts'
import { BrowserOperationCanceledError } from '../../page-session/operation-scope.ts'
import { BROWSER_RUN_INPUT_TIMEOUT_MS } from '../constants.ts'
import {
  sendClickToWebContents,
  sendDragToWebContents,
  type BrowserRunCursorMove,
} from '../native-input.ts'
import type { BrowserRunActionTraceRecorder } from '../action-trace.ts'

import { runVisualOcr } from '../captcha-ocr.ts'
import { captchaClickPoint, locateCaptchaWidget, type CaptchaWidget } from '../captcha-locate.ts'

export type CaptchaFacadeOptions = {
  wc: WebContents
  cursor?: { move: BrowserRunCursorMove }
  getObservation: () => Promise<Record<string, unknown>>
  captureScreenshot: (input: unknown, label: string) => Promise<Record<string, unknown>>
  recordAction?: BrowserRunActionTraceRecorder
  /** The cell's cancellation signal: a hold stops as soon as its cell ends. */
  signal?: AbortSignal
  /** Test seams for `hold`; production uses the tab's page session and real timers. */
  pointer?: CaptchaHoldPointer
  challengePresent?: () => Promise<boolean>
  /** Test seam for `locate`; production reads the widget frame over the debugger protocol. */
  locateWidget?: () => Promise<CaptchaWidget | null>
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

export type CaptchaHoldPointer = {
  move: (point: { x: number; y: number }, pressed: boolean) => Promise<void>
  press: (point: { x: number; y: number }) => Promise<void>
  release: (point: { x: number; y: number }) => Promise<void>
  /** Release whatever is still held, by a path that works after the cell ended. */
  releaseHeld: () => Promise<unknown>
}

const CLICK_SETTLE_MS = 3_000
const LOCATE_TIMEOUT_MS = 4_000
const DRAG_SETTLE_MS = 2_000
const DEFAULT_DRAG_STEPS = 20
// Press-and-hold challenges (PerimeterX / HUMAN "Press & Hold") fill a bar
// over several seconds and want the button held until it completes. A hold
// that is too short fails the challenge: the 6 s hold an agent improvised on
// Target in fleet-250-1113-gpt61sol-seeded-r5 did not clear it. On
// fleet-target-1114-pr1113-r1 a 10 s hold cleared it on 2 of 5 first tries and
// a 15 s hold on 3 of 3, and the challenge only went away after the release,
// so the hold never ended early.
const DEFAULT_HOLD_MS = 15_000
const MIN_HOLD_MS = 1_000
// A browser_run cell is capped at 30 s; leave room for the approach and the
// settle so the button is always released inside the cell.
const MAX_HOLD_MS = 20_000
const HOLD_POLL_MS = 500
const HOLD_SETTLE_MS = 3_000
const HOLD_PROBE_TIMEOUT_MS = 1_500

type Point = { x: number; y: number }

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function isPointLike(value: unknown): value is Point {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return finiteNumber(v.x) !== null && finiteNumber(v.y) !== null
}

function isRectLike(value: unknown): value is Rectangle {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    finiteNumber(v.x) !== null
    && finiteNumber(v.y) !== null
    && finiteNumber(v.width) !== null
    && finiteNumber(v.height) !== null
  )
}

/**
 * Aside passes the Playwright `page` as the first arg. In Radius the active
 * tab is implicit, so we shift it off when present. Returns the remaining
 * positional arguments in order.
 */
function stripLeadingPage(args: unknown[]): unknown[] {
  if (args.length === 0) return args
  const first = args[0]
  // A bare bounds/point object is the actual first positional arg, not a page.
  if (isRectLike(first) || isPointLike(first)) return args
  // Strings/numbers can't be a page either.
  if (first === null || first === undefined) return args.slice(1)
  if (typeof first === 'object') return args.slice(1)
  return args
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Exposed for unit tests. Builds the interpolated drag path from `from` to
 * `to` over `steps` linear segments (so `steps + 1` points total, including
 * both endpoints). Matches Aside's simple linear interpolation — no
 * human-like motion, no easing.
 */
export function buildDragPath(from: Point, to: Point, steps: number): Point[] {
  const n = Math.max(1, Math.floor(steps))
  const path: Point[] = []
  for (let i = 0; i <= n; i += 1) {
    const t = i / n
    path.push({
      x: from.x + (to.x - from.x) * t,
      y: from.y + (to.y - from.y) * t,
    })
  }
  return path
}

/**
 * Computes the click target inside a CAPTCHA widget rect — left-center,
 * 15% in from the left edge. Mirrors Aside's
 * `x = bounds.x + bounds.width * 0.15; y = bounds.y + bounds.height / 2`.
 */
export function captchaClickTarget(bounds: Rectangle): Point {
  return captchaClickPoint(bounds)
}

/** Exposed for unit tests: the hold duration actually used for a requested one. */
export function captchaHoldDuration(requested: unknown): number {
  const ms = finiteNumber(requested)
  if (ms === null) return DEFAULT_HOLD_MS
  return Math.min(MAX_HOLD_MS, Math.max(MIN_HOLD_MS, Math.round(ms)))
}

/** Exposed for unit tests: bounds hold at their centre, a point holds where it is. */
export function captchaHoldTarget(target: unknown): Point | null {
  if (isRectLike(target)) return { x: target.x + target.width / 2, y: target.y + target.height / 2 }
  if (isPointLike(target)) return { x: target.x, y: target.y }
  return null
}

export function createCaptchaFacade(options: CaptchaFacadeOptions): Record<string, unknown> {
  const { wc } = options
  const pause = options.sleep ?? sleep
  const pointer: CaptchaHoldPointer = options.pointer ?? {
    move: (point, pressed) => getBrowserPageSession(wc).dispatchMouseMove(point, undefined, pressed ? 'left' : undefined),
    press: (point) => getBrowserPageSession(wc).dispatchMouseButton({ type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 }),
    release: (point) => getBrowserPageSession(wc).dispatchMouseButton({ type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 }),
    releaseHeld: () => getBrowserPageSession(wc).releaseHeldMouseButtons(),
  }
  // Whether a bot challenge is still on the page. A failed probe counts as
  // "still there": the hold then runs its full time instead of ending early.
  const challengePresent = options.challengePresent ?? (async () => {
    try {
      const probed = await withTimeout(
        Promise.resolve(getBrowserPageSession(wc).evaluatePageFunction(BOT_CHALLENGE_PROBE_SOURCE, [], { world: 'main', readonly: false })),
        HOLD_PROBE_TIMEOUT_MS,
        'captcha.hold probe',
      ) as BotChallengeSignals | null
      return detectBotChallenge({ url: wc.getURL(), title: wc.getTitle(), ...probed }) !== null
    } catch {
      return true
    }
  })

  const hold = async (...rawArgs: unknown[]) => {
    const args = stripLeadingPage(rawArgs)
    const target = captchaHoldTarget(args[0])
    if (!target) {
      throw new Error('captcha.hold expects the button as bounds = { x, y, width, height } or a point = { x, y } in viewport CSS pixels.')
    }
    const opts = args[1] && typeof args[1] === 'object' ? args[1] as Record<string, unknown> : {}
    const holdMs = captchaHoldDuration(opts.ms)
    const signal = options.signal
    const now = options.now ?? Date.now
    // A wait that ends early when the cell does, so the hold never outlives it.
    const wait = (ms: number) => signal
      ? Promise.race([pause(ms), new Promise<void>((resolve) => {
          if (signal.aborted) resolve()
          else signal.addEventListener('abort', () => resolve(), { once: true })
        })])
      : pause(ms)
    // Arrive at the button the way a pointer does: these widgets ignore a
    // press that was not preceded by movement over them.
    await options.cursor?.move({ action: 'click', x: target.x, y: target.y })
    await pointer.move({ x: target.x - 24, y: target.y - 9 }, false)
    await wait(80)
    await pointer.move({ x: target.x - 6, y: target.y - 2 }, false)
    await wait(80)
    await pointer.move(target, false)
    await wait(120)
    let cleared = false
    let interrupted: unknown
    // Wall-clock time: probes and slow dispatches count toward the hold.
    let pressedAt = now()
    try {
      // The press is inside the guarded block: if it times out here it may
      // still land afterwards, and the cleanup below must run either way.
      await withTimeout(pointer.press(target), BROWSER_RUN_INPUT_TIMEOUT_MS, 'captcha.hold')
      pressedAt = now()
      // Keep the button down until the challenge leaves the page, the time is
      // up, or the cell ends. The pointer drifts by a pixel while held, as a
      // hand does.
      let tick = 0
      while (now() - pressedAt < holdMs && !signal?.aborted) {
        await wait(Math.min(HOLD_POLL_MS, Math.max(1, holdMs - (now() - pressedAt))))
        if (signal?.aborted) break
        tick += 1
        try {
          await pointer.move({ x: target.x + (tick % 2 === 0 ? 0 : 1), y: target.y + (tick % 3 === 0 ? 1 : 0) }, true)
        } catch (error) {
          // Input was refused: the cell lost control of the page. Stop; the
          // cleanup below releases the button.
          interrupted = error
          break
        }
        if (now() - pressedAt >= MIN_HOLD_MS && tick % 2 === 0 && !(await challengePresent())) {
          cleared = true
          break
        }
      }
    } catch (error) {
      interrupted = error
    } finally {
      // Never leave the button down. The ordinary release is refused once the
      // cell has ended (the operation lease gates all input), so a refusal
      // falls through to the transport's cleanup release, which the lease
      // does not gate.
      let releasedNormally = false
      try {
        await withTimeout(pointer.release(target), BROWSER_RUN_INPUT_TIMEOUT_MS, 'captcha.hold release')
        releasedNormally = true
      } catch { /* fall through to the cleanup release */ }
      // After an interruption (a press that timed out, refused input) the
      // transport may hold a button the ordinary release did not reach, so
      // the cleanup runs then as well. It is a no-op when nothing is held.
      if (!releasedNormally || interrupted) {
        await withTimeout(Promise.resolve(pointer.releaseHeld()), BROWSER_RUN_INPUT_TIMEOUT_MS, 'captcha.hold cleanup release').catch(() => {})
      }
    }
    const heldMs = Math.max(0, Math.round(now() - pressedAt))
    if (interrupted) throw interrupted
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new BrowserOperationCanceledError('captcha.hold stopped: the browser_run cell ended.')
    await options.recordAction?.({
      action: 'HOLD',
      source: 'captcha.hold',
      ok: true,
      target: `captcha press-and-hold (${Math.round(target.x)}, ${Math.round(target.y)})`,
      x: target.x,
      y: target.y,
      button: 'left',
      durationMs: heldMs,
    })
    console.log(`Held CAPTCHA button for ${heldMs} ms.`)
    await wait(HOLD_SETTLE_MS)
    if (!cleared) cleared = !(await challengePresent())
    // No observation here: reading the tree would move the diff baseline past
    // a page the model has not seen. The cell's own "Page after this cell"
    // view shows what the hold left behind.
    return { heldMs, cleared }
  }

  const locateWidget = options.locateWidget ?? (() => withTimeout(
    locateCaptchaWidget((method, params) => getBrowserPageSession(wc).sendJson(method, params)),
    LOCATE_TIMEOUT_MS,
    'captcha.locate',
  ))
  // Finds the checkbox widget frame (Turnstile, reCAPTCHA, hCaptcha), also when
  // it sits in a closed shadow root that page script cannot see.
  const locate = async () => {
    const widget = await locateWidget().catch(() => null)
    return widget ? { kind: widget.kind, bounds: widget.bounds } : null
  }
  const SCREENSHOT_FALLBACK = 'If a challenge is visible, take a screenshot (return await tab.screenshot()) and pass its bounds = { x, y, width, height } in viewport CSS pixels.'

  const click = async (...rawArgs: unknown[]) => {
    const args = stripLeadingPage(rawArgs)
    let bounds = args[0]
    let located: CaptchaWidget | null = null
    if (bounds === undefined || bounds === null) {
      // A lookup that failed is not the same as a page without a widget: say which.
      located = await locateWidget().catch((error) => {
        throw new Error(`captcha.click could not look for the checkbox widget (${error instanceof Error ? error.message : String(error)}). ${SCREENSHOT_FALLBACK}`)
      })
      if (!located) {
        throw new Error(`captcha.click found no Turnstile, reCAPTCHA or hCaptcha checkbox frame on screen on this page. ${SCREENSHOT_FALLBACK}`)
      }
      bounds = located.bounds
    }
    if (!isRectLike(bounds)) {
      throw new Error('captcha.click expects bounds = { x, y, width, height } in viewport CSS pixels, or no bounds to locate the checkbox widget itself.')
    }
    const target = captchaClickTarget(bounds)
    await withTimeout(
      sendClickToWebContents(
        wc,
        { x: target.x, y: target.y, button: 'left', clickCount: 1 },
        options.cursor?.move,
      ),
      BROWSER_RUN_INPUT_TIMEOUT_MS,
      'captcha.click',
    )
    await options.recordAction?.({
      action: 'CLICK',
      source: 'captcha.click',
      ok: true,
      target: `captcha ${located ? `${located.kind} ` : ''}widget (${Math.round(target.x)}, ${Math.round(target.y)})`,
      x: target.x,
      y: target.y,
      button: 'left',
      clickCount: 1,
    })
    console.log('Clicked CAPTCHA widget.')
    await sleep(CLICK_SETTLE_MS)
    return options.getObservation()
  }

  const drag = async (...rawArgs: unknown[]) => {
    const args = stripLeadingPage(rawArgs)
    const from = args[0]
    const to = args[1]
    if (!isPointLike(from) || !isPointLike(to)) {
      throw new Error('captcha.drag expects from = {x,y} and to = {x,y} in viewport CSS pixels.')
    }
    const opts = args[2] && typeof args[2] === 'object' ? args[2] as Record<string, unknown> : {}
    const steps = finiteNumber(opts.steps) ?? DEFAULT_DRAG_STEPS
    const path = buildDragPath(from, to, steps)
    await withTimeout(
      sendDragToWebContents(wc, { path, button: 'left', modifiers: [] }, options.cursor?.move),
      BROWSER_RUN_INPUT_TIMEOUT_MS,
      'captcha.drag',
    )
    await options.recordAction?.({
      action: 'DRAG',
      source: 'captcha.drag',
      ok: true,
      target: `captcha drag (${Math.round(from.x)}, ${Math.round(from.y)}) -> (${Math.round(to.x)}, ${Math.round(to.y)})`,
      pointCount: path.length,
      button: 'left',
      modifiers: [],
    })
    await sleep(DRAG_SETTLE_MS)
    return options.getObservation()
  }

  const readText = async (...rawArgs: unknown[]) => {
    const args = stripLeadingPage(rawArgs)
    const boundsArg = args[0]
    const bounds = isRectLike(boundsArg) ? boundsArg : undefined
    // Raw screenshot (NOT annotated) — annotations would contaminate OCR.
    // Use PNG with crop when bounds provided; JPEG full-page otherwise.
    const screenshotInput = bounds
      ? { format: 'png' as const, crop: bounds }
      : { format: 'jpeg' as const, quality: 90 }
    const shot = await options.captureScreenshot(screenshotInput, 'captcha.readText')
    const image = shot && typeof shot === 'object' ? (shot as Record<string, unknown>).image : null
    if (!image || typeof image !== 'object') return null
    const { data, mimeType } = image as { data?: unknown; mimeType?: unknown }
    if (typeof data !== 'string' || typeof mimeType !== 'string' || data.length === 0) return null
    const text = await runVisualOcr({ mimeType, base64: data })
    await options.recordAction?.({
      action: 'TYPE',
      source: 'captcha.readText',
      ok: text !== null,
      target: bounds
        ? `captcha crop (${Math.round(bounds.x)}, ${Math.round(bounds.y)}, ${Math.round(bounds.width)}x${Math.round(bounds.height)})`
        : 'captcha full page',
      charCount: text ? text.length : 0,
    })
    return text
  }

  return { click, drag, hold, locate: async (..._rawArgs: unknown[]) => locate(), readText }
}
