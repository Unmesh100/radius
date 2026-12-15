import type { WebContents } from 'electron'
import { siteSearchStore } from './site-search-store'

// Run under the page's origin and CSP. Only the advertised same-origin GET
// descriptor and its search template cross this boundary.
const discovery = `(async () => {
  const link = document.querySelector('link[rel~="search" i][type="application/opensearchdescription+xml" i]')
  if (!link || new URL(link.href).origin !== location.origin) return
  const response = await fetch(link.href, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(4000) })
  if (!response.ok || !response.body) return
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let xml = '', size = 0
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.length
    if (size > 65536) { await reader.cancel(); return }
    xml += decoder.decode(value, { stream: true })
  }
  const doc = new DOMParser().parseFromString(xml + decoder.decode(), 'application/xml')
  for (const item of doc.getElementsByTagNameNS('*', 'Url')) {
    if (item.getAttribute('type') !== 'text/html' || (item.getAttribute('method') || 'GET').toUpperCase() !== 'GET') continue
    let template = item.getAttribute('template') || ''
    for (const param of item.children) {
      if (param.localName !== 'Param') continue
      const name = param.getAttribute('name')
      const value = param.getAttribute('value')
      if (!name || !value) continue
      template += (template.includes('?') ? '&' : '?') + encodeURIComponent(name) + '=' +
        (value.startsWith('{') ? value : encodeURIComponent(value))
    }
    // Discard optional OpenSearch parameters that this client does not supply.
    template = template.replace(/[?&][^?&=#]+=[{][^{}]+[?][}](?=&|#|$)/g, match => match.startsWith('?') ? '?' : '').replace('?&', '?')
    template = template.replaceAll('{inputEncoding}', 'UTF-8').replaceAll('{outputEncoding}', 'UTF-8')
      .replaceAll('{language}', encodeURIComponent(navigator.language)).replace('{searchTerms}', '%s')
    if (!template.includes('%s') || /[{}]/.test(template)) continue
    return { template: new URL(template, response.url).href,
      name: doc.getElementsByTagNameNS('*', 'ShortName')[0]?.textContent || link.title,
      color: document.querySelector('meta[name="theme-color"]')?.content }
  }
})()`

const watched = new WeakSet<WebContents>()
export function watchSearchSite(page: WebContents) {
  if (watched.has(page) || !page.session.storagePath) return
  watched.add(page)
  const inspect = async () => {
    const url = page.getURL()
    if (!/^https?:\/\//i.test(url)) return
    const origin = new URL(url).origin
    const store = siteSearchStore(page.session.storagePath)
    if (store.sites.some(site => new URL(site.home).origin === origin)) return
    const result = await page.executeJavaScriptInIsolatedWorld(1001, [{ code: discovery }])
    if (typeof result?.template === 'string' && !page.isDestroyed() && page.getURL() === url) {
      store.learn(origin, result.template, result.name, result.color)
    }
  }
  const schedule = () => { void inspect().catch(() => {}) }
  page.on('did-finish-load', schedule)
  if (!page.isLoadingMainFrame()) schedule()
}
