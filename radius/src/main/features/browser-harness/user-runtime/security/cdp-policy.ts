import { isChatSurfaceUrl } from '../../session/chat-surface-url.ts'

/**
 * Raw CDP methods exposed to `browser_run` code through `cdp.send`.
 *
 * Keep this allowlist page-scoped: navigation, cookie/storage access,
 * target creation, file input assignment, and browser-level domains stay
 * behind the harness policy and typed facades.
 */
const ALLOWED_CDP_METHODS = new Set([
  // In-page JS needed by site skills (Figma, Linear) and evaluation escape hatches.
  'Runtime.evaluate',
  'Runtime.callFunctionOn',
  'Runtime.awaitPromise',
  'Runtime.getProperties',
  'Runtime.releaseObject',
  'Runtime.releaseObjectGroup',

  // Read-only IndexedDB inspection used by the Linear skill.
  'IndexedDB.requestDatabaseNames',
  'IndexedDB.requestDatabase',
  'IndexedDB.requestData',
  'IndexedDB.getMetadata',

  // Viewport input dispatch (Figma context menus, synthetic clicks/keys).
  'Input.dispatchMouseEvent',
  'Input.dispatchKeyEvent',
  'Input.insertText',
  'Input.emulateTouchFromMouseEvent',
  'Input.synthesizeScrollGesture',

  // Read-only DOM geometry/content inspection.
  'DOM.getDocument',
  'DOM.querySelector',
  'DOM.querySelectorAll',
  'DOM.describeNode',
  'DOM.resolveNode',
  'DOM.requestNode',
  'DOM.getBoxModel',
  'DOM.getContentQuads',
  'DOM.getOuterHTML',
  'DOM.getAttributes',
  'DOM.getNodeForLocation',
  'DOM.scrollIntoViewIfNeeded',

  // Page layout facts (no navigation or lifecycle mutation).
  'Page.getLayoutMetrics',
  'Page.getFrameTree',
])

export type CdpSendDecision =
  | { allowed: true }
  | { allowed: false; reason: string }

const ALLOW: CdpSendDecision = { allowed: true }

function deny(reason: string): CdpSendDecision {
  return { allowed: false, reason }
}

function allowedCurrentDocument(rawUrl: string | undefined): boolean {
  const url = rawUrl?.trim()
  if (!url) return false
  if (isChatSurfaceUrl(url)) return false
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return true
    if (parsed.protocol === 'about:' && parsed.href === 'about:blank') return true
    if (parsed.protocol !== 'radius:') return false
    if (parsed.hostname !== 'chat' && parsed.hostname !== 'newtab') return false
    if (parsed.pathname !== '/' && parsed.pathname !== '') return false
    // Start pages have no conversation id; a hidden id alias is the chat page.
    return !parsed.searchParams.has('id')
  } catch {
    return false
  }
}

/**
 * Pure, synchronous policy for `cdp.send` from browser_run code. Raw CDP is an
 * explicit escape hatch for page-scoped inspection and input, not a route
 * around the navigation/target guardrails.
 */
export function classifyCdpSend(
  method: unknown,
  currentUrl: string | undefined,
): CdpSendDecision {
  if (typeof method !== 'string' || !/^[A-Za-z0-9]+\.[A-Za-z0-9]+$/.test(method)) {
    return deny('cdp.send requires a CDP method name such as Runtime.evaluate.')
  }
  if (!ALLOWED_CDP_METHODS.has(method)) {
    return deny(
      `cdp.send does not allow ${method}. Use the typed tab/browser APIs, or a page-scoped CDP method such as Runtime.evaluate.`,
    )
  }
  if (!allowedCurrentDocument(currentUrl)) {
    return deny(
      `cdp.send cannot run against the current page (${currentUrl || 'unknown URL'}). Navigate the agent tab to an http(s) page first.`,
    )
  }
  return ALLOW
}

export function assertBrowserRunCdpSendAllowed(method: unknown, currentUrl: string | undefined): void {
  const decision = classifyCdpSend(method, currentUrl)
  if (!decision.allowed) throw new Error(decision.reason)
}
