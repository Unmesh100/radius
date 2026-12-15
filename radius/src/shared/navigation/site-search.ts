export interface SearchSite {
  id: string
  name: string
  alias: string
  template: string
  home: string
  color: string
  enabled: boolean
}

export interface AddressFieldSite {
  id: string
  name: string
  minimumPrefixLength?: number
  faviconDataUri?: string
  keywords: string[]
  color: string
  recent: string[]
}

const language = new Intl.Locale(Intl.DateTimeFormat().resolvedOptions().locale).language
const entries = [
  ['YouTube', 'yt', 'www.youtube.com', '/results?search_query=%s', '#FF0033'],
  ['Google', '', 'google.com', 'https://www.google.com/search?q=%s', '#4285F4'],
  ['ChatGPT', 'gpt', 'chatgpt.com', '/?q=%s', '#10A37F'],
  ['Claude', '', 'claude.ai', '/new?q=%s', '#D97757'],
  ['Perplexity', 'pplx', 'www.perplexity.ai', '/search?q=%s', '#20808D'],
  ['GitHub', 'gh', 'github.com', '/search?q=%s', '#8250DF'],
  ['Wikipedia', 'wiki', 'en.wikipedia.org', '/w/index.php?search=%s', '#72777D'],
  ['Google Maps', 'maps', 'maps.google.com', 'https://www.google.com/maps/search/%s', '#1A73E8'],
  ['Google Images', 'images', 'images.google.com', 'https://www.google.com/search?tbm=isch&q=%s', '#4285F4'],
  ['Google Translate', 'translate', 'translate.google.com', '/?sl=auto&tl=' + language + '&text=%s&op=translate', '#1A73E8'],
  ['Gmail', '', 'mail.google.com', '/mail/u/0/#search/%s', '#EA4335'],
  ['Google Drive', 'drive', 'drive.google.com', '/drive/search?q=%s', '#1FA463'],
  ['Reddit', '', 'www.reddit.com', '/search/?q=%s', '#FF4500'],
  ['X', 'twitter', 'x.com', '/search?q=%s', '#000000'],
  ['LinkedIn', '', 'www.linkedin.com', '/search/results/all/?keywords=%s', '#0A66C2'],
  ['Stack Overflow', 'so', 'stackoverflow.com', '/search?q=%s', '#F48024'],
  ['MDN', '', 'developer.mozilla.org', '/search?q=%s', '#1B1B1B'],
  ['npm', '', 'www.npmjs.com', '/search?q=%s', '#CB3837'],
  ['Apple Developer', 'adev', 'developer.apple.com', '/search/?q=%s', '#0071E3'],
  ['Hacker News', 'hn', 'news.ycombinator.com', 'https://hn.algolia.com/?q=%s', '#FF6600'],
  ['Product Hunt', 'ph', 'www.producthunt.com', '/search?q=%s', '#DA552F'],
  ['Amazon', '', 'www.amazon.com', '/s?k=%s', '#FF9900'],
  ['Spotify', '', 'open.spotify.com', '/search/%s', '#1DB954'],
  ['Apple Music', 'music', 'music.apple.com', '/search?term=%s', '#FA2D48'],
  ['Twitch', '', 'www.twitch.tv', '/search?term=%s', '#9146FF'],
  ['Netflix', '', 'www.netflix.com', '/search?q=%s', '#E50914'],
  ['IMDb', '', 'www.imdb.com', '/find/?q=%s', '#F5C518'],
  ['Pinterest', '', 'www.pinterest.com', '/search/pins/?q=%s', '#E60023'],
  ['Dribbble', '', 'dribbble.com', '/search/%s', '#EA4C89'],
  ['DuckDuckGo', 'ddg', 'duckduckgo.com', '/?q=%s', '#DE5833'],
]

export const builtInSites: SearchSite[] = entries.map(([name, alias, id, path, color]) => {
  // Keep the Wikipedia provider ID stable when the Mac's language changes.
  const host = id === 'en.wikipedia.org' ? language + '.wikipedia.org' : id
  const home = 'https://' + host + '/'
  return { id, name, alias, color, enabled: true, home, template: new URL(path, home).href }
})

const alternateKeywords: Record<string, string[]> = {
  'www.youtube.com': ['m.youtube.com', 'youtu.be'],
  'chatgpt.com': ['chat.openai.com'],
  'en.wikipedia.org': ['wikipedia.org'],
  'maps.google.com': ['gmaps'],
  'images.google.com': ['img'],
  'translate.google.com': ['tr'],
  'www.reddit.com': ['old.reddit.com'],
  'x.com': ['twitter.com'],
  'news.ycombinator.com': ['hn.algolia.com'],
  'open.spotify.com': ['spotify.com'],
}

export function siteKeywords(site: SearchSite): string[] {
  const host = new URL(site.home).hostname.replace(/^www\./, '')
  return [...new Set([site.name, site.alias, host, ...(alternateKeywords[site.id] ?? [])]
    .filter(Boolean).map(key => key.toLowerCase()))]
}

export function validSearchTemplate(template: string): URL {
  if (typeof template !== 'string' || template.length > 4096 || template.split('%s').length !== 2) {
    throw Error('Enter a search address containing one %s in place of the query.')
  }
  let url: URL
  try { url = new URL(template) } catch { throw Error('Enter a valid web search address.') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.origin !== new URL(template.replace('%s', 'search')).origin) throw Error('Enter a web search address.')
  return url
}

export function siteDestination(site: SearchSite, query: string): string {
  return query.trim() ? site.template.replace('%s', () => encodeURIComponent(query.trim())) : site.home
}
