import test from 'node:test'
import assert from 'node:assert/strict'

import { HELPER_INSTALL_SOURCE, RADIUS_HELPER_KEY } from '../../../src/main/features/browser-harness/page-session/helper-source.ts'

// Drives the installed Google Chrome, which GitHub's runners ship with, so CI
// downloads no browser. playwright-core is a devDependency for this test only.
async function launchChrome() {
  const { chromium } = await import('playwright-core')
  return chromium.launch({ channel: 'chrome' })
}

// The test compiler (tsx/esbuild keepNames) wraps the stringified factory's inner
// functions in a module-scope __name() helper that isn't captured by toString;
// shim it in the page so our engine installs. (Production build doesn't emit it.)
const INSTALL_IN_PAGE = `window.__name = window.__name || ((fn) => fn);\n${HELPER_INSTALL_SOURCE}`

type OurVerdict = { role: string; name: string; description: string; visible: boolean; checked: boolean | 'mixed' | 'error' }

type Fixture = {
  title: string
  html: string
  // The element under test carries id="t". expectChecked/expectVisible default true.
  expectChecked?: boolean
}

// Each fixture's #t element: our computed (role, name) must round-trip through
// Playwright's getByRole, and our visible/checked must agree with Playwright's
// public state methods. The point is to catch divergences automatically rather
// than hand-asserting expected values.
const FIXTURES: Fixture[] = [
  { title: 'button names from its text content', html: `<button id="t"><span>Add</span> to cart</button>` },
  { title: 'aria-label wins over content', html: `<button id="t" aria-label="Save changes">ignored text</button>` },
  { title: 'aria-labelledby joins targets', html: `<h2 id="t" aria-labelledby="a b"></h2><span id="a">Hello</span><span id="b">World</span>` },
  { title: 'input named by associated label', html: `<label for="t">Email address</label><input id="t">` },
  { title: 'input named by wrapping label', html: `<label>Postcode <input id="t"></label>` },
  { title: 'image alt is the name', html: `<img id="t" alt="A grey cat" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">` },
  { title: 'heading keeps its level', html: `<h3 id="t">Section title</h3>` },
  { title: 'link named by content', html: `<a id="t" href="https://example.com/">Home page</a>` },
  { title: 'fieldset named by legend', html: `<fieldset id="t"><legend>Shipping</legend><input></fieldset>` },
  { title: 'figure named by figcaption', html: `<figure id="t"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt=""><figcaption>Diagram one</figcaption></figure>` },
  { title: 'checked checkbox', html: `<label>Agree <input type="checkbox" id="t" checked></label>`, expectChecked: true },
  { title: 'unchecked checkbox', html: `<label>Agree <input type="checkbox" id="t"></label>`, expectChecked: false },
  { title: 'display:contents button still names from content', html: `<button id="t" style="display:contents"><span>Continue</span></button>` },
  { title: 'table named by caption', html: `<table id="t"><caption>Quarterly sales</caption><tr><td>x</td></tr></table>` },
  { title: 'switch named by content', html: `<div role="switch" id="t" aria-checked="false">Wi-Fi</div>` },
  { title: 'selected option in a listbox', html: `<div role="listbox"><div role="option" id="t" aria-selected="true">Option one</div></div>` },
  // Embedded combobox contributes its selected option to #t's name; the listbox
  // is pulled in via aria-owns (not a DOM descendant), exercising the owned-
  // element walk. Without aria-owns merging the name would be "Pick" alone.
  { title: 'embedded combobox name merges aria-owns selected option', html: `<button id="t" aria-labelledby="c"></button><div id="c">Pick <div role="combobox" aria-owns="lb"></div></div><div role="listbox" id="lb"><div role="option" aria-selected="true">Blue</div></div>` },
  { title: 'svg named by its <title> child', html: `<svg id="t" role="img" width="20" height="20"><title>Bar chart</title><rect width="10" height="10"></rect></svg>` },
  { title: 'generated ::before content via attr()', html: `<style>#t::before{content:attr(data-label)}</style><button id="t" data-label="Download"></button>` },
  { title: 'generated ::before/::after string content around text', html: `<style>#g::before{content:"["}#g::after{content:"]"}</style><button id="t"><span id="g">tag</span></button>` },
]

const divergences: string[] = []

test('semantics parity vs Playwright (real Chromium)', async (t) => {
  const browser = await launchChrome()
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.addInitScript(INSTALL_IN_PAGE)
  t.after(async () => { await browser.close() })

  for (const fixture of FIXTURES) {
    await t.test(fixture.title, async () => {
      await page.setContent(`<!doctype html><html><body>${fixture.html}</body></html>`)
      await page.evaluate(INSTALL_IN_PAGE)

      const ours: OurVerdict = await page.evaluate((key) => {
        const helper = (globalThis as Record<string, unknown>)[key] as { _semanticsInternals: Record<string, (n: Element) => unknown> }
        const api = helper._semanticsInternals
        const el = document.getElementById('t')!
        return {
          role: api.roleFor(el) as string,
          name: api.accessibleNameFor(el) as string,
          description: api.accessibleDescriptionFor(el) as string,
          visible: api.isVisible(el) as boolean,
          checked: api.checkedState(el) as boolean | 'mixed' | 'error',
        }
      }, RADIUS_HELPER_KEY)

      // Round-trip: our (role, name) must locate exactly our element under Playwright.
      if (ours.role && ours.name) {
        const located = page.getByRole(ours.role as Parameters<typeof page.getByRole>[0], { name: ours.name, exact: true })
        const matchesOurElement = await located.evaluateAll((els) => els.some((e) => e.id === 't' || e.closest('#t') !== null)).catch(() => false)
        if (!matchesOurElement) {
          divergences.push(`${fixture.title}: getByRole(${JSON.stringify(ours.role)}, {name:${JSON.stringify(ours.name)}}) did not match #t`)
        }
        assert.ok(matchesOurElement, `${fixture.title}: our role/name "${ours.role}"/"${ours.name}" should locate #t via Playwright`)
      } else {
        assert.ok(ours.name, `${fixture.title}: expected a non-empty accessible name`)
      }

      // State agreement with Playwright's public per-element methods.
      const target = page.locator('#t')
      assert.equal(ours.visible, await target.isVisible(), `${fixture.title}: visibility agrees with Playwright`)
      if (fixture.expectChecked !== undefined) {
        assert.equal(ours.checked === true, await target.isChecked(), `${fixture.title}: checked agrees with Playwright`)
      }
    })
  }
})
