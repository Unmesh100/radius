import { parseChatPageUrl } from '../../../../shared/chat/chat-url.ts'
import { resolveInternalPageAlias } from '../../../../shared/internal-pages/urls.ts'

/**
 * True for the agent's own chat conversation UI, including the Radius Core
 * extension-backed chat page. Chat surfaces are never controllable browser
 * targets: the session layer excludes them from seeding and `browser_claim_tab`
 * refuses them. The bare newtab page is served at the chat URL without an id
 * (radius://chat/), and that IS a real, navigable browser tab the harness may
 * drive.
 */
export function isChatSurfaceUrl(raw: string | undefined): boolean {
  if (!raw || typeof raw !== 'string') return false
  // Resolve legacy newtab aliases first: radius://newtab/?id=<chat> and
  // chrome://newtab/?id=<chat> load the same chat conversation surface.
  return parseChatPageUrl(resolveInternalPageAlias(raw)) !== null
}

export const CHAT_SURFACE_TARGET_ERROR =
  'Browser harness cannot target the chat page. Use browser_navigate or browser.tabs.open({ background: true, groupTitle }) to create an agent browser target first.'
