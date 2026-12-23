import { resolveInternalPageAlias } from '../../../../shared/internal-pages/urls.ts'
import { parseRadiusCoreExtensionSurfaceUrl } from '../../../../shared/radius-core-surfaces/urls.ts'

const START_SURFACES = new Set(['chat', 'newtab'])

export const AGENT_TAB_TARGET_POLICY_ERROR =
  'Agent Tabs can only control http(s) pages or a blank start page.'

function parseUrl(raw: string | undefined | null): URL | null {
  const trimmed = raw?.trim()
  if (!trimmed) return null
  try {
    return new URL(trimmed)
  } catch {
    return null
  }
}

function isRadiusStartUrl(url: URL): boolean {
  if (url.protocol !== 'radius:') return false
  if (url.hostname !== 'chat' && url.hostname !== 'newtab') return false
  if (url.pathname !== '/' && url.pathname !== '') return false
  // `radius://newtab/?id=<conversation>` aliases a chat conversation, never a start page.
  return !url.searchParams.has('id')
}

function isRadiusCoreExtensionStartUrl(url: URL): boolean {
  if (url.protocol !== 'chrome-extension:') return false
  const surface = parseRadiusCoreExtensionSurfaceUrl(url.href)
  if (!surface || !START_SURFACES.has(surface.surfaceName)) return false
  return !url.searchParams.has('id')
}

export function isAgentTabStartPageUrl(raw: string | undefined | null): boolean {
  const url = parseUrl(raw)
  if (!url) return false
  if (url.protocol === 'about:') return url.href === 'about:blank'
  return isRadiusStartUrl(url) || isRadiusCoreExtensionStartUrl(url)
}

/** Browser targets the harness may list, claim, or drive. */
export function isAllowedAgentTabTargetUrl(raw: string | undefined | null): boolean {
  const url = parseUrl(raw)
  if (!url) return false
  if (url.protocol === 'http:' || url.protocol === 'https:') return true
  return isAgentTabStartPageUrl(raw)
}

/** Validates and canonicalizes an explicit URL for an agent-opened tab. */
export function normalizeAgentTabOpenUrl(raw: string): string {
  const trimmed = raw.trim()
  const url = parseUrl(trimmed)
  if (!url) throw new Error('Agent Tabs open expects a valid http(s) URL or start page URL.')
  const allowed = url.protocol === 'http:'
    || url.protocol === 'https:'
    || isRadiusStartUrl(url)
  if (!allowed) {
    throw new Error('Agent Tabs can only open http(s) URLs or the start page.')
  }
  return resolveInternalPageAlias(trimmed)
}
