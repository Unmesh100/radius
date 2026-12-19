import {
  classifyNavigationInput,
  hasExplicitScheme,
  looksLikeHostWithPort,
  type NavigationIntentOptions,
} from '../intent.ts'

export type UrlSegments = {
  scheme?: string
  host?: string
  port?: string
  path?: string
  query?: string
  hash?: string
}

export type UrlSegment = {
  type: 'scheme' | 'host' | 'port' | 'path' | 'query' | 'hash'
  value: string
}

export function decodeUrlDisplayPart(value: string): string {
  try {
    return decodeURI(value)
  } catch {
    return value
  }
}

export function formatUrlPathForDisplay(
  path?: string,
  options: { showRootSlash?: boolean } = {},
): string {
  const decodedPath = path ? decodeUrlDisplayPart(path) : ''
  if (!decodedPath) return ''
  if (decodedPath === '/') return options.showRootSlash ? '/' : ''

  const hasLeadingSlash = decodedPath.startsWith('/')
  const hasTrailingSlash = decodedPath.endsWith('/') && decodedPath.length > 1
  const pathParts = decodedPath.split('/').filter(Boolean)
  if (pathParts.length === 0) return hasLeadingSlash ? '/' : decodedPath

  const displayPath = pathParts.join(' / ')
  return `${hasLeadingSlash ? ' / ' : ''}${displayPath}${hasTrailingSlash ? '/' : ''}`
}

export function formatAddressBarFriendlyPathTail(
  label?: string | null,
  options: { trailingSlash?: boolean } = {},
): string {
  const normalized = label?.trim().replace(/^\/+|\/+$/g, '')
  return normalized ? ` / ${normalized}${options.trailingSlash ? '/' : ''}` : ''
}

export function formatAddressBarHost(host?: string, scheme?: string): string {
  if (!host) return ''
  const isWebScheme = scheme === 'http://' || scheme === 'https://' || !scheme
  return isWebScheme && host.startsWith('www.') ? host.slice(4) : host
}

export function formatStandardUrlTailForDisplay(
  segments: Pick<UrlSegments, 'path' | 'query' | 'hash'>,
): string {
  return decodeUrlDisplayPart(`${segments.path ?? ''}${segments.query ?? ''}${segments.hash ?? ''}`)
}

export function isLocalAddressBarHost(host?: string): boolean {
  const normalized = host?.trim().toLowerCase().replace(/^\[(.*)\]$/, '$1')
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '0.0.0.0' ||
    normalized === '::1' ||
    Boolean(normalized?.endsWith('.localhost'))
  )
}

export type AddressBarUrlDisplayParts = {
  scheme?: string
  host: string
  port: string
  tail: string
  showScheme: boolean
}

export function getAddressBarUrlDisplayParts(
  segments: UrlSegments,
  options: { isHovered?: boolean } = {},
): AddressBarUrlDisplayParts {
  const isLocalHost = isLocalAddressBarHost(segments.host)
  const showUrlDetails = isLocalHost || Boolean(options.isHovered)
  const showScheme = Boolean(
    segments.scheme &&
      (isLocalHost || (segments.scheme !== 'http://' && segments.scheme !== 'https://')),
  )
  const host = formatAddressBarHost(segments.host, segments.scheme)

  if (!showUrlDetails) {
    return {
      scheme: segments.scheme,
      host,
      port: '',
      tail: '',
      showScheme,
    }
  }

  const pathDisplay = formatUrlPathForDisplay(segments.path, {
    showRootSlash: Boolean(options.isHovered),
  })
  const queryDisplay = segments.query ? decodeUrlDisplayPart(segments.query) : ''
  const hashDisplay = segments.hash ? decodeUrlDisplayPart(segments.hash) : ''
  const breadcrumbUrlTail = `${pathDisplay}${queryDisplay}${hashDisplay}`
  const standardUrlTail = formatStandardUrlTailForDisplay(segments)

  return {
    scheme: segments.scheme,
    host,
    port: segments.port ?? '',
    tail: options.isHovered || (isLocalHost && segments.port)
      ? standardUrlTail
      : breadcrumbUrlTail,
    showScheme,
  }
}

export function parseUrlSegments(raw: string): UrlSegments {
  const trimmed = raw.trim()
  if (!trimmed || trimmed === 'about:blank') {
    return {}
  }

  try {
    const parsed = new URL(trimmed)
    const afterOrigin = trimmed.slice(parsed.origin.length)
    const hasVisibleRootPath =
      parsed.pathname === '/' && (afterOrigin.startsWith('/') || Boolean(parsed.search || parsed.hash))
    return {
      scheme: parsed.protocol ? parsed.protocol.replace(/:$/, '') + '://' : undefined,
      host: parsed.hostname || undefined,
      port: parsed.port ? ':' + parsed.port : undefined,
      path: parsed.pathname !== '/' || hasVisibleRootPath ? parsed.pathname : undefined,
      query: parsed.search || undefined,
      hash: parsed.hash || undefined,
    }
  } catch {
    return { host: trimmed }
  }
}

export function isValidAddressBarUrl(input: string): boolean {
  const trimmed = input.trim()
  if (!trimmed) return false

  const intent = classifyNavigationInput(trimmed)
  if (!intent.direct) return false

  if (intent.reason === 'explicit-scheme') return URL.canParse(trimmed)

  return intent.reason === 'hostname'
}

export function normalizeAddressBarInput(
  input: string,
  validate: (s: string) => boolean = isValidAddressBarUrl,
  options: NavigationIntentOptions = {},
): string {
  const trimmed = input.trim()
  const intent = classifyNavigationInput(trimmed, options)
  if (!trimmed || intent.direct || intent.reason === 'unsafe-chrome-command') return intent.url

  // A scheme the classifier did not open is passed through as typed, but
  // `example.com:99999` is a host with an invalid port, not a scheme: it stays
  // the search the classifier chose.
  if (hasExplicitScheme(trimmed) && !looksLikeHostWithPort(trimmed)) {
    return trimmed
  }

  if (validate(trimmed)) {
    return `https://${trimmed}`
  }

  return intent.url
}

export function parseGoogleSearchUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url)
    if (parsed.hostname === 'www.google.com' && parsed.pathname === '/search') {
      return parsed.searchParams.get('q') ?? undefined
    }
  } catch {
    // not a valid URL
  }
  return undefined
}

export function isBlankUrl(url: string): boolean {
  return !url || url === '' || url === 'about:blank'
}
