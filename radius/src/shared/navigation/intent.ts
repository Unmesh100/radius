export type NavigationIntentReason =
  | 'empty'
  | 'explicit-scheme'
  | 'hostname'
  | 'unsafe-chrome-command'
  | 'search'

export interface NavigationIntent {
  readonly input: string
  readonly url: string
  readonly direct: boolean
  readonly reason: NavigationIntentReason
}

export interface SearchProvider {
  readonly id: string
  readonly name: string
  readonly searchUrlTemplate: string
}

export interface NativeSearchEngineEntry {
  readonly modelIndex?: number
  readonly id?: number
  readonly name?: string
  readonly displayName?: string
  readonly keyword?: string
  readonly url?: string
  readonly default?: boolean
  readonly canBeDefault?: boolean
  readonly isStarterPack?: boolean
  readonly starterPackId?: number
  readonly isOmniboxExtension?: boolean
}

export interface NativeSearchEnginesInfo {
  readonly defaults?: readonly NativeSearchEngineEntry[]
  readonly actives?: readonly NativeSearchEngineEntry[]
  readonly others?: readonly NativeSearchEngineEntry[]
  readonly extensions?: readonly NativeSearchEngineEntry[]
}

export interface NavigationIntentOptions {
  readonly searchProvider?: Partial<SearchProvider> | null
}

export const DEFAULT_SEARCH_PROVIDER: SearchProvider = {
  id: 'google',
  name: 'Google',
  searchUrlTemplate: 'https://www.google.com/search?q={searchTerms}',
}

export const BUILT_IN_SEARCH_PROVIDERS: readonly SearchProvider[] = [
  DEFAULT_SEARCH_PROVIDER,
  {
    id: 'duckduckgo',
    name: 'DuckDuckGo',
    searchUrlTemplate: 'https://duckduckgo.com/?q={searchTerms}',
  },
  {
    id: 'bing',
    name: 'Bing',
    searchUrlTemplate: 'https://www.bing.com/search?q={searchTerms}',
  },
]

export function getSearchProviderById(id: string | null | undefined): SearchProvider | null {
  const normalizedId = id?.trim().toLowerCase()
  if (!normalizedId) return null
  const alias = {
    'google.com': 'google',
    'www.google.com': 'google',
    'duckduckgo.com': 'duckduckgo',
    'www.duckduckgo.com': 'duckduckgo',
    'bing.com': 'bing',
    'www.bing.com': 'bing',
  }[normalizedId] ?? normalizedId
  return BUILT_IN_SEARCH_PROVIDERS.find((provider) => provider.id === alias) ?? null
}

export function getNextBuiltInSearchProvider(
  provider: Partial<SearchProvider> | null | undefined,
): SearchProvider {
  const current = normalizeSearchProvider(provider)
  const currentIndex = BUILT_IN_SEARCH_PROVIDERS.findIndex((entry) => entry.id === current.id)
  const nextIndex = currentIndex >= 0
    ? (currentIndex + 1) % BUILT_IN_SEARCH_PROVIDERS.length
    : 0
  return BUILT_IN_SEARCH_PROVIDERS[nextIndex]
}

export function normalizeSearchProvider(
  provider: Partial<SearchProvider> | null | undefined,
): SearchProvider {
  const id = provider?.id?.trim() || DEFAULT_SEARCH_PROVIDER.id
  const name = provider?.name?.trim() || DEFAULT_SEARCH_PROVIDER.name
  const searchUrlTemplate = provider?.searchUrlTemplate?.trim() ||
    DEFAULT_SEARCH_PROVIDER.searchUrlTemplate
  return { id, name, searchUrlTemplate }
}

export function searchUrlToProviderTemplate(url: string | null | undefined): string {
  const template = url?.trim()
  if (!template) return DEFAULT_SEARCH_PROVIDER.searchUrlTemplate
  return template.replaceAll('%s', '{searchTerms}')
}

export function searchProviderFromNativeEngine(
  engine: NativeSearchEngineEntry | null | undefined,
  fallback: Partial<SearchProvider> | null | undefined = DEFAULT_SEARCH_PROVIDER,
): SearchProvider {
  if (!engine) return normalizeSearchProvider(fallback)
  const builtIn = getSearchProviderById(engine.keyword) ??
    getBuiltInSearchProviderForSearchUrl(engine.url)
  if (builtIn) return builtIn
  const name = engine.displayName?.trim() || engine.name?.trim() || engine.keyword?.trim()
  const id = engine.keyword?.trim() || String(engine.modelIndex ?? engine.id ?? '')
  return normalizeSearchProvider({
    id,
    name,
    searchUrlTemplate: searchUrlToProviderTemplate(engine.url),
  })
}

function nativeSearchEngineCanBeDefault(
  engine: NativeSearchEngineEntry | null | undefined,
): engine is NativeSearchEngineEntry {
  if (!engine) return false
  if (engine.canBeDefault === false) return false
  if (engine.isStarterPack === true) return false
  if ((engine.starterPackId ?? 0) !== 0) return false
  if (engine.isOmniboxExtension === true) return false
  const keyword = engine.keyword?.trim()
  if (keyword?.startsWith('@')) return false
  return Boolean(engine.url?.trim())
}

export function searchProviderFromNativeEnginesInfo(
  info: NativeSearchEnginesInfo | null | undefined,
  fallback: Partial<SearchProvider> | null | undefined = DEFAULT_SEARCH_PROVIDER,
): SearchProvider {
  const defaults = (Array.isArray(info?.defaults) ? info.defaults : [])
    .filter(nativeSearchEngineCanBeDefault)
  const actives = (Array.isArray(info?.actives) ? info.actives : [])
    .filter(nativeSearchEngineCanBeDefault)
  const selected =
    defaults.find((engine) => engine?.default) ??
    actives.find((engine) => engine?.default) ??
    defaults[0] ??
    actives[0] ??
    null
  return searchProviderFromNativeEngine(selected, fallback)
}

export function resolveProfileSearchProvider(
  profile: { searchProvider?: Partial<SearchProvider> | null } | null | undefined,
): SearchProvider {
  return normalizeSearchProvider(profile?.searchProvider)
}

export function buildSearchUrl(
  query: string,
  provider: Partial<SearchProvider> | null | undefined = DEFAULT_SEARCH_PROVIDER,
): string {
  const encodedQuery = encodeURIComponent(query)
  const template = normalizeSearchProvider(provider).searchUrlTemplate
  if (template.includes('{searchTerms}')) {
    return template.replaceAll('{searchTerms}', encodedQuery)
  }
  const separator = template.includes('?') ? '&' : '?'
  return `${template}${separator}q=${encodedQuery}`
}

export function getBuiltInSearchProviderForSearchUrl(
  url: string | null | undefined,
): SearchProvider | null {
  if (!url) return null
  try {
    return builtInSearchProviderForParsedUrl(new URL(url))
  } catch {
    return null
  }
}

function builtInSearchProviderForParsedUrl(parsed: URL): SearchProvider | null {
  const host = parsed.hostname.toLowerCase()
  const path = parsed.pathname.replace(/\/+$/, '') || '/'
  if ((host === 'www.google.com' || host === 'google.com') && path === '/search') {
    return getSearchProviderById('google') ?? null
  }
  if ((host === 'duckduckgo.com' || host === 'www.duckduckgo.com') && path === '/') {
    return getSearchProviderById('duckduckgo') ?? null
  }
  if ((host === 'www.bing.com' || host === 'bing.com') && path === '/search') {
    return getSearchProviderById('bing') ?? null
  }
  return null
}

export function extractSearchTermsFromUrl(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    if (builtInSearchProviderForParsedUrl(parsed)) {
      const query = parsed.searchParams.get('q')?.trim()
      return query || null
    }
  } catch {
    return null
  }
  return null
}

export function buildFallbackSearchUrlForFailedSearch(
  failedUrl: string | null | undefined,
  provider: Partial<SearchProvider> | null | undefined = DEFAULT_SEARCH_PROVIDER,
): string | null {
  const searchTerms = extractSearchTermsFromUrl(failedUrl)
  if (!searchTerms) return null
  const current = getBuiltInSearchProviderForSearchUrl(failedUrl) ??
    normalizeSearchProvider(provider)
  const fallback = getNextBuiltInSearchProvider(current)
  if (
    fallback.id === current.id &&
    fallback.searchUrlTemplate === current.searchUrlTemplate
  ) {
    return null
  }
  return buildSearchUrl(searchTerms, fallback)
}

// Schemes whose URLs can hold spaces as typed: a local path, a data: URL, a
// bookmarklet, a mail subject.
const SCHEMES_OPENED_WITH_SPACES = new Set([
  'about', 'blob', 'chrome', 'chrome-extension', 'data', 'file', 'ftp', 'http', 'https',
  'javascript', 'mailto', 'radius', 'view-source',
])

/**
 * `TypeError: x is undefined` or `note: buy milk` is a search, not a URL with a
 * `typeerror:` scheme: as in Chrome, any other scheme opens only without spaces.
 */
export function hasExplicitScheme(input: string): boolean {
  const scheme = /^([a-z][a-z\d+\-.]*):/i.exec(input)?.[1]
  if (!scheme) return false
  return !/\s/.test(input) || SCHEMES_OPENED_WITH_SPACES.has(scheme.toLowerCase())
}

/**
 * `host:port` input: a numeric port of any length, so the URL parser (not this
 * pattern) decides whether the port is valid. `example.com:8080` is a host, not
 * an `example.com:` scheme.
 */
export function looksLikeHostWithPort(input: string): boolean {
  return /^[^\s/:?#]+:\d+(?=[/?#]|$)/.test(input)
}

function isHostWithPort(input: string): boolean {
  return looksLikeHostWithPort(input) && hasDottedHost(input)
}

function hasIpv4Host(input: string): boolean {
  if (/\s/.test(input)) return false
  const match = /^((?:\d{1,3}\.){3}\d{1,3})(?::\d+)?(?=[/?#]|$)/.exec(input)
  if (!match) return false
  const host = match[1]
  // A part with a leading zero is read as octal by the URL parser (`099` is
  // invalid, `010` is 8), so only plain decimal parts count as an address.
  if (!host.split('.').every((octet) => /^(?:0|[1-9]\d{0,2})$/.test(octet) && Number(octet) <= 255)) {
    return false
  }
  // The URL must open as typed: a port above 65535 makes it invalid.
  try {
    return new URL(`http://${input}`).hostname === host
  } catch {
    return false
  }
}

// `localhost` and `*.localhost` (Chrome resolves both to this machine), with an
// optional port. Without this, `localhost:3000` reads as a `localhost:` scheme.
function isLocalhostInput(input: string): boolean {
  return !/\s/.test(input) && /^(?:[a-z\d-]+\.)*localhost(?::\d+)?(?=[/?#]|$)/i.test(input)
}

function hasDottedHost(input: string): boolean {
  if (/\s/.test(input)) return false

  const host = input.split(/[/:?#]/, 1)[0]
  // Only hasIpv4Host should accept dotted numbers. The URL parser also
  // accepts shorthand like `3.14` and silently turns it into `3.0.0.14`.
  if (/^[\d.]+$/.test(host)) return false

  const segments = host.split('.')
  const tld = segments[segments.length - 1] ?? ''
  return segments.length > 1 && tld.length > 1
}

function isUnsafeChromeCommandUrl(rawUrl: string): boolean {
  const value = rawUrl.trim().toLowerCase()
  const chromeCommand = value.startsWith('radius://')
    ? `chrome://${value.slice('radius://'.length)}`
    : value
  if (!chromeCommand.startsWith('chrome://')) return false
  return chromeCommand === 'chrome://crash' ||
    chromeCommand === 'chrome://hang' ||
    chromeCommand === 'chrome://kill' ||
    chromeCommand === 'chrome://quit' ||
    chromeCommand === 'chrome://restart' ||
    chromeCommand.startsWith('chrome://crash/') ||
    chromeCommand.startsWith('chrome://hang/')
}

export function classifyNavigationInput(
  raw: string,
  options: NavigationIntentOptions = {},
): NavigationIntent {
  const input = raw.trim()
  if (!input) {
    return {
      input,
      url: 'https://www.google.com',
      direct: false,
      reason: 'empty',
    }
  }

  if (isUnsafeChromeCommandUrl(input)) {
    return {
      input,
      url: buildSearchUrl(input, options.searchProvider),
      direct: false,
      reason: 'unsafe-chrome-command',
    }
  }

  // Local dev servers serve plain http, as in Chrome. A port above 65535
  // cannot open, so that input is searched instead.
  if (isLocalhostInput(input)) {
    const url = `http://${input}`
    if (URL.canParse(url)) {
      return {
        input,
        url,
        direct: true,
        reason: 'hostname',
      }
    }
    return {
      input,
      url: buildSearchUrl(input, options.searchProvider),
      direct: false,
      reason: 'search',
    }
  }

  if (hasExplicitScheme(input) && !isHostWithPort(input)) {
    return {
      input,
      url: input,
      direct: true,
      reason: 'explicit-scheme',
    }
  }

  // Routers and local servers rarely have a certificate for their address, so
  // an address goes to http, as it does in Chrome.
  if (hasIpv4Host(input)) {
    return {
      input,
      url: `http://${input}`,
      direct: true,
      reason: 'hostname',
    }
  }

  // Only a destination that can open: `example.com:99999` has no valid port.
  if (hasDottedHost(input) && URL.canParse(`https://${input}`)) {
    return {
      input,
      url: `https://${input}`,
      direct: true,
      reason: 'hostname',
    }
  }

  return {
    input,
    url: buildSearchUrl(input, options.searchProvider),
    direct: false,
    reason: 'search',
  }
}

export function isDirectNavigationInput(
  raw: string,
  options: NavigationIntentOptions = {},
): boolean {
  return classifyNavigationInput(raw, options).direct
}
