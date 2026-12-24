import type { WebContents } from 'electron'
import { BrowserOperationCanceledError } from '../../page-session/operation-scope.ts'

import { isRegExpLike } from '../locators/descriptors.ts'
import { descriptorTargetSummary } from '../action-trace.ts'
import type { ScreenshotEvidence } from '../../operations/screenshot-evidence.ts'
import { LOCATOR_SOURCE_SCRIPT, encodeLocatorSource, resolveTableCell, type LocatorSource } from './locator-source.ts'
import type { LocatorTextCapture } from '../../page-session/text-capture.ts'
import { compareText, validateTextAssertion, type TextAssertionOptions, type TextComparison } from '../../text-comparison.ts'

/**
 * Result of a single runtime-evaluated assertion. `actual` is read from the
 * live page at assertion time — never supplied by user code — so the record is
 * falsifiable in the same spirit as WebJudge stripping the agent's narration.
 */
export type BrowserRunAssertionResult = {
  ok: boolean
  matcher: string
  target: string
  expected?: unknown
  actual?: unknown
  message?: string
  evidence?: LocatorSource
  evidenceJson?: string
  textComparison?: TextComparison
  cell?: { row: string; column: string; table?: number; rowIndex?: number; columnIndex?: number; placement?: LocatorSource['placement'] }
}

/**
 * One verification checkpoint: a declared `claim`, the assertions evaluated for
 * it, and an independent fresh observation of page state. `screenshot`/`image`
 * are only attached for decisive checkpoints and are stripped from the
 * model-visible rendering by the redaction layer (kept in the artifact log).
 */
export type BrowserRunVerificationEntry = {
  claim: string
  ok: boolean
  decisive?: boolean
  url?: string
  title?: string
  note?: string
  assertions: BrowserRunAssertionResult[]
  observed?: Record<string, unknown>
  screenshot?: Record<string, unknown>
  image?: Record<string, unknown>
  visualEvidence?: ScreenshotEvidence
}

export type BrowserRunVerificationRecorder = (entry: BrowserRunVerificationEntry) => void

export type VerifyFacadeOptions = {
  wc: WebContents
  captureScreenshot: (input: unknown, label: string) => Promise<Record<string, unknown>>
  /** Independent fresh observation of page state, evaluated at checkpoint time. */
  compactObserve: () => Promise<Record<string, unknown>>
  recordCheckpoint: BrowserRunVerificationRecorder
  /** Turn-scoped task-constraint checklist (see {@link ConstraintStore}). */
  constraintStore?: ConstraintStore
  /**
   * Aborted when the owning browser_run cell times out or errors. Assertion
   * polling checks it between evaluations so a zombie continuation stops
   * hammering the renderer instead of retrying until its own deadline.
   */
  signal?: AbortSignal
  /**
   * Requests extra cell-deadline runway (hard-capped by the runtime). Called at
   * checkpoint start so a decisive verification is never killed mid-evaluation
   * by a tight cell timeoutMs the model chose for its interaction steps.
   */
  extendDeadline?: (ms: number) => void
}

type RegexLike = { test: (value: string) => boolean; source: string }

// User code runs in a separate vm context, so its RegExp is a different
// constructor than the host's — `instanceof RegExp` is unreliable across the
// boundary. Duck-type instead.
function asRegexLike(value: unknown): RegexLike | null {
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (typeof record.test === 'function' && typeof record.source === 'string') {
      return value as RegexLike
    }
  }
  return null
}

function valueMatches(actual: unknown, expected: unknown): boolean {
  const regex = asRegexLike(expected)
  if (regex) return regex.test(String(actual ?? ''))
  return String(actual ?? '').trim() === String(expected ?? '').trim()
}

function valueContains(actual: unknown, expected: unknown): boolean {
  const regex = asRegexLike(expected)
  if (regex) return regex.test(String(actual ?? ''))
  return String(actual ?? '').includes(String(expected ?? ''))
}

function describeExpected(expected: unknown): unknown {
  const regex = asRegexLike(expected)
  if (regex) return `/${regex.source}/`
  return expected
}

type LocatorLike = {
  count?: () => Promise<unknown>
  textContent?: () => Promise<unknown>
  innerText?: () => Promise<unknown>
  textSnapshot?: () => Promise<LocatorTextCapture>
  isVisible?: () => Promise<unknown>
  isEnabled?: () => Promise<unknown>
  isEditable?: () => Promise<unknown>
  isChecked?: () => Promise<unknown>
  isFocused?: () => Promise<unknown>
  isInViewport?: (options?: { ratio?: number }) => Promise<unknown>
  occlusion?: () => Promise<unknown>
  inputValue?: () => Promise<unknown>
  selectedValues?: () => Promise<unknown>
  innerHTML?: () => Promise<unknown>
  computedStyle?: (name: string) => Promise<unknown>
  ariaRole?: () => Promise<unknown>
  getAttribute?: (name: string) => Promise<unknown>
  evaluate?: (source: string) => Promise<unknown>
}

function looksLikeLocator(target: unknown): target is LocatorLike {
  if (!target || typeof target !== 'object') return false
  const record = target as Record<string, unknown>
  return (
    typeof record.count === 'function' ||
    typeof record.textContent === 'function' ||
    typeof record.isVisible === 'function'
  )
}

async function readNumber(read: (() => Promise<unknown>) | undefined): Promise<number> {
  if (typeof read !== 'function') return NaN
  return Number(await read()) || 0
}

async function readText(locator: LocatorLike): Promise<string> {
  const read = locator.textContent ?? locator.innerText
  if (typeof read !== 'function') return ''
  return String((await read()) ?? '')
}

async function readSource(locator: LocatorLike, useInnerText = false): Promise<LocatorTextCapture> {
  if (typeof locator.textSnapshot === 'function') return await locator.textSnapshot()
  if (typeof locator.evaluate === 'function') return await locator.evaluate(LOCATOR_SOURCE_SCRIPT) as LocatorTextCapture
  const source = useInnerText ? 'innerText' : 'textContent'
  const read = locator[source]
  if (typeof read !== 'function') throw new Error(`${source} is unavailable on this locator; text representations cannot be substituted.`)
  const value = await read()
  return { innerText: null, textContent: null, [source]: typeof value === 'string' ? value : null }
}

// An assertion against a page-wide locator (e.g. toContainText on body) can
// read hundreds of KB of page text; recording it verbatim bloats the ledger,
// the model-visible result, and downstream judges. Keep enough to be
// falsifiable, clip the rest.
const ASSERTION_VALUE_MAX_CHARS = 2_000

function clipAssertionValue(value: unknown): unknown {
  if (typeof value !== 'string' || value.length <= ASSERTION_VALUE_MAX_CHARS) return value
  return `${value.slice(0, ASSERTION_VALUE_MAX_CHARS)}…[+${value.length - ASSERTION_VALUE_MAX_CHARS} chars clipped]`
}

function ok(matcher: string, target: string, actual: unknown, expected?: unknown): BrowserRunAssertionResult {
  return {
    ok: true,
    matcher,
    target,
    ...(expected !== undefined ? { expected: clipAssertionValue(describeExpected(expected)) } : {}),
    actual: clipAssertionValue(actual),
  }
}

function fail(
  matcher: string,
  target: string,
  actual: unknown,
  expected?: unknown,
  message?: string,
): BrowserRunAssertionResult {
  return {
    ok: false,
    matcher,
    target,
    ...(expected !== undefined ? { expected: clipAssertionValue(describeExpected(expected)) } : {}),
    actual: clipAssertionValue(actual),
    ...(message ? { message: String(clipAssertionValue(message)) } : {}),
  }
}

// Web-first assertion semantics. Each matcher catches its own read errors AND
// re-evaluates until it passes or the timeout elapses, mirroring Playwright's
// auto-retrying `expect`. This prevents a transient mid-render state (an element
// not yet painted, a count still settling, a page still navigating) from
// recording a false red — the failure mode that let decisive checkpoints fire
// against still-loading or torn-down pages. A genuinely-false assertion still
// resolves red, just after polling for `timeoutMs`.
const DEFAULT_EXPECT_TIMEOUT_MS = 4_000
const EXPECT_POLL_INTERVAL_MS = 250

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// `not.<matcher>` flips the verdict of the positive matcher on every poll, so
// the negated form also auto-retries until it passes (Playwright semantics)
// instead of waiting out the positive matcher's whole timeout.
function negated(result: BrowserRunAssertionResult): BrowserRunAssertionResult {
  return { ...result, ok: !result.ok, matcher: `not.${result.matcher}` }
}

async function polled(
  matcher: string,
  target: string,
  evaluate: () => Promise<BrowserRunAssertionResult>,
  timeoutMs: number,
  signal?: AbortSignal,
  negate = false,
): Promise<BrowserRunAssertionResult> {
  const deadline = Date.now() + Math.max(0, timeoutMs)
  let last: BrowserRunAssertionResult
  for (;;) {
    if (signal?.aborted) {
      return fail(negate ? `not.${matcher}` : matcher, target, undefined, undefined, 'browser_run cell ended before this assertion settled; polling aborted.')
    }
    let readFailed = false
    try {
      last = await evaluate()
    } catch (error) {
      readFailed = true
      last = fail(
        negate ? `not.${matcher}` : matcher,
        target,
        undefined,
        undefined,
        error instanceof Error ? error.message : String(error),
      )
    }
    // A missing source, ambiguous table, or thrown read error is not evidence
    // for a negative claim: do not invert a failure into a pass.
    if (negate && !readFailed && !(['toHaveTableCell', 'toHaveText', 'toContainText'].includes(matcher) && last.message)) {
      last = negated(last)
    }
    if (last.ok || Date.now() >= deadline || signal?.aborted) return last
    await sleep(EXPECT_POLL_INTERVAL_MS)
  }
}

// A visible, on-screen element can still sit under an interstitial or modal.
// "Visible" and "in viewport" are claims about what a person sees, so both
// fail while something is painted over the target. The probe is best-effort:
// if it cannot run, the assertion keeps its style-and-geometry verdict.
async function coverMessage(locator: LocatorLike): Promise<string | null> {
  try {
    const result = await locator.occlusion?.()
    if (result && typeof result === 'object' && (result as { covered?: unknown }).covered === true) {
      const by = String((result as { by?: unknown }).by || 'another element')
      return `The element is on screen but covered by ${by}. Dismiss or close that overlay, then assert again.`
    }
  } catch { /* keep the uncovered verdict */ }
  return null
}

function createLocatorMatchers(locator: LocatorLike, target: string, timeoutMs: number, signal?: AbortSignal, negate = false) {
  const textMatcher = (matcher: 'toHaveText' | 'toContainText', expected: unknown, options: TextAssertionOptions = {}) => {
    // Validate before polling: typos and unsupported options are programming
    // errors, not page-state failures that a retry or .not can turn into success.
    validateTextAssertion(expected, options)
    return polled(matcher, target, async () => {
      const capture = await readSource(locator, options.useInnerText)
      const source = options.useInnerText ? 'innerText' : 'textContent'
      const raw = capture[source]
      if (typeof raw !== 'string') throw new Error(`${source} is unavailable on this element; text representations cannot be substituted.`)
      const { matched, comparison } = compareText(raw, expected, matcher === 'toContainText', options)
      const result = matched ? ok(matcher, target, comparison.actual.value, expected) : fail(matcher, target, comparison.actual.value, expected)
      return {
        ...result,
        textComparison: comparison,
        ...(capture.evidence ? { evidence: { ...capture.evidence, text: comparison.actual.value, comparison } } : {}),
      }
    }, timeoutMs, signal, negate)
  }
  return {
    toBeVisible: () => polled('toBeVisible', target, async () => {
      const visible = Boolean(await locator.isVisible?.())
      if (!visible) return fail('toBeVisible', target, false)
      const covered = await coverMessage(locator)
      return covered ? fail('toBeVisible', target, false, undefined, covered) : ok('toBeVisible', target, true)
    }, timeoutMs, signal, negate),
    toBeHidden: () => polled('toBeHidden', target, async () => {
      const visible = Boolean(await locator.isVisible?.())
      return !visible ? ok('toBeHidden', target, false) : fail('toBeHidden', target, true)
    }, timeoutMs, signal, negate),
    toBeEnabled: () => polled('toBeEnabled', target, async () => {
      const enabled = Boolean(await locator.isEnabled?.())
      return enabled ? ok('toBeEnabled', target, true) : fail('toBeEnabled', target, false)
    }, timeoutMs, signal, negate),
    toBeDisabled: () => polled('toBeDisabled', target, async () => {
      const enabled = Boolean(await locator.isEnabled?.())
      return !enabled ? ok('toBeDisabled', target, true) : fail('toBeDisabled', target, false)
    }, timeoutMs, signal, negate),
    toBeEditable: () => polled('toBeEditable', target, async () => {
      const editable = Boolean(await locator.isEditable?.())
      return editable ? ok('toBeEditable', target, true) : fail('toBeEditable', target, false)
    }, timeoutMs, signal, negate),
    toHaveValue: (expected: unknown) => polled('toHaveValue', target, async () => {
      const value = await locator.inputValue?.()
      const text = value == null ? '' : String(value)
      return valueMatches(text, expected) ? ok('toHaveValue', target, text, expected) : fail('toHaveValue', target, text, expected)
    }, timeoutMs, signal, negate),
    toBeAttached: () => polled('toBeAttached', target, async () => {
      const count = await readNumber(locator.count)
      return count > 0 ? ok('toBeAttached', target, count) : fail('toBeAttached', target, count)
    }, timeoutMs, signal, negate),
    toBeEmpty: () => polled('toBeEmpty', target, async () => {
      const text = (await readText(locator)).trim()
      const value = await locator.inputValue?.()
      const empty = text.length === 0 && (value == null || String(value).length === 0)
      return empty ? ok('toBeEmpty', target, '') : fail('toBeEmpty', target, text || value)
    }, timeoutMs, signal, negate),
    toBeFocused: () => polled('toBeFocused', target, async () => {
      const focused = Boolean(await locator.isFocused?.())
      return focused ? ok('toBeFocused', target, true) : fail('toBeFocused', target, false)
    }, timeoutMs, signal, negate),
    toBeInViewport: (options: { ratio?: number } = {}) => polled('toBeInViewport', target, async () => {
      const inView = Boolean(await locator.isInViewport?.(options))
      if (!inView) return fail('toBeInViewport', target, false)
      const covered = await coverMessage(locator)
      return covered ? fail('toBeInViewport', target, false, undefined, covered) : ok('toBeInViewport', target, true)
    }, timeoutMs, signal, negate),
    toContainClass: (expected: unknown) => polled('toContainClass', target, async () => {
      const classes = String((await locator.getAttribute?.('class')) ?? '').split(/\s+/).filter(Boolean)
      const wanted = String(expected).split(/\s+/).filter(Boolean)
      const matched = wanted.every((token) => classes.includes(token))
      return matched ? ok('toContainClass', target, classes.join(' '), expected) : fail('toContainClass', target, classes.join(' '), expected)
    }, timeoutMs, signal, negate),
    toHaveId: (expected: unknown) => polled('toHaveId', target, async () => {
      const id = String((await locator.getAttribute?.('id')) ?? '')
      return valueMatches(id, expected) ? ok('toHaveId', target, id, expected) : fail('toHaveId', target, id, expected)
    }, timeoutMs, signal, negate),
    toHaveCSS: (name: string, expected: unknown) => polled('toHaveCSS', `${target} css:${name}`, async () => {
      const actual = String((await locator.computedStyle?.(String(name))) ?? '')
      return valueMatches(actual, expected) ? ok('toHaveCSS', `${target} css:${name}`, actual, expected) : fail('toHaveCSS', `${target} css:${name}`, actual, expected)
    }, timeoutMs, signal, negate),
    toHaveRole: (expected: unknown) => polled('toHaveRole', target, async () => {
      const role = String((await locator.ariaRole?.()) ?? '')
      return valueMatches(role, expected) ? ok('toHaveRole', target, role, expected) : fail('toHaveRole', target, role, expected)
    }, timeoutMs, signal, negate),
    toHaveValues: (expected: unknown) => polled('toHaveValues', target, async () => {
      const values = await locator.selectedValues?.()
      const actual = Array.isArray(values) ? values.map(String) : []
      const wanted = Array.isArray(expected) ? expected : [expected]
      const matched = actual.length === wanted.length && wanted.every((item, index) => valueMatches(actual[index], item))
      return matched ? ok('toHaveValues', target, actual, expected) : fail('toHaveValues', target, actual, expected)
    }, timeoutMs, signal, negate),
    toHaveClass: (expected: unknown) => polled('toHaveClass', target, async () => {
      const className = String((await locator.getAttribute?.('class')) ?? '')
      const matched = isRegExpLike(expected)
        ? expected.test(className)
        : className.split(/\s+/).includes(String(expected))
      return matched ? ok('toHaveClass', target, className, expected) : fail('toHaveClass', target, className, expected)
    }, timeoutMs, signal, negate),
    toBeChecked: () => polled('toBeChecked', target, async () => {
      const checked = Boolean(await locator.isChecked?.())
      return checked ? ok('toBeChecked', target, true) : fail('toBeChecked', target, false)
    }, timeoutMs, signal, negate),
    toHaveCount: (expected: number) => polled('toHaveCount', target, async () => {
      const count = await readNumber(locator.count)
      return count === Number(expected) ? ok('toHaveCount', target, count, expected) : fail('toHaveCount', target, count, expected)
    }, timeoutMs, signal, negate),
    toHaveCountGreaterThan: (expected: number) => polled('toHaveCountGreaterThan', target, async () => {
      const count = await readNumber(locator.count)
      return count > Number(expected) ? ok('toHaveCountGreaterThan', target, count, expected) : fail('toHaveCountGreaterThan', target, count, expected)
    }, timeoutMs, signal, negate),
    toHaveCountAtLeast: (expected: number) => polled('toHaveCountAtLeast', target, async () => {
      const count = await readNumber(locator.count)
      return count >= Number(expected) ? ok('toHaveCountAtLeast', target, count, expected) : fail('toHaveCountAtLeast', target, count, expected)
    }, timeoutMs, signal, negate),
    toHaveText: (expected: unknown, options?: TextAssertionOptions) => textMatcher('toHaveText', expected, options),
    toContainText: (expected: unknown, options?: TextAssertionOptions) => textMatcher('toContainText', expected, options),
    toHaveTableCell: (cell: { row: string; column: string }, expected: unknown) => polled('toHaveTableCell', target, async () => {
      if (!cell || typeof cell.row !== 'string' || typeof cell.column !== 'string' || !cell.row.trim() || !cell.column.trim()) {
        return fail('toHaveTableCell', target, undefined, expected, 'Provide nonempty row and column header text.')
      }
      const { evidence } = await readSource(locator)
      if (!evidence) return fail('toHaveTableCell', target, undefined, expected, 'This locator cannot capture table structure.')
      const resolved = resolveTableCell(evidence, cell.row, cell.column)
      const match = resolved.matches.length === 1 ? resolved.matches[0] : undefined
      const matched = match && valueMatches(match.text, typeof expected === 'string' ? expected.replace(/\s+/g, ' ').trim() : expected)
      return { ...(matched ? ok('toHaveTableCell', target, match.text, expected) : fail('toHaveTableCell', target, match?.text, expected, resolved.reason)), evidence,
        cell: { row: cell.row, column: cell.column, ...(match ? { table: match.table, rowIndex: match.row, columnIndex: match.column, placement: match.placement } : {}) } }
    }, timeoutMs, signal, negate),
    toHaveAttribute: (name: string, expected: unknown) => polled('toHaveAttribute', `${target}[${name}]`, async () => {
      const actual = await locator.getAttribute?.(String(name))
      const matched = expected === undefined ? actual != null : valueMatches(actual, expected)
      return matched ? ok('toHaveAttribute', `${target}[${name}]`, actual, expected) : fail('toHaveAttribute', `${target}[${name}]`, actual, expected)
    }, timeoutMs, signal, negate),
  }
}

function createPageMatchers(wc: WebContents, target: string, timeoutMs: number, signal?: AbortSignal, negate = false) {
  return {
    toHaveURL: (expected: unknown) => polled('toHaveURL', target, async () => {
      const url = wc.getURL()
      return valueContains(url, expected) ? ok('toHaveURL', target, url, expected) : fail('toHaveURL', target, url, expected)
    }, timeoutMs, signal, negate),
    toHaveTitle: (expected: unknown) => polled('toHaveTitle', target, async () => {
      const title = wc.getTitle()
      return valueContains(title, expected) ? ok('toHaveTitle', target, title, expected) : fail('toHaveTitle', target, title, expected)
    }, timeoutMs, signal, negate),
  }
}

type CheckpointInput = {
  claim?: unknown
  assert?: unknown
  decisive?: unknown
  note?: unknown
  /** Constraint-checklist entries this checkpoint covers (marked met only if the checkpoint passes). */
  covers?: unknown
}

/**
 * Task-constraint checklist shared across the cells of one turn. The agent
 * declares the task's constraints once; passing checkpoints mark entries met
 * via `covers`; the runtime echoes the unmet remainder in every browser_run
 * result so the checklist lives in context rather than in the model's working
 * memory (which demonstrably drops one constraint under load).
 */
export type ConstraintPageEvidence = {
  filter: string[]
  /** Prior filter proof carried through a detail/cart page, not a currently visible filter. */
  historicalFilter?: Array<{ constraint: string; via?: string; scope?: string }>
  searchOnly: string[]
  filterAvailable: string[]
  /** A filter in the right dimension is applied but its numbers differ from the requested range (preset bucket). */
  approximate: string[]
  unobserved: string[]
  /** Constraints whose page evidence contradicts coverage: search-only or an unapplied matching facet. */
  weak: Array<{ constraint: string; evidence: string }>
}
export type ConstraintSnapshot = { total: number; met: number; unmet: string[]; pageEvidence?: ConstraintPageEvidence }
export type ConstraintStore = {
  declare: (items: string[]) => { total: number; unmet: string[] }
  cover: (items: string[]) => void
  /** Fold a `pageFacts` observation in: classifies every constraint against page state (see constraint-evidence.ts). */
  observe: (facts: Record<string, unknown> | null | undefined) => void
  snapshot: () => ConstraintSnapshot | null
}

function normalizeAssertList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (value === undefined || value === null) return []
  return [value]
}

/**
 * `tab.expect(...)` / `tab.checkpoint(...)` — the verifiability primitives.
 *
 * `expect` returns matchers that re-read live page state and resolve to a
 * non-throwing {@link BrowserRunAssertionResult} (so a checkpoint can aggregate
 * many without one failure short-circuiting the rest). `checkpoint` evaluates a
 * batch of assertions, takes an independent fresh `compactObserve`, and records
 * a {@link BrowserRunVerificationEntry} into the run's verification ledger.
 * Decisive checkpoints additionally capture a screenshot of the agent's working
 * page — which is inherently the result tab, so no harness-side tab resolution
 * is needed.
 */
// Runway granted per checkpoint: covers parallel assertion polling (4s default
// each), the fresh observation, and the decisive proof screenshot on slow pages.
const CHECKPOINT_DEADLINE_BUDGET_MS = 15_000

export function createVerifyFacade(options: VerifyFacadeOptions) {
  const { wc, captureScreenshot, compactObserve, recordCheckpoint, signal, extendDeadline } = options

  const expect = (target: unknown, expectOptions: { name?: string; timeout?: number } = {}) => {
    if (!expectOptions || typeof expectOptions !== 'object' || Array.isArray(expectOptions)) throw new Error('tab.expect options must be an object. Supported options: name, timeout.')
    for (const key of Reflect.ownKeys(expectOptions)) {
      if (key !== 'name' && key !== 'timeout') throw new Error(`Unsupported tab.expect option "${String(key)}". Supported options: name, timeout. Pass useInnerText/normalizeWhitespace to the text matcher.`)
      if (key === 'name' && typeof expectOptions.name !== 'string') throw new Error('tab.expect name must be a string.')
      if (key === 'timeout' && (typeof expectOptions.timeout !== 'number' || !Number.isFinite(expectOptions.timeout) || expectOptions.timeout < 0)) throw new Error('tab.expect timeout must be a finite nonnegative number.')
    }
    const label = typeof expectOptions.name === 'string' && expectOptions.name ? expectOptions.name : undefined
    const timeoutMs = typeof expectOptions.timeout === 'number' && expectOptions.timeout >= 0
      ? expectOptions.timeout
      : DEFAULT_EXPECT_TIMEOUT_MS
    if (looksLikeLocator(target)) {
      // Describe the locator in the ledger (`role "textbox" name="Email"`), not
      // just "locator" — the judge scores against these records and cannot weigh
      // an assertion it cannot read.
      const described = descriptorTargetSummary((target as Record<string, unknown>).__descriptor)
      const locatorTarget = label ?? described ?? 'locator'
      return {
        ...createLocatorMatchers(target, locatorTarget, timeoutMs, signal),
        not: createLocatorMatchers(target, locatorTarget, timeoutMs, signal, true),
      }
    }
    return {
      ...createPageMatchers(wc, label ?? 'page', timeoutMs, signal),
      not: createPageMatchers(wc, label ?? 'page', timeoutMs, signal, true),
    }
  }

  const checkpoint = async (input: CheckpointInput = {}) => {
    if (signal?.aborted) {
      throw new BrowserOperationCanceledError('browser_run cell ended before this checkpoint ran; it was not recorded.')
    }
    extendDeadline?.(CHECKPOINT_DEADLINE_BUDGET_MS)
    const claim = typeof input.claim === 'string' && input.claim.trim() ? input.claim.trim() : 'checkpoint'
    const decisive = Boolean(input.decisive)
    const note = typeof input.note === 'string' && input.note ? input.note : undefined

    const pending = normalizeAssertList(input.assert)
    const assertions: BrowserRunAssertionResult[] = await Promise.all(
      pending.map(async (item) => {
        const resolved = typeof item === 'function' ? (item as () => unknown)() : item
        const value = await Promise.resolve(resolved)
        if (value && typeof value === 'object' && typeof (value as Record<string, unknown>).ok === 'boolean') {
          return value as BrowserRunAssertionResult
        }
        // A truthy non-result (e.g. user returned a boolean) is coerced so the
        // ledger still records something falsifiable rather than dropping it.
        return { ok: Boolean(value), matcher: 'custom', target: claim, actual: value }
      }),
    )

    if (signal?.aborted) {
      throw new BrowserOperationCanceledError('browser_run cell ended while this checkpoint was evaluating; it was not recorded. Re-run the checkpoint if it is still needed.')
    }

    const observed = await compactObserve().catch(() => undefined)

    const allOk = assertions.length === 0 ? true : assertions.every((result) => result.ok)
    const entry: BrowserRunVerificationEntry = {
      claim,
      ok: allOk,
      ...(decisive ? { decisive: true } : {}),
      url: wc.getURL(),
      title: wc.getTitle(),
      ...(note ? { note } : {}),
      assertions: assertions.map(({ evidence, ...assertion }) => ({ ...assertion, ...(evidence ? { evidenceJson: encodeLocatorSource(evidence) } : {}) })),
      ...(observed ? { observed } : {}),
    }

    if (decisive) {
      try {
        const shot = await captureScreenshot({}, `checkpoint ${claim}`)
        if (shot.screenshot && typeof shot.screenshot === 'object') {
          entry.screenshot = shot.screenshot as Record<string, unknown>
        }
        if (shot.image && typeof shot.image === 'object') {
          entry.image = shot.image as Record<string, unknown>
        }
        entry.visualEvidence = entry.screenshot?.evidence as ScreenshotEvidence | undefined
          ?? (entry.image ? { status: 'available' } : { status: 'missing', reason: 'empty-image' })
      } catch {
        // A failed decisive screenshot must not fail the checkpoint; the
        // assertions remain the authoritative signal.
        entry.visualEvidence = { status: 'missing', reason: 'capture-failed' }
      }
    }

    recordCheckpoint(entry)

    // A PASSING checkpoint marks its covered constraint-checklist entries met.
    const covers = Array.isArray(input.covers)
      ? input.covers.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : []
    if (allOk && covers.length > 0) {
      options.constraintStore?.cover(covers)
    }
    const constraints = options.constraintStore?.snapshot() ?? undefined

    // Return a lightweight view to user code: assertions are the actionable
    // signal for retry; the heavy observation/screenshot live only in the ledger.
    return {
      claim,
      ok: allOk,
      ...(decisive ? { decisive: true } : {}),
      url: entry.url,
      assertions: assertions.map(({ evidence: _evidence, ...assertion }) => assertion),
      ...(entry.visualEvidence ? { visualEvidence: entry.visualEvidence } : {}),
      ...(constraints ? { constraints } : {}),
    }
  }

  const constraints = (items: unknown) => {
    const list = Array.isArray(items)
      ? items.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim())
      : []
    if (!options.constraintStore || list.length === 0) {
      return { ok: false, error: 'tab.constraints expects a non-empty array of constraint strings.' }
    }
    const declared = options.constraintStore.declare(list)
    return { ok: true, ...declared }
  }

  return { expect, checkpoint, constraints }
}
