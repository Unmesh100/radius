import type { OmnibarOverlaySuggestion } from '@shared/omnibar-overlay/contracts'
import { TAB_SEARCH_SUBACTION } from '@shared/actions/contracts'
import type { TabSearchPopoverShowResponse, TabSearchRecentlyClosedEntry } from '@shared/tab-search/contracts'
import type { TabSearchPopoverEntry } from '@shared/tab-search/contracts'
import type { OmniboxSubactions as RendererOmniboxSubactions } from './subactions'
import { orderedBrowserShellRecentlyClosedEntries, type BrowserShellRecentlyClosedTabsSnapshot } from '@shared/tabs/recently-closed'

/** Presentation projection only; opaque native captures never reach the picker. */
export function recentlyClosedSearchEntries(snapshot: BrowserShellRecentlyClosedTabsSnapshot): TabSearchRecentlyClosedEntry[] {
  const fallbackTitle = (raw: string) => {
    const url = raw.trim()
    try { return new URL(url).host || url } catch { return url }
  }
  return orderedBrowserShellRecentlyClosedEntries(snapshot).slice(0, 14).map(entry => {
    if (entry.type === 'tab') return { id: entry.id, type: entry.type, title: entry.entry.title?.trim() || fallbackTitle(entry.entry.url) || 'Untitled',
      url: entry.entry.url, tabCount: 1 }
    if (entry.type === 'tabGroup') return { id: entry.id, type: entry.type, title: entry.entry.title?.trim() || 'Tab Group',
      url: entry.entry.tabs[0]?.url ?? '', tabCount: entry.entry.tabs.length }
    const model = entry.entry.window
    return { id: entry.id, type: entry.type, title: 'Window',
      url: (model.tabs.find(tab => tab.id === model.activeTabId) ?? model.tabs[0])?.url ?? '', tabCount: model.tabs.length }
  })
}

export function tabSearchAction(promptId: string): OmnibarOverlaySuggestion {
  return { id: `${promptId}:command:tabs.search`, actionId: 'tabs.search', type: 'radius-command',
    title: 'Search Tabs', url: '', subaction: TAB_SEARCH_SUBACTION,
    actionKeywords: ['tabs', 'recently closed', 'history', 'bookmarks'], allowedToBeDefaultMatch: true }
}

// Match the former menu's compact groups; overflow stays inside the same bar.
const OPEN_LIMIT = 5
const RECENT_LIMIT = 6
export function createTabSearchSubactions(promptId: string, host: {
  readEntries: () => TabSearchPopoverEntry[]
  perform: (response: TabSearchPopoverShowResponse) => Promise<void>
  profileKey: () => string
  loadRecentlyClosed: () => Promise<TabSearchRecentlyClosedEntry[]>
  loadPageFavicon?: (url: string) => Promise<string | null>
  prepareFavicons?: () => Promise<void>
  footerActions?: { history: boolean; bookmarks: boolean }
}): RendererOmniboxSubactions {
  const profile = host.profileKey()
  let generation = 0
  let disposed = false
  let recent: Promise<TabSearchRecentlyClosedEntry[]> | undefined
  let favicons: Promise<void> | undefined
  let closed: TabSearchRecentlyClosedEntry[] = []
  const pageIcons = new Map<string, string | null>()
  let refresh: (() => void) | undefined
  let iconRefreshQueued = false
  const favicon = (entry: TabSearchPopoverEntry | TabSearchRecentlyClosedEntry) => {
    if (entry.faviconDataUri) return entry.faviconDataUri
    const url = entry.url
    if (!url || !host.loadPageFavicon || !/^https?:\/\//i.test(url)) return undefined
    if (pageIcons.has(url)) return pageIcons.get(url) ?? undefined

    pageIcons.set(url, null)
    void host.loadPageFavicon(url).then(image => {
      if (!image) return
      pageIcons.set(url, image)
      if (iconRefreshQueued) return
      iconRefreshQueued = true
      queueMicrotask(() => {
        iconRefreshQueued = false
        refresh?.()
      })
    }, () => { /* Keep the fallback for this page. */ })
    return undefined
  }
  const owned = new Map<string, TabSearchPopoverShowResponse>()
  const valid = () => {
    if (disposed) throw new Error('Search Tabs is disposed.')
    if (host.profileKey() !== profile) throw new Error('The profile changed. Reopen Search Tabs.')
  }
  return {
    dispose() { disposed = true; generation++; refresh = undefined; owned.clear() },
    async read(request, onUpdate) {
      const current = ++generation
      refresh = undefined
      owned.clear()
      valid()
      if (request.path[0] !== 'tabs' || request.path.length > 2
        || (request.path.length === 2 && !['open', 'recent'].includes(request.path[1]))) return []
      // Local tabs are usable immediately. Neither history IPC nor one slow
      // favicon may hold the entire picker hostage. Warm promises get one
      // microtask to settle; cold dependencies publish independently later.
      recent ??= host.loadRecentlyClosed().then(entries => {
        closed = entries; refresh?.(); return entries
      }, () => { closed = []; refresh?.(); return [] })
      favicons ??= (host.prepareFavicons?.() ?? Promise.resolve()).then(
        () => { refresh?.() }, () => { /* Keep fallback icons on failure. */ })
      await Promise.resolve()
      if (current !== generation) return []
      valid()
      const build = (): OmnibarOverlaySuggestion[] => {
        owned.clear()
        const query = request.query.trim().toLocaleLowerCase()
        const matches = (entry: { title: string; url?: string }) =>
          !query || `${entry.title}\n${entry.url ?? ''}`.toLocaleLowerCase().includes(query)
        const rows: OmnibarOverlaySuggestion[] = []
        const add = (key: string, title: string, response: TabSearchPopoverShowResponse,
          extras: Partial<OmnibarOverlaySuggestion> = {}) => {
          const id = `${promptId}:tab-search:${request.revision}:${key}`
          owned.set(id, response)
          rows.push({ id, actionId: `tabs.search.${key.split(':')[0]}`, type: 'radius-command',
            title, url: '', allowedToBeDefaultMatch: true, ...extras })
        }
        const overflow = (id: 'open' | 'recent', title: string, label: string) => rows.push({
          id: `${promptId}:tab-search:${id}:more`, actionId: 'tabs.search.more', type: 'radius-command',
          title, url: '', affordance: '›', allowedToBeDefaultMatch: true,
          subaction: { id, label, placeholder: `Search ${label.toLowerCase()}…` },
        })
        const group = (title: string, build: () => void) => {
          const start = rows.length
          build()
          if (rows[start]) rows[start].sectionTitle = title
        }
        if (request.path[1] !== 'recent') group('Open Tabs', () => {
          const tabs = host.readEntries().filter(matches)
          const expanded = !!query || request.path[1] === 'open'
          for (const tab of tabs.slice(0, expanded ? undefined : OPEN_LIMIT)) add(`select:${tab.tabId}`, tab.title,
            { action: 'select', tabId: tab.tabId }, { tabId: tab.tabId, faviconDataUri: favicon(tab) })
          if (!expanded && tabs.length > OPEN_LIMIT) overflow('open', 'Show All', 'Open Tabs')
        })
        if (request.path[1] !== 'open') group('Recently Closed', () => {
          const entries = closed.filter(matches)
          const expanded = !!query || request.path[1] === 'recent'
          for (const entry of entries.slice(0, expanded ? undefined : RECENT_LIMIT)) {
            const title = entry.type === 'tab' || !entry.tabCount ? entry.title : `${entry.title} (${entry.tabCount} tabs)`
            add(`restore-${entry.type}:${entry.id}`, title,
              { action: 'restore-recently-closed', tabId: null, recentlyClosedEntryId: entry.id, recentlyClosedEntryType: entry.type },
              { faviconDataUri: entry.type === 'tab' ? favicon(entry) : entry.faviconDataUri ?? undefined })
          }
          if (!expanded && entries.length > RECENT_LIMIT) overflow('recent', 'Show More', 'Recently Closed')
        })
        if (!rows.length) rows.push({ id: `${promptId}:tab-search:empty`, title: query ? 'No matching tabs' : 'No tabs',
          url: '', type: 'radius-subaction-status', allowedToBeDefaultMatch: false, actionDisabledReason: 'No results' })
        if (request.path.length === 1) {
          // An empty heading is a separator, retaining the old menu's footer.
          if (host.footerActions?.history !== false) add('history', 'History', { action: 'open-history', tabId: null }, { sectionTitle: '' })
          if (host.footerActions?.bookmarks !== false) add('bookmarks', 'Bookmarks', { action: 'open-bookmarks', tabId: null },
            host.footerActions?.history === false ? { sectionTitle: '' } : {})
        }
        return rows
      }
      refresh = () => {
        if (current !== generation || host.profileKey() !== profile || !onUpdate) return
        onUpdate(build())
      }
      return build()
    },
    async perform(row) {
      valid()
      const response = owned.get(row.id)
      if (!response || row.subaction) throw new Error('This tab result is no longer available.')
      generation++
      refresh = undefined
      owned.clear()
      if (response.action === 'select' && !host.readEntries().some(tab => tab.tabId === response.tabId)) {
        throw new Error('This tab is no longer open.')
      }
      await host.perform(response)
    },
  }
}

/** Keep each provider's result ownership separate, including across late replies. */
export function combineOmniboxSubactions(files: RendererOmniboxSubactions, tabs: RendererOmniboxSubactions): RendererOmniboxSubactions {
  let generation = 0
  const owned = new Map<string, RendererOmniboxSubactions>()
  return {
    dispose() { generation++; owned.clear(); files.dispose?.(); tabs.dispose?.() },
    async read(request, onUpdate) {
      const current = ++generation
      owned.clear()
      const provider = request.path[0] === 'tabs' ? tabs : files
      let latest: OmnibarOverlaySuggestion[] | undefined
      const own = (rows: OmnibarOverlaySuggestion[]) => {
        owned.clear()
        for (const row of rows) owned.set(row.id, provider)
      }
      const rows = await provider.read(request, rows => {
        if (current !== generation) return
        latest = rows
        own(rows)
        onUpdate?.(rows)
      })
      if (current !== generation) return []
      own(latest ?? rows)
      return latest ?? rows
    },
    async perform(row) {
      const provider = owned.get(row.id)
      if (!provider) throw new Error('This result is no longer available.')
      generation++
      owned.clear()
      await provider.perform(row)
    },
  }
}
