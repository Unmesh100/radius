import * as browserHarnessModule from '@inspector/chat-core/agent/browser-harness'
import { unwrapModuleNamespace } from '../module-interop.ts'
import {
  BrowserClaimTabParams,
  BrowserNavigateParams,
  BrowserObserveParams,
  BrowserRunParams,
  BrowserSaveSkillParams,
  BrowserTabsParams,
  FigmaCopySvgParams,
} from './parameter-schemas.ts'
import {
  prepareBrowserClaimTabArguments,
  prepareBrowserNavigateArguments,
  prepareBrowserObserveArguments,
  prepareBrowserRunArguments,
  prepareBrowserSaveSkillArguments,
  prepareFigmaCopySvgArguments,
} from './prepare-arguments.ts'
import type { ToolDefinition, ToolResult } from './types.ts'

type BrowserHarnessModule = typeof import('@inspector/chat-core/agent/browser-harness')

const browserHarness = unwrapModuleNamespace(browserHarnessModule) as BrowserHarnessModule
const { getBrowserHarnessDisplayName } = browserHarness

export type BrowserHarnessToolExecutor = (
  method: string,
  params: Record<string, unknown> | undefined,
) => Promise<ToolResult>

export function createBrowserHarnessToolDefinitions(
  executeBrowserHarnessTool: BrowserHarnessToolExecutor,
): ToolDefinition[] {
  const raw: Omit<ToolDefinition, 'label'>[] = [
    {
      name: 'browser_observe',
      description:
        'Observe the active Radius browser tab as an accessibility tree: one line per element (- role "name" [state] [ref=eN]), nested by hierarchy with text in reading order, plus tab identity, URL/title, focus, dialogs/popovers/toasts, an optional screenshot image, and an optional visible DOM with node ids and boxes. Act on any [ref=eN] with tab.ax.click/fill/press in browser_run. Input values and hidden values are never returned.',
      promptSnippet:
        'browser_observe: accessibility tree of the active Radius tab with [ref=eN] handles; pass { visibleDom: true } only when node ids or bounding boxes are needed.',
      promptGuidelines: [
        'The observation is an accessibility tree, not a control list: read roles, names, states and hierarchy from it and act on refs with tab.ax.click("e12") / tab.ax.fill("e14", text) / tab.ax.press("e14", "Enter") inside browser_run. A browser_run cell that acts returns the page after it automatically, printed under the result as "Page after this cell": the tree changes since your last snapshot, or the bounded full tree after a navigation. Act on those refs in your next cell; do not follow an action with a bare tab.ax.get() or browser_observe. Your first read of a page you have not seen yet (the start of a task, a tab you just claimed) is still tab.ax.get(): it numbers every element with a [ref=eN] handle and shows the page structure, while tab.inspect() only carries refs for elements a tree has already numbered. Skip it when the data you already hold has the refs and context your next action needs. When the page did not change, the result says so in afterAction (changes: none) instead of printing a view; your last tree still holds. Call tab.ax.get() only when a result that acted has neither a view nor an afterAction note, when the view was truncated, or when you need a region it did not show.',
        'Use browser_observe for read-only inspection of the attached or selected tab, including when another agent controls it.',
        'Pass visibleDom: true only when you need node ids or viewport CSS-pixel boxes; pass screenshot: false when visual context is not needed.',
        'A truncated tree says so on its last line; widen with tab.ax.get({ maxChars }) or scope with tab.ax.get({ root: "eN" }) instead of re-observing.',
        'Do not copy or paste raw screenshot image data; use the rendered image and metadata.',
      ],
      parameters: BrowserObserveParams,
      prepareArguments: prepareBrowserObserveArguments,
      execute: async (_toolCallId, params) => executeBrowserHarnessTool('browser_observe', params),
    },
    {
      name: 'browser_navigate',
      description:
        'Navigate the agent-selected Radius browser target to an absolute URL, selecting a persistent agent browser target. When starting from the full-screen chat page with no existing browser target, this opens and selects a background agent tab in a non-pinned task-titled group and keeps the chat full-screen; existing tabs keep their current tab and group layout.',
      promptSnippet:
        'browser_navigate: navigate the agent-selected Radius browser target to a URL; include groupTitle only when this may need to create a new background agent tab. The selected target persists across turns.',
      promptGuidelines: [
        'If the user is working in the selected tab, prefer opening and selecting a separate background tab before navigating.',
        'Do not use browser_navigate to create a tab from a chat-page target. Use the Radius CLI policy in the browser operating manual, claim the returned tab id, then navigate or act on it.',
        'Do not use groupTitle to organize existing tabs: navigating, claiming, or acting on an existing user tab must preserve its current tab and group layout.',
        'Use browser_navigate for page navigation instead of calling CDP Page.navigate from browser_run.',
        'After browser_navigate completes, go directly to browser_run for page audits, route crawls, form summaries, or button inventories; reserve browser_observe for a quick sanity check.',
        'The target selected by browser_navigate persists across turns: in a later turn, run browser_run on it directly without re-navigating or calling browser_tabs/browser_claim_tab to re-select it.',
      ],
      parameters: BrowserNavigateParams,
      prepareArguments: prepareBrowserNavigateArguments,
      execute: async (_toolCallId, params) => executeBrowserHarnessTool('browser_navigate', params),
    },
    {
      name: 'browser_tabs',
      description: 'List the current and open Radius browser tabs available in the current browser context.',
      promptSnippet: 'browser_tabs: list current/open Radius browser tabs; use browser_claim_tab to claim an allowed existing tab.',
      parameters: BrowserTabsParams,
      prepareArguments: () => ({}),
      execute: async () => executeBrowserHarnessTool('browser_tabs', {}),
    },
    {
      name: 'browser_claim_tab',
      description:
        'Select an allowed existing Radius browser tab from browser_tabs, or a harness target from targetDelta.opened, as the agent-controlled browser target without focusing the UI tab.',
      promptSnippet:
        'browser_claim_tab: select an allowed existing Radius browser tab by targetId (or tabId when the record has no targetId, or exact URL) for agent control; it does not focus the user-visible tab and cannot claim the chat page.',
      promptGuidelines: [
        'Prefer a separate background tab when the user is working in the existing tab, such as editing a Google Doc. Use page context or browser_observe for read-only work on the attached page. Ask before claiming a tab when the task requires acting on the user’s current selection or unsaved state.',
        'A tab has one id. Tool results report it as targetId ("wc:123") on tab, targetDelta, claimed and Agent Tabs records: pass that targetId to claim and release. Use tabId only for a record that carries no targetId, such as a `tab_...` handle from the Radius CLI.',
        'Always release each tab under agent control at the end of every turn with browser.tabs.release({ targetId, closeOwned: false }) before yielding back to the user, including newly opened task-group tabs, so Radius unclaims the tab and stops its claimed-tab indicator without closing it.',
        'After `radius tab open ... --background`, call browser_claim_tab with the returned `tab_...` id when further browser interaction is needed.',
        'browser_claim_tab cannot claim a chat-page tab; use the Radius CLI tab-opening policy to create a browser target first.',
      ],
      parameters: BrowserClaimTabParams,
      prepareArguments: prepareBrowserClaimTabArguments,
      execute: async (_toolCallId, params) => executeBrowserHarnessTool('browser_claim_tab', params),
    },
    {
      name: 'browser_run',
      description:
        'Run JavaScript in a persistent Radius browser workbench for the active tab. Globals include agent, browser, tab, page, helpers, context, sleep, fetch, AbortController, and cdp. agent.browsers exposes the Radius browser facade; tab.radiuswright exposes Playwright-shaped locators plus observe, snapshot, controls, selectOption, dragAndDrop, and expectPopup; tab.inspect/tab.inspectRoutes provide safe inventories; tab.playwright exposes compatibility locators, mouse, and waits; tab.storage.indexedDB exposes bounded current-origin IndexedDB helpers; tab.autofill/tab.passwords expose browser-owned autofill handoff; tab.cua/tab.dom_cua/tab.clipboard expose visible interaction fallbacks.',
      promptSnippet:
        'browser_run: execute a persistent JavaScript cell with browser, tab, tab.radiuswright, tab.inspectRoutes, tab.playwright, tab.storage, page, helpers, context, sleep, fetch, and cdp. Use globalThis.* for state across calls and return the value you want to inspect.',
      promptGuidelines: [
        'Always include title: a short user-facing description of the browser action being performed (for example, "Read assignment requirements" or "Open billing settings"). Keep it under 80 characters and describe the task, not the implementation.',
        'If the Browser Context already names the active currentBrowserTab, you can use browser_run directly. If another agent controls it, use browser_observe to read it, or open a separate background tab for interaction when the exact page is optional.',
        'Use tab.inspect() or tab.inspectRoutes({ urls, limit }) first for safe page audits, route crawls, form summaries, and button inventories; they avoid hidden/password values and restore the starting URL by default.',
        'Prefer tab.ax: tab.ax.get() returns the accessibility tree (roles, names, states, hierarchy, text) with [ref=eN] handles, and tab.ax.click/fill/type/press/check/selectOption(ref, ...) act on exactly the element the tree showed. Start on a page with tab.ax.get(), then batch several actions into a single browser_run cell and read the "Page after this cell" view it returns instead of following up with another bare tab.ax.get(). When you do call tab.ax.get(), after the first full tree it returns only the changed lines.',
        'Use tab.radiuswright.getByRole/getByText/getByLabel/locator when you need a locator by description rather than a ref; its terminal actions are backed by the same engine.',
        'Use tab.radiuswright.observe() for the full observation object (tree plus controls list) or tab.radiuswright.controls() for the control list; the model-visible rendering of any observation is the accessibility tree.',
        'For Headless UI/Radix/shadcn-style combobox/listbox/menu flows, try await tab.radiuswright.selectOption({ control: /label/i, option: /name/i }) before coordinate clicks or custom DOM probing.',
        'Create new top-level Radius tabs with the Radius CLI policy in the browser operating manual; do not use browser.tabs.open(...).',
        'When you are navigating or acting on an existing current/claimed tab, do not open or regroup a tab; existing tabs stay in their current tab and group layout.',
        'Before choosing a tab for navigation, clicks, or typing, prefer a separate background tab if the user is actively working in the current tab. If the task depends on the user’s current selection or unsaved state, ask before taking control of that exact tab.',
        'Use browser.tabs.claim({ targetId }) (or { tabId } / { url } when there is no targetId) only for existing user tabs or popups you did not just open; claim selects the agent target but does not focus or regroup the UI tab. Browser agents cannot foreground tabs. If sign-in or another step requires user interaction in a background tab you opened, leave the tab backgrounded, release it, give the user the tab title, and ask them to open it and complete the required step there.',
        'Always release each tab under agent control at the end of every turn with browser.tabs.release({ targetId, closeOwned: false }) before yielding back to the user, including newly opened task-group tabs, so the tab is unclaimed and its claimed-tab indicator stops without closing it.',
        'Wrap clicks that should open a tab/window in await tab.radiuswright.expectPopup(async () => locator.click()); then claim result.targetDelta.opened[0].targetId with browser.tabs.claim(...) only if the popup was not already selected.',
        'Use tab.playwright.evaluate/locator/frameLocator/getByRole/getByText/waitForLoadState/waitForURL and tab.playwright.mouse/page.mouse (move, click, dblclick, down, up, wheel; down/up act at the last moved-to point, so drags are move → down → move → up) for compact route crawls, form audits, iframe work, deterministic DOM work, and common Playwright mouse scripts. The locator API is a fixed subset (no setInputFiles, no xpath=/css= selector prefixes: pass plain CSS or use getByRole/getByText/getByLabel). Wait shapes: tab.playwright.waitForLoadState("domcontentloaded" | "load", { timeout }) and tab.playwright.waitForURL(/results/ | "**/results*", { timeout }); both return at once when the state already holds, and every wait is clamped to the cell\'s remaining time budget, so an in-place (SPA) update never needs a load wait and a wait never outlives its cell.',
        'Locators traverse open shadow roots, locator.click/hover/fill/clear/replaceText/type/press auto-scroll matching elements into view, and locator.scrollIntoViewIfNeeded() is available when scroll position matters.',
        'For visible controls in shadow-root, iframe, or scroll-heavy pages, try role/text locators first and only fall back to custom DOM topology probing when the locator fails.',
        'Use the observation and locator helpers to act directly; avoid spending a turn narrating DOM-topology guesses before acting.',
        'Use tab.goto(url) for in-tab navigation after browser_navigate or browser.tabs.open has selected an agent browser target; use browser_navigate when starting from full-screen chat.',
        'Trust the documented facade methods and write the crawl/audit loop directly; avoid spending cells probing whether tab.goto, locators, or waitForLoadState exist.',
        'For inspect-many-pages tasks, aim for one browser_navigate plus one compact browser_run loop, with extra cells only for genuinely new interactions or recovery.',
        'Use globalThis.* for cached selectors, page summaries, helper functions, or workflow state that should survive the next browser_run call.',
        'After native actions or browser_run cells, inspect targetDelta/delta/observation before adding screenshot/wait churn.',
        'For browser-owned password/autofill suggestions, use tab.autofill.state/trigger/accept/dismiss or tab.passwords.fillBestMatch; do not select native popup rows with keyboard choreography or coordinates.',
        'Use locator.hover() for hover-revealed controls and locator.clear()/replaceText() for rich text/contenteditable editors before falling back to tab.cua keyboard choreography.',
        'Do not return hidden input values, password values, cookies, auth codes, storage secrets, or tokens from page.evaluate; use page.safeDomSummary() or return labels/types/names only. Page-eval storage globals stay blocked; use tab.storage.indexedDB.listDatabases/describeDatabase/sampleStore({ indexName?, key?, keyRange?, fields?, limit? }) for bounded current-origin IndexedDB metadata and projected samples when needed.',
      ],
      parameters: BrowserRunParams,
      prepareArguments: prepareBrowserRunArguments,
      execute: async (_toolCallId, params) => executeBrowserHarnessTool('browser_run', params),
    },
    {
      name: 'browser_save_skill',
      description:
        'Persist a reusable local browser helper, domain skill, interaction skill, or workflow skill. Helper modules are load-checked at save time. Domain saves seed SKILL.md on first save; afterwards they append to the domain\'s NOTES.md as raw observations for the offline consolidation pass, which owns SKILL.md. Workflow skills create SKILL.md plus an ATTEMPTS.md ledger.',
      promptSnippet:
        'browser_save_skill: save reusable helpers or process-oriented browser workflows after a pattern proves repeatable; domain saves become notes for offline consolidation once a SKILL.md exists; workflow skills include ATTEMPTS.md.',
      parameters: BrowserSaveSkillParams,
      prepareArguments: prepareBrowserSaveSkillArguments,
      execute: async (_toolCallId, params) => executeBrowserHarnessTool('browser_save_skill', params),
    },
  ]

  return raw.map((definition) => ({ ...definition, label: getBrowserHarnessDisplayName(definition.name) }))
}

export function createFigmaBrowserToolDefinitions(
  executeBrowserHarnessTool: BrowserHarnessToolExecutor,
): ToolDefinition[] {
  const raw: Omit<ToolDefinition, 'label'>[] = [
    {
      name: 'figma_copy_svg',
      description:
        'Export a Figma node as SVG from the open Figma editor, without a plugin or API token. Drives Figma\'s own Main menu -> Edit -> Copy as -> Copy as SVG and reads the SVG off the clipboard, then writes it to a file and returns the path plus shape-count metadata so you can confirm it is not an empty node. Only available on a figma.com tab. Pass nodeUrl (with ?node-id=...) to select a specific node, or omit it to export the current selection.',
      promptSnippet:
        'figma_copy_svg: export the selected Figma node (or a nodeUrl) as SVG to a file; returns savedPath, byteLength, shapeCount, looksEmpty, and singleRectOnly. Prefer this over driving the Copy-as-SVG menu by hand.',
      promptGuidelines: [
        'Use figma_copy_svg instead of synthesizing the Copy-as-SVG context menu via browser_run/CDP - it is the supported, reliable path.',
        'Pass { nodeUrl } with a ?node-id=... URL to select and export a specific node; omit it to export whatever is currently selected.',
        'Check looksEmpty before reporting success. Treat singleRectOnly as a soft warning that the export may just be a background rectangle, but do not call it empty without other context.',
      ],
      parameters: FigmaCopySvgParams,
      prepareArguments: prepareFigmaCopySvgArguments,
      execute: async (_toolCallId, params) => executeBrowserHarnessTool('figma_copy_svg', params),
    },
  ]

  return raw.map((definition) => ({ ...definition, label: getBrowserHarnessDisplayName(definition.name) }))
}
