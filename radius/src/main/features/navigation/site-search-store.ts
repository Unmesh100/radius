import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { builtInSites, siteKeywords, validSearchTemplate, type SearchSite } from '@shared/navigation/site-search'

const bundledIconCache = new Map<string, string>()
function bundledIcon(directory: string, siteId: string): string | undefined {
  const path = join(directory, siteId + '.png')
  const cached = bundledIconCache.get(path)
  if (cached) return cached
  try {
    const icon = 'data:image/png;base64,' + readFileSync(path).toString('base64')
    bundledIconCache.set(path, icon)
    return icon
  } catch {
    return undefined
  }
}

interface State {
  space: boolean
  overrides: Record<string, SearchSite>
  recent: Record<string, string[]>
}
export class SiteSearchStore {
  private state: State
  private readonly file: string | null
  constructor(directory: string | null) {
    this.file = directory && join(directory, 'Radius Site Search.json')
    this.state = { space: true, overrides: {}, recent: {} }
    if (!this.file || !existsSync(this.file)) return
    const contents = readFileSync(this.file, 'utf8')
    try {
      const saved = JSON.parse(contents) as State
      if (typeof saved.space !== 'boolean' || !saved.overrides || !saved.recent) throw Error('Invalid search catalog')
      for (const site of Object.values(saved.overrides)) {
        validSearchTemplate(site.template)
        if (!['http:', 'https:'].includes(new URL(site.home).protocol) ||
            typeof site.name !== 'string' || typeof site.alias !== 'string' || typeof site.id !== 'string' ||
            typeof site.color !== 'string' || typeof site.enabled !== 'boolean') throw Error('Invalid search site')
      }
      if (!Object.values(saved.recent).every(list => Array.isArray(list) && list.every(q => typeof q === 'string'))) {
        throw Error('Invalid recent searches')
      }
      this.state = saved
    } catch {
      // Keep the original available for recovery and let the field open normally.
      renameSync(this.file, this.file + '.' + randomUUID() + '.invalid')
    }
  }
  get sites(): SearchSite[] {
    return [...new Map([...builtInSites, ...Object.values(this.state.overrides)].map(site => [site.id, site])).values()]
  }
  get space() { return this.state.space }
  catalog(iconDirectory?: string, cachedFavicon?: (url: string) => string | undefined) {
    return { space: this.space, sites: this.sites.filter(site => site.enabled).map(site => {
      const bundled = builtInSites.some(builtin => builtin.id === site.id)
      const icon = bundled && iconDirectory ? bundledIcon(iconDirectory, site.id) : undefined
      return {
        minimumPrefixLength: bundled ? 2 : 3,
        faviconDataUri: icon ?? cachedFavicon?.(site.home),
        id: site.id, name: site.name, keywords: siteKeywords(site), color: site.color, recent: this.state.recent[site.id] ?? [],
      }
    }) }
  }
  private save(next: State) {
    if (this.file) {
      const tmp = this.file + '.tmp'
      writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 })
      renameSync(tmp, this.file)
    }
    this.state = next
  }
  setSpace(space: boolean) {
    if (typeof space !== 'boolean') throw Error('Choose a site search shortcut.')
    this.save({ ...this.state, space })
  }
  edit(id: string | undefined, name: string, alias: string, template: string, enabled: boolean) {
    name = name.trim()
    alias = alias.trim().toLowerCase()
    template = template.trim()
    if (typeof enabled !== 'boolean' || !name || name.length > 100 || (alias && !/^[\p{L}\p{N}._-]{1,64}$/u.test(alias))) throw Error('Enter a name and a single-word alias.')
    const url = validSearchTemplate(template)
    const old = id ? this.sites.find(site => site.id === id) : undefined
    if (id && !old) throw Error('This search site no longer exists.')
    const site = { id: old?.id ?? randomUUID(), name, alias, template, enabled, home: old?.template === template ? old.home : url.origin + '/', color: old?.color ?? '#4e85cf' }
    const owned = new Set(this.sites.filter(other => other.id !== site.id).flatMap(other => siteKeywords(other)))
    if (owned.has(name.toLowerCase()) || (alias && owned.has(alias))) throw Error('That name or alias belongs to another search site.')
    this.save({ ...this.state, overrides: { ...this.state.overrides, [site.id]: site } })
  }
  learn(origin: string, template: string, title?: string, tone?: string) {
    if (!this.file || this.sites.length >= 500) return
    const url = validSearchTemplate(template)
    if (url.origin !== origin || this.sites.some(site => new URL(site.home).origin === origin)) return
    const titleKey = typeof title === 'string' ? title.trim().slice(0, 64) : ''
    const keys = new Set(this.sites.flatMap(siteKeywords))
    const name = titleKey && !keys.has(titleKey.toLowerCase()) && /^[\p{L}\p{N} ._-]+$/u.test(titleKey) ? titleKey : url.hostname
    const color = typeof tone === 'string' && /^#[\da-f]{6}$/i.test(tone) ? tone : '#4e85cf'
    const site = { id: randomUUID(), name, alias: '', template, home: origin + '/', color, enabled: true }
    this.save({ ...this.state, overrides: { ...this.state.overrides, [site.id]: site } })
  }
  remove(id: string) {
    if (builtInSites.some(site => site.id === id)) throw Error('Built-in sites can be turned off.')
    const overrides = { ...this.state.overrides }
    const recent = { ...this.state.recent }
    delete overrides[id]
    delete recent[id]
    this.save({ ...this.state, overrides, recent })
  }
  remember(id: string, query: string) {
    if (!this.file || !query || query.length > 512) return
    const recent = [query, ...(this.state.recent[id] ?? []).filter(value => value !== query)].slice(0, 8)
    this.save({ ...this.state, recent: { ...this.state.recent, [id]: recent } })
  }
}
const stores = new Map<string, SiteSearchStore>()
export function siteSearchStore(directory: string | null) {
  if (!directory) return new SiteSearchStore(null)
  let store = stores.get(directory)
  if (!store) { store = new SiteSearchStore(directory); stores.set(directory, store) }
  return store
}
