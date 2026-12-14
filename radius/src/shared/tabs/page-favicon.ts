import { isChatAppFavicon } from './chat-app-favicon.ts'
import { isChatPageUrl, parseSubagentPageUrl } from '../chat/chat-url.ts'
import {
  isNewtabUrl,
  parseFileViewerPageUrl,
  parseProjectSettingsPageUrl,
} from '../internal-pages/urls.ts'
import { mayHaveUrlScheme, parseRadiusCoreSurfaceUrl } from '../radius-core-surfaces/urls.ts'
import type { TerminalCliAppId } from '../terminal/cli-apps.ts'
import { fileIconDataUri, themedFileIconDataUri } from '@inspector/brand-icons/file-icons'


const RADIUS_INTERNAL_PAGE_FAVICON_LIGHT_COLOR = '#22201A'
const RADIUS_INTERNAL_PAGE_FAVICON_DARK_COLOR = '#FFFFFF'

const RADIUS_INTERNAL_PAGE_FAVICON_PNG_BASE64 = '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'
const RADIUS_INTERNAL_PAGE_DARK_FAVICON_PNG_BASE64 = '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'

function createChatPageStreamingFaviconSvg(color: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32" fill="none" color="${color}"><circle cx="8" cy="20" r="3.4" fill="currentColor" opacity="0.45"><animate attributeName="cy" values="20;12;20;20" keyTimes="0;0.35;0.7;1" dur="0.9s" begin="0s" repeatCount="indefinite" calcMode="spline" keySplines="0.33 0 0.67 1;0.33 0 0.67 1;0 0 1 1"/><animate attributeName="opacity" values="0.45;1;0.45;0.45" keyTimes="0;0.35;0.7;1" dur="0.9s" begin="0s" repeatCount="indefinite"/></circle><circle cx="16" cy="20" r="3.4" fill="currentColor" opacity="0.45"><animate attributeName="cy" values="20;12;20;20" keyTimes="0;0.35;0.7;1" dur="0.9s" begin="0.12s" repeatCount="indefinite" calcMode="spline" keySplines="0.33 0 0.67 1;0.33 0 0.67 1;0 0 1 1"/><animate attributeName="opacity" values="0.45;1;0.45;0.45" keyTimes="0;0.35;0.7;1" dur="0.9s" begin="0.12s" repeatCount="indefinite"/></circle><circle cx="24" cy="20" r="3.4" fill="currentColor" opacity="0.45"><animate attributeName="cy" values="20;12;20;20" keyTimes="0;0.35;0.7;1" dur="0.9s" begin="0.24s" repeatCount="indefinite" calcMode="spline" keySplines="0.33 0 0.67 1;0.33 0 0.67 1;0 0 1 1"/><animate attributeName="opacity" values="0.45;1;0.45;0.45" keyTimes="0;0.35;0.7;1" dur="0.9s" begin="0.24s" repeatCount="indefinite"/></circle></svg>`
}

const CHAT_PAGE_MESSAGE_CIRCLE_PATH = '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>'
const CHAT_PAGE_REVIEW_DOT_COLOR = '#2F80ED'
const CHAT_PAGE_REVIEW_DOT_STROKE_COLOR = '#FFFFFF'

function createChatPageConversationFaviconSvg(strokeColor: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="${strokeColor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${CHAT_PAGE_MESSAGE_CIRCLE_PATH}</svg>`
}

function createChatPageDoneFaviconSvg(strokeColor: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="${strokeColor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${CHAT_PAGE_MESSAGE_CIRCLE_PATH}<circle cx="18.5" cy="5.5" r="4" fill="${CHAT_PAGE_REVIEW_DOT_COLOR}" stroke="${CHAT_PAGE_REVIEW_DOT_STROKE_COLOR}" stroke-width="2"/></svg>`
}

function encodeSvgDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

const subagentFavicons = ['#64a2ff', '#a783ee', '#61cdb2', '#edaa61', '#ee85b5'].map(color => encodeSvgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24">${[0, 60, 120, 180, 240, 300].map(angle => `<ellipse cx="12" cy="7.4" rx="4.3" ry="6.6" transform="rotate(${angle} 12 12)" fill="${color}" fill-opacity=".52" stroke="${color}" stroke-width=".5"/>`).join('')}</svg>`,
))

export const SUBAGENT_PAGE_FAVICON_DATA_URI = subagentFavicons[1]

export function getSubagentFaviconDataUri(name?: string | null): string {
  const normalized = name?.trim().toLowerCase()
  if (!normalized || normalized === 'subagent') return SUBAGENT_PAGE_FAVICON_DATA_URI
  let hash = 0
  for (const char of normalized) hash = (Math.imul(hash, 31) + (char.codePointAt(0) ?? 0)) >>> 0
  return subagentFavicons[hash % subagentFavicons.length]
}

const CHAT_PAGE_STREAMING_FAVICON_SVG = createChatPageStreamingFaviconSvg(RADIUS_INTERNAL_PAGE_FAVICON_LIGHT_COLOR)
const CHAT_PAGE_STREAMING_DARK_FAVICON_SVG = createChatPageStreamingFaviconSvg(RADIUS_INTERNAL_PAGE_FAVICON_DARK_COLOR)
// Keep the slot clear until the selected agent's artwork is available.
const CHAT_PAGE_CONVERSATION_FAVICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24"/>'
const CHAT_PAGE_DONE_FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24"><circle cx="18.5" cy="5.5" r="4" fill="${CHAT_PAGE_REVIEW_DOT_COLOR}" stroke="${CHAT_PAGE_REVIEW_DOT_STROKE_COLOR}" stroke-width="2"/></svg>`

// Previous versions persisted these icons in tab snapshots.
const legacyChatFavicons = new Set(
  [RADIUS_INTERNAL_PAGE_FAVICON_LIGHT_COLOR, RADIUS_INTERNAL_PAGE_FAVICON_DARK_COLOR].flatMap(color => [
    encodeSvgDataUri(createChatPageConversationFaviconSvg(color)),
    encodeSvgDataUri(createChatPageDoneFaviconSvg(color)),
  ]),
)

export type BrowserTabFaviconStatus = 'streaming' | 'done'
export type BrowserTabFaviconTheme = 'light' | 'dark'

export const RADIUS_INTERNAL_PAGE_FAVICON_DATA_URI = `data:image/png;base64,${RADIUS_INTERNAL_PAGE_FAVICON_PNG_BASE64}`
export const RADIUS_INTERNAL_PAGE_DARK_FAVICON_DATA_URI = `data:image/png;base64,${RADIUS_INTERNAL_PAGE_DARK_FAVICON_PNG_BASE64}`

export const CHAT_PAGE_STREAMING_FAVICON_DATA_URI = encodeSvgDataUri(CHAT_PAGE_STREAMING_FAVICON_SVG)
export const CHAT_PAGE_STREAMING_DARK_FAVICON_DATA_URI = encodeSvgDataUri(CHAT_PAGE_STREAMING_DARK_FAVICON_SVG)

export const CHAT_PAGE_CONVERSATION_FAVICON_DATA_URI = encodeSvgDataUri(CHAT_PAGE_CONVERSATION_FAVICON_SVG)
export const CHAT_PAGE_CONVERSATION_DARK_FAVICON_DATA_URI = CHAT_PAGE_CONVERSATION_FAVICON_DATA_URI

export const CHAT_PAGE_DONE_FAVICON_DATA_URI = encodeSvgDataUri(CHAT_PAGE_DONE_FAVICON_SVG)
export const CHAT_PAGE_DONE_DARK_FAVICON_DATA_URI = CHAT_PAGE_DONE_FAVICON_DATA_URI

function normalizeFaviconTheme(theme?: BrowserTabFaviconTheme | null): BrowserTabFaviconTheme {
  return theme === 'dark' ? 'dark' : 'light'
}

export function getRadiusInternalPageFaviconDataUri(theme?: BrowserTabFaviconTheme | null): string {
  return normalizeFaviconTheme(theme) === 'dark'
    ? RADIUS_INTERNAL_PAGE_DARK_FAVICON_DATA_URI
    : RADIUS_INTERNAL_PAGE_FAVICON_DATA_URI
}

export function getChatPageStreamingFaviconDataUri(theme?: BrowserTabFaviconTheme | null): string {
  return normalizeFaviconTheme(theme) === 'dark'
    ? CHAT_PAGE_STREAMING_DARK_FAVICON_DATA_URI
    : CHAT_PAGE_STREAMING_FAVICON_DATA_URI
}

export function getChatPageConversationFaviconDataUri(theme?: BrowserTabFaviconTheme | null): string {
  return normalizeFaviconTheme(theme) === 'dark'
    ? CHAT_PAGE_CONVERSATION_DARK_FAVICON_DATA_URI
    : CHAT_PAGE_CONVERSATION_FAVICON_DATA_URI
}

export function getChatPageDoneFaviconDataUri(_color?: string | null, theme?: BrowserTabFaviconTheme | null): string {
  return normalizeFaviconTheme(theme) === 'dark'
    ? CHAT_PAGE_DONE_DARK_FAVICON_DATA_URI
    : CHAT_PAGE_DONE_FAVICON_DATA_URI
}

// A chat may paint before its runtime has been resolved.
export const CHAT_PAGE_FAVICON_DATA_URI = CHAT_PAGE_CONVERSATION_FAVICON_DATA_URI

const TERMINAL_PAGE_FAVICON_LIGHT_COLOR = '#24292f'

function createTerminalPageFaviconSvg(color: string): string {
  // Same rounded prompt as RadiusNativeOmniboxTerminalGlyph (the Command-T
  // action). A 3× coordinate grid preserves its thirds without rounding.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 60 60" fill="none" color="${color}" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><rect x="10" y="10" width="40" height="40" rx="8"/><path d="M20 25 25 30 20 35M32.5 35H40"/></svg>`
}

const TERMINAL_PAGE_FAVICON_SVG = createTerminalPageFaviconSvg(TERMINAL_PAGE_FAVICON_LIGHT_COLOR)
const TERMINAL_PAGE_DARK_FAVICON_SVG = createTerminalPageFaviconSvg(RADIUS_INTERNAL_PAGE_FAVICON_DARK_COLOR)

export const TERMINAL_PAGE_FAVICON_DATA_URI = encodeSvgDataUri(TERMINAL_PAGE_FAVICON_SVG)
export const TERMINAL_PAGE_DARK_FAVICON_DATA_URI = encodeSvgDataUri(TERMINAL_PAGE_DARK_FAVICON_SVG)

export function getTerminalPageFaviconDataUri(theme?: BrowserTabFaviconTheme | null): string {
  return normalizeFaviconTheme(theme) === 'dark'
    ? TERMINAL_PAGE_DARK_FAVICON_DATA_URI
    : TERMINAL_PAGE_FAVICON_DATA_URI
}

// Claude Code mark from @lobehub/icons (`ClaudeCode.Color`, claudecode-color.svg),
// inlined like the other tab favicons. The brand orange reads on both themes.
const CLAUDE_CODE_FAVICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none"><path clip-rule="evenodd" d="M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z" fill="#D97757" fill-rule="evenodd"/></svg>'

export const CLAUDE_CODE_TAB_FAVICON_DATA_URI = encodeSvgDataUri(CLAUDE_CODE_FAVICON_SVG)

// Tab favicon per known terminal CLI app (see shared/terminal/cli-apps.ts).
// Adding a provider means one descriptor there plus one entry here.
const TERMINAL_CLI_APP_FAVICON_DATA_URIS: Record<TerminalCliAppId, string> = {
  'claude-code': CLAUDE_CODE_TAB_FAVICON_DATA_URI,
}

export function getTerminalCliAppFaviconDataUri(
  cliAppId: TerminalCliAppId | null | undefined,
): string | null {
  return cliAppId ? TERMINAL_CLI_APP_FAVICON_DATA_URIS[cliAppId] ?? null : null
}

const PROJECT_SETTINGS_PAGE_FAVICON_LIGHT_COLOR = '#24292f'

function createProjectSettingsPageFaviconSvg(color: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" color="${color}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>`
}

const PROJECT_SETTINGS_PAGE_FAVICON_DATA_URI = encodeSvgDataUri(
  createProjectSettingsPageFaviconSvg(PROJECT_SETTINGS_PAGE_FAVICON_LIGHT_COLOR),
)
const PROJECT_SETTINGS_PAGE_DARK_FAVICON_DATA_URI = encodeSvgDataUri(
  createProjectSettingsPageFaviconSvg(RADIUS_INTERNAL_PAGE_FAVICON_DARK_COLOR),
)

export function getProjectSettingsPageFaviconDataUri(theme?: BrowserTabFaviconTheme | null): string {
  return normalizeFaviconTheme(theme) === 'dark'
    ? PROJECT_SETTINGS_PAGE_DARK_FAVICON_DATA_URI
    : PROJECT_SETTINGS_PAGE_FAVICON_DATA_URI
}

// This is used by React chrome to mark legacy dark artwork that should be
// inverted in dark contexts. Theme-specific white artwork intentionally does not
// match here, because they are already the final rendered color.
/**
 * True for any favicon Radius paints for its own chrome: the internal-page
 * logomark, the chat conversation/streaming/done indicators, the terminal and
 * diffs pages, and the CLI-app marks. These belong only to internal tabs; a
 * browser activity row targeting an external site must never render one.
 */
export function isRadiusChromeFavicon(favicon: string | null | undefined): boolean {
  const normalizedFavicon = favicon?.trim()
  if (!normalizedFavicon) return false
  return legacyChatFavicons.has(normalizedFavicon) || RADIUS_CHROME_FAVICON_DATA_URIS.has(normalizedFavicon) || isChatAppFavicon(normalizedFavicon)
}

function isObsoleteChatFavicon(icon: string | undefined): boolean {
  return icon === RADIUS_INTERNAL_PAGE_FAVICON_DATA_URI || icon === RADIUS_INTERNAL_PAGE_DARK_FAVICON_DATA_URI ||
    (icon !== undefined && legacyChatFavicons.has(icon))
}

export function isRadiusInternalPageFavicon(favicon: string | null | undefined): boolean {
  const normalizedFavicon = favicon?.trim()
  return normalizedFavicon === RADIUS_INTERNAL_PAGE_FAVICON_DATA_URI ||
    normalizedFavicon === CHAT_PAGE_STREAMING_FAVICON_DATA_URI
}

export const DIFFS_PAGE_FAVICON_DATA_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACQAAAAkCAYAAADhAJiYAAAACXBIWXMAAAPoAAAD6AG1e1JrAAABQklEQVR4nO2YsY3CMBiF3wgZIaNkhIzAJrDBlae4oTkluqRIMoFHYARKpBDJHQUURo5+R1bwcTmwERx+0pMby/+XZzcvQNBtigAsAXAA0oM3ABYvCxQD2HoCkRNvad5VaRi1JpSWa6WTOdYZC/K46WNXxKwredZXgvWVdOGs+64/d0VMEBpqZQPakNWGVMFkFhCtu6D2pSCohOapt3oh826RdVVtO8wF0OCu5JTSOPMq0E8Had19dftSTObOA5qjW6ECEPOREPP1qANQ/6CEmEP/CeiBkgHISUKnvJW+HYBOb5HQHL0n0PGrEU91Zc8GFB3zlvuEOeRN8xsQN5pqItZF7Cslda5cD60jNZrshVbksZeJAaqtXUEMzltOMGYvs9bqaLJJreoLXCuiPmbOea1ur6Vi1E3WtTk9Dx//DfC/dQYPvxW8Y+T3cAAAAABJRU5ErkJggg=='

export function getFilePageFaviconDataUri(path: string | null | undefined, theme?: BrowserTabFaviconTheme | null): string {
  return fileIconDataUri(path ?? '', normalizeFaviconTheme(theme))
}

function isDiffsPageProtocol(url: URL): boolean {
  return url.protocol === 'radius:'
}

function isDiffsPageUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false
  try {
    if (parseRadiusCoreSurfaceUrl(rawUrl)?.surfaceName === 'diffs') return true
    if (!mayHaveUrlScheme(rawUrl, 'radius')) return false
    const url = new URL(rawUrl)
    return isDiffsPageProtocol(url) && url.hostname === 'diffs'
  } catch {
    return false
  }
}

function isRadiusInternalPageUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false
  if (!mayHaveUrlScheme(rawUrl, 'radius') && !mayHaveUrlScheme(rawUrl, 'chrome')) return false
  try {
    const protocol = new URL(rawUrl).protocol
    return protocol === 'radius:' || protocol === 'chrome:'
  } catch {
    return false
  }
}

function normalizeFavicons(
  favicons: readonly unknown[] | undefined,
  fallback: unknown,
): string[] {
  if (Array.isArray(favicons)) {
    return favicons
      .filter((favicon): favicon is string => typeof favicon === 'string' && favicon.length > 0)
  }
  return typeof fallback === 'string' && fallback.length > 0 ? [fallback] : []
}

export function usesChatTabFavicon(url: string | undefined): boolean {
  return isChatPageUrl(url) || isNewtabUrl(url) || parseRadiusCoreSurfaceUrl(url)?.surfaceName === 'newtab'
}

export function getBrowserTabFaviconsForUrl(
  url: string | undefined,
  favicons: readonly unknown[] | undefined,
  fallback: unknown,
  status?: BrowserTabFaviconStatus | null,
  badgeColor?: string | null,
  faviconOverride?: string | null,
  theme?: BrowserTabFaviconTheme | null,
): string[] {
  const override = faviconOverride?.trim()
  if (override && !isObsoleteChatFavicon(override)) return [override]

  const subagent = parseSubagentPageUrl(url)
  if (subagent) return [getSubagentFaviconDataUri(subagent.threadId ? subagent.name : null)]

  if (usesChatTabFavicon(url)) {
    if (status === 'done') return [getChatPageDoneFaviconDataUri(badgeColor, theme)]
    return [getChatPageConversationFaviconDataUri(theme)]
  }
  if (override) return [override]

  if (isDiffsPageUrl(url)) {
    return [DIFFS_PAGE_FAVICON_DATA_URI]
  }

  const filePage = parseFileViewerPageUrl(url)
  if (filePage) {
    const pageFavicons = normalizeFavicons(favicons, fallback)
    const fileFavicon = pageFavicons.map(source => themedFileIconDataUri(source, normalizeFaviconTheme(theme))).find(Boolean)
    return [fileFavicon ?? getFilePageFaviconDataUri(filePage.filePath, theme)]
  }

  if (parseProjectSettingsPageUrl(url)) {
    return [getProjectSettingsPageFaviconDataUri(theme)]
  }

  if (isRadiusInternalPageUrl(url)) {
    return [getRadiusInternalPageFaviconDataUri(theme)]
  }

  return normalizeFavicons(favicons, fallback)
}

const RADIUS_CHROME_FAVICON_DATA_URIS: ReadonlySet<string> = new Set([
  ...subagentFavicons,
  RADIUS_INTERNAL_PAGE_FAVICON_DATA_URI,
  RADIUS_INTERNAL_PAGE_DARK_FAVICON_DATA_URI,
  CHAT_PAGE_STREAMING_FAVICON_DATA_URI,
  CHAT_PAGE_STREAMING_DARK_FAVICON_DATA_URI,
  CHAT_PAGE_CONVERSATION_FAVICON_DATA_URI,
  CHAT_PAGE_CONVERSATION_DARK_FAVICON_DATA_URI,
  CHAT_PAGE_DONE_FAVICON_DATA_URI,
  CHAT_PAGE_DONE_DARK_FAVICON_DATA_URI,
  TERMINAL_PAGE_FAVICON_DATA_URI,
  TERMINAL_PAGE_DARK_FAVICON_DATA_URI,
  CLAUDE_CODE_TAB_FAVICON_DATA_URI,
  DIFFS_PAGE_FAVICON_DATA_URI,
])
