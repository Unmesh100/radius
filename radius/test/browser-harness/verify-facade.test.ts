import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createVerifyFacade,
  type BrowserRunVerificationEntry,
} from '../../src/main/features/browser-harness/user-runtime/facades/verify.ts'

// Minimal WebContents stand-in: the facade only reads getURL/getTitle.
function fakeWc(url: string, title = 'Title') {
  return { getURL: () => url, getTitle: () => title } as never
}

// Locator stand-in exposing just the read methods the matchers use.
function fakeLocator(values: {
  count?: number
  text?: string
  visible?: boolean
  checked?: boolean
  attributes?: Record<string, string>
}) {
  return {
    count: async () => values.count ?? 0,
    textContent: async () => values.text ?? '',
    isVisible: async () => values.visible ?? false,
    isChecked: async () => values.checked ?? false,
    getAttribute: async (name: string) => values.attributes?.[name] ?? null,
  }
}

function makeFacade(
  wcUrl = 'https://shop.example/search?price_max=50',
  capture: () => Promise<Record<string, unknown>> = async () => ({}),
) {
  const ledger: BrowserRunVerificationEntry[] = []
  const facade = createVerifyFacade({
    wc: fakeWc(wcUrl),
    captureScreenshot: () => capture(),
    compactObserve: async () => ({ url: wcUrl, summary: 'compact observation' }),
    recordCheckpoint: (entry) => ledger.push(entry),
  })
  return { facade, ledger }
}

test('locator matchers re-read live state and resolve to falsifiable results', async () => {
  const { facade } = makeFacade()
  const visible = await facade.expect(fakeLocator({ visible: true })).toBeVisible()
  assert.equal(visible.ok, true)
  assert.equal(visible.actual, true)

  const count = await facade.expect(fakeLocator({ count: 3 })).toHaveCountGreaterThan(0)
  assert.equal(count.ok, true)
  assert.equal(count.actual, 3)

  const missing = await facade.expect(fakeLocator({ count: 0 }), { timeout: 0 }).toHaveCountGreaterThan(0)
  assert.equal(missing.ok, false)
  assert.equal(missing.actual, 0)
})

test('toContainText supports substring and cross-context regex (duck-typed)', async () => {
  const { facade } = makeFacade()
  const substring = await facade.expect(fakeLocator({ text: 'Showing items under $50' })).toContainText('under $50')
  assert.equal(substring.ok, true)

  // A RegExp from a different vm realm fails `instanceof RegExp`; matcher must duck-type.
  const fakeRegex = { test: (value: string) => /under \$\d+/.test(value), source: 'under \\$\\d+' }
  const regex = await facade.expect(fakeLocator({ text: 'Showing items under $50' })).toContainText(fakeRegex)
  assert.equal(regex.ok, true)
  assert.equal(regex.expected, '/under \\$\\d+/')
})

test('page matchers assert against the facade working tab, not the passed object', async () => {
  // Real usage is `tab.expect(tab)`, so a page assertion always reads the
  // facade's own working tab (the result tab) regardless of the passed handle.
  const matched = makeFacade('https://shop.example/search?price_max=50')
  const url = await matched.facade.expect(fakeWc('ignored')).toHaveURL('price_max=50')
  assert.equal(url.ok, true)
  assert.match(String(url.actual), /price_max=50/)

  const mismatched = makeFacade('https://shop.example/search?price_max=25')
  const wrong = await mismatched.facade.expect(fakeWc('ignored'), { timeout: 0 }).toHaveURL('price_max=50')
  assert.equal(wrong.ok, false)
})

test('matcher read errors fold into a failed assertion instead of throwing', async () => {
  const { facade } = makeFacade()
  const throwing = {
    isVisible: async () => {
      throw new Error('strict mode: 3 elements')
    },
  }
  const result = await facade.expect(throwing as never, { timeout: 0 }).toBeVisible()
  assert.equal(result.ok, false)
  assert.match(String(result.message), /strict mode/)
})

test('negated matchers fail when reading page state throws instead of passing by inversion', async () => {
  const { facade } = makeFacade()
  const throwing = {
    count: async () => {
      throw new Error('strict mode: 3 elements')
    },
    textContent: async () => {
      throw new Error('text read failed')
    },
    isVisible: async () => {
      throw new Error('visibility read failed')
    },
  }
  const visible = await facade.expect(throwing as never, { timeout: 0 }).not.toBeVisible()
  assert.equal(visible.ok, false)
  assert.equal(visible.matcher, 'not.toBeVisible')
  assert.match(String(visible.message), /visibility read failed/)

  const count = await facade.expect(throwing as never, { timeout: 0 }).not.toHaveCount(1)
  assert.equal(count.ok, false)
  assert.equal(count.matcher, 'not.toHaveCount')
  assert.match(String(count.message), /strict mode/)

  const text = await facade.expect(throwing as never, { timeout: 0 }).not.toContainText('Sold out')
  assert.equal(text.ok, false)
  assert.match(String(text.message), /text read failed/)
})

test('negated matcher retries a transient read error and passes once the state is readable', async () => {
  const { facade } = makeFacade()
  let reads = 0
  const recovering = {
    isVisible: async () => {
      reads += 1
      if (reads === 1) throw new Error('page still settling')
      return false
    },
  }
  const result = await facade.expect(recovering as never, { timeout: 2_000 }).not.toBeVisible()
  assert.equal(result.ok, true)
  assert.equal(result.matcher, 'not.toBeVisible')
  assert.ok(reads >= 2, `expected retry after read error, saw ${reads} reads`)
})

test('checkpoint aggregates assertions, records a fresh observation, and derives ok from results', async () => {
  const { facade, ledger } = makeFacade()
  const result = await facade.checkpoint({
    claim: 'price filter applied',
    assert: [
      facade.expect(fakeLocator({ visible: true })).toBeVisible(),
      facade.expect(fakeLocator({ count: 5 })).toHaveCountGreaterThan(0),
      facade.expect(fakeWc('https://shop.example/search?price_max=50')).toHaveURL('price_max=50'),
    ],
  })
  assert.equal(result.ok, true)
  assert.equal(result.assertions.length, 3)
  assert.equal(ledger.length, 1)
  assert.equal(ledger[0].claim, 'price filter applied')
  assert.equal(ledger[0].ok, true)
  // The ledger entry carries an independent observation, not anything user code returned.
  assert.ok(ledger[0].observed)
  assert.equal((ledger[0].observed as Record<string, unknown>).summary, 'compact observation')
})

test('a single failing assertion fails the checkpoint without dropping the others', async () => {
  const { facade, ledger } = makeFacade()
  const result = await facade.checkpoint({
    claim: 'results present',
    assert: [
      facade.expect(fakeLocator({ visible: true })).toBeVisible(),
      facade.expect(fakeLocator({ count: 0 }), { timeout: 0 }).toHaveCountGreaterThan(0),
    ],
  })
  assert.equal(result.ok, false)
  assert.equal(ledger[0].assertions.length, 2)
  assert.equal(ledger[0].assertions[0].ok, true)
  assert.equal(ledger[0].assertions[1].ok, false)
})

test('decisive checkpoint captures a proof screenshot into the ledger only', async () => {
  let captureCalls = 0
  const { facade, ledger } = makeFacade('https://shop.example/done', async () => {
    captureCalls += 1
    return { image: { mimeType: 'image/png', data: 'AAAA' }, screenshot: { width: 1280, height: 720 } }
  })
  const result = await facade.checkpoint({
    claim: 'final result shown',
    assert: [facade.expect(fakeLocator({ visible: true })).toBeVisible()],
    decisive: true,
  })
  assert.equal(captureCalls, 1)
  assert.equal(result.decisive, true)
  // The lightweight return to user code omits the heavy image payload.
  assert.equal((result as Record<string, unknown>).image, undefined)
  // The ledger entry retains it for the artifact log / judge.
  assert.ok(ledger[0].image)
  assert.equal((ledger[0].image as Record<string, unknown>).data, 'AAAA')
  assert.equal(ledger[0].decisive, true)
})

test('non-decisive checkpoint never captures a screenshot', async () => {
  let captureCalls = 0
  const { facade } = makeFacade('https://shop.example/x', async () => {
    captureCalls += 1
    return {}
  })
  await facade.checkpoint({ claim: 'intermediate', assert: [] })
  assert.equal(captureCalls, 0)
})

test('passing page checks report missing or suspect visual evidence independently', async () => {
  for (const capture of [
    async () => { throw new Error('capture timed out') },
    async () => ({ screenshot: { evidence: { status: 'suspect', reason: 'uniform-image' } }, image: { data: 'blank' } }),
  ]) {
    const { facade, ledger } = makeFacade('https://example.test', capture)
    const result = await facade.checkpoint({ claim: 'Text found', assert: [{ ok: true, matcher: 'toContainText', target: 'table' }], decisive: true })
    assert.equal(result.ok, true)
    assert.ok(['missing', 'suspect'].includes(result.visualEvidence!.status))
    assert.deepEqual(result.visualEvidence, ledger[0].visualEvidence)
  }
})

test('matchers auto-retry transient state and pass once it settles', async () => {
  const { facade } = makeFacade('https://shop.example/x')
  // A locator that reports hidden on the first two reads then becomes visible,
  // emulating an element still painting. Auto-retry should resolve it green.
  let reads = 0
  const settling = {
    isVisible: async () => {
      reads += 1
      return reads >= 3
    },
  }
  const result = await facade.expect(settling, { timeout: 2_000 }).toBeVisible()
  assert.equal(result.ok, true)
  assert.ok(reads >= 3, `expected at least 3 reads, saw ${reads}`)
})

test('matchers still resolve red for a genuinely-false assertion (bounded by timeout)', async () => {
  const { facade } = makeFacade('https://shop.example/x')
  // timeout: 0 disables retry, so a false assertion fails immediately.
  const result = await facade.expect(fakeLocator({ visible: false }), { timeout: 0 }).toBeVisible()
  assert.equal(result.ok, false)
  assert.equal(result.actual, false)
})

test('decisive checkpoint with a failed assertion records ok:false for the release guard', async () => {
  const { facade, ledger } = makeFacade('https://shop.example/x')
  const result = await facade.checkpoint({
    claim: 'contact form ready',
    assert: [facade.expect(fakeLocator({ visible: false }), { timeout: 0 }).toBeVisible()],
    decisive: true,
  })
  assert.equal(result.ok, false)
  assert.equal(ledger[0].decisive, true)
  assert.equal(ledger[0].ok, false)
})

test('constraint checklist: declare, cover on passing checkpoint, snapshot unmet', async () => {
  const items: Array<{ text: string; met: boolean }> = []
  const store = {
    declare: (list: string[]) => {
      for (const text of list) if (!items.some((e) => e.text === text)) items.push({ text, met: false })
      return { total: items.length, unmet: items.filter((e) => !e.met).map((e) => e.text) }
    },
    cover: (list: string[]) => {
      for (const covered of list) {
        for (const entry of items) {
          const a = entry.text.toLowerCase(); const b = covered.toLowerCase()
          if (a === b || a.includes(b) || b.includes(a)) entry.met = true
        }
      }
    },
    snapshot: () => items.length === 0 ? null : ({
      total: items.length,
      met: items.filter((e) => e.met).length,
      unmet: items.filter((e) => !e.met).map((e) => e.text),
    }),
  }
  const ledger: BrowserRunVerificationEntry[] = []
  const facade = createVerifyFacade({
    wc: fakeWc('https://shop.example/x'),
    captureScreenshot: async () => ({}),
    compactObserve: async () => ({}),
    recordCheckpoint: (entry) => ledger.push(entry),
    constraintStore: store,
  })

  const declared = facade.constraints(['color: black', 'size M', 'sorted by price']) as { ok: boolean; total: number }
  assert.equal(declared.ok, true)
  assert.equal(declared.total, 3)

  // A passing checkpoint covers a constraint (fuzzy substring match)...
  const pass = await facade.checkpoint({
    claim: 'size filter applied',
    assert: [facade.expect(fakeLocator({ visible: true })).toBeVisible()],
    covers: ['size M'],
  })
  assert.deepEqual((pass as { constraints?: { unmet: string[] } }).constraints?.unmet, ['color: black', 'sorted by price'])

  // ...a FAILING checkpoint does not.
  await facade.checkpoint({
    claim: 'color filter applied',
    assert: [facade.expect(fakeLocator({ visible: false }), { timeout: 0 }).toBeVisible()],
    covers: ['color: black'],
  })
  assert.deepEqual(store.snapshot()?.unmet, ['color: black', 'sorted by price'])
})

test('not.<matcher> negates locator and page matchers with auto-retry semantics', async () => {
  const { facade } = makeFacade('https://shop.example/cart')
  const soldOut = await facade.expect(fakeLocator({ text: 'In stock' }), { timeout: 0 }).not.toContainText('Sold out')
  assert.equal(soldOut.ok, true)
  assert.equal(soldOut.matcher, 'not.toContainText')

  const wrong = await facade.expect(fakeLocator({ text: 'Sold out' }), { timeout: 0 }).not.toContainText('Sold out')
  assert.equal(wrong.ok, false)

  const page = await facade.expect(undefined, { timeout: 0 }).not.toHaveURL('/checkout')
  assert.equal(page.ok, true)
})

test('toHaveValue, toBeDisabled, toBeEditable and toHaveClass read the matching locator methods', async () => {
  const { facade } = makeFacade()
  const locator = {
    ...fakeLocator({ attributes: { class: 'btn btn-primary' } }),
    inputValue: async () => 'hello',
    isEnabled: async () => false,
    isEditable: async () => true,
  }
  assert.equal((await facade.expect(locator).toHaveValue('hello')).ok, true)
  assert.equal((await facade.expect(locator).toHaveValue(/hel+o/)).ok, true)
  assert.equal((await facade.expect(locator, { timeout: 0 }).toHaveValue('nope')).ok, false)
  assert.equal((await facade.expect(locator).toBeDisabled()).ok, true)
  assert.equal((await facade.expect(locator).toBeEditable()).ok, true)
  assert.equal((await facade.expect(locator).toHaveClass('btn-primary')).ok, true)
  assert.equal((await facade.expect(locator).toHaveClass(/^btn/)).ok, true)
  assert.equal((await facade.expect(locator, { timeout: 0 }).toHaveClass('primary')).ok, false)
})

test('the remaining Playwright matchers read their locator methods', async () => {
  const { facade } = makeFacade()
  const locator = {
    ...fakeLocator({ count: 1, text: '', attributes: { class: 'a b', id: 'main' } }),
    inputValue: async () => '',
    isFocused: async () => true,
    isInViewport: async () => true,
    computedStyle: async (name: string) => (name === 'display' ? 'flex' : ''),
    ariaRole: async () => 'button',
    selectedValues: async () => ['x', 'y'],
  }
  assert.equal((await facade.expect(locator).toBeAttached()).ok, true)
  assert.equal((await facade.expect(locator).toBeEmpty()).ok, true)
  assert.equal((await facade.expect(locator).toBeFocused()).ok, true)
  assert.equal((await facade.expect(locator).toBeInViewport()).ok, true)
  assert.equal((await facade.expect(locator).toContainClass('b')).ok, true)
  assert.equal((await facade.expect(locator, { timeout: 0 }).toContainClass('c')).ok, false)
  assert.equal((await facade.expect(locator).toHaveId('main')).ok, true)
  assert.equal((await facade.expect(locator).toHaveCSS('display', 'flex')).ok, true)
  assert.equal((await facade.expect(locator).toHaveRole('button')).ok, true)
  assert.equal((await facade.expect(locator).toHaveValues(['x', 'y'])).ok, true)
  assert.equal((await facade.expect(locator, { timeout: 0 }).toHaveValues(['x'])).ok, false)
  assert.equal((await facade.expect(fakeLocator({ count: 0 }), { timeout: 0 }).not.toBeAttached()).ok, true)
})
