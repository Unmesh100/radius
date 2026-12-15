import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import test from 'node:test'
import { SiteSearchStore } from '../../src/main/features/navigation/site-search-store'
import { siteDestination, validSearchTemplate } from '../../src/shared/navigation/site-search'

test('a fresh profile ships the site search shortcuts and alternate hostnames', () => {
  const iconDirectory = fileURLToPath(new URL('../../assets/settings/search-sites/', import.meta.url))
  const catalog = new SiteSearchStore(null).catalog(iconDirectory)
  for (const site of catalog.sites) assert.match(site.faviconDataUri ?? '', /^data:image\/png;base64,iVBOR/)
  assert.equal(catalog.space, true)
  assert.equal(catalog.sites.length, 30)
  for (const [keyword, expected] of Object.entries({
    ddg: 'DuckDuckGo', google: 'Google', wiki: 'Wikipedia', gmaps: 'Google Maps',
    images: 'Google Images', img: 'Google Images', tr: 'Google Translate',
    twitter: 'X', adev: 'Apple Developer', music: 'Apple Music',
    'youtu.be': 'YouTube', 'old.reddit.com': 'Reddit', 'chat.openai.com': 'ChatGPT',
  })) {
    assert.deepEqual(catalog.sites.filter(site => site.keywords.includes(keyword)).map(site => site.name), [expected])
  }
})

test('profile learns sites, remembers queries and persists alias and shortcut edits', t => {
  const dir = mkdtempSync(join(tmpdir(), 'site-search-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new SiteSearchStore(dir)
  const template = 'https://docs.example/find?q=%s'
  store.learn('https://docs.example', template, 'Team Docs', '#123456')
  const site = store.sites.find(site => site.name === 'Team Docs')!
  store.edit(site.id, site.name, 'docs', template, true)
  store.remember(site.id, 'C++ 日本語 & $1')
  store.setSpace(false)
  const catalog = new SiteSearchStore(dir).catalog()
  assert.equal(catalog.space, false)
  const row = catalog.sites.find(row => row.id === site.id)!
  assert.deepEqual(row.keywords, ['team docs', 'docs', 'docs.example'])
  assert.equal(row.color, '#123456')
  assert.equal(new URL(siteDestination(site, row.recent[0])).searchParams.get('q'), 'C++ 日本語 & $1')
  assert.equal(siteDestination(site, ''), 'https://docs.example/')
  store.edit(site.id, site.name, 'docs', template, false)
  store.learn('https://docs.example', template)
  assert.ok(!store.catalog().sites.some(row => row.id === site.id))
  store.remove(site.id)
  assert.ok(!new SiteSearchStore(dir).sites.some(row => row.id === site.id))
  assert.throws(() => store.remove('github.com'))
})

test('private sessions retain no query history or learned sites', () => {
  const store = new SiteSearchStore(null)
  const news = store.sites.find(site => site.alias === 'hn')!
  assert.equal(siteDestination(news, ''), 'https://news.ycombinator.com/')
  assert.equal(siteDestination(news, 'browser'), 'https://hn.algolia.com/?q=browser')
  store.learn('https://docs.example', 'https://docs.example/search?q=%s')
  store.remember('github.com', 'private')
  assert.ok(store.catalog().sites.every(s => s.recent.length === 0 && !s.keywords.includes('docs.example')))
})

test('templates require a fixed web destination and an unambiguous placeholder', () => {
  for (const url of ['https://%s.example/', 'file:///tmp/%s', 'https://a:b@example.org/?q=%s', 'https://example.org/', 'https://example.org/%s/%s']) {
    assert.throws(() => validSearchTemplate(url))
  }
})

test('visit discovers an advertised HTML GET search template', async t => {
  const { JSDOM } = await import('jsdom')
  const { watchSearchSite } = await import('../../src/main/features/navigation/site-search-discovery')
  const { siteSearchStore } = await import('../../src/main/features/navigation/site-search-store')
  const dir = mkdtempSync(join(tmpdir(), 'opensearch-'))
  const origin = 'https://docs.example'
  const dom = new JSDOM('<link rel="search" type="application/opensearchdescription+xml" href="/open.xml">', {
    url: origin, runScripts: 'outside-only',
  })
  t.after(() => { dom.window.close(); rmSync(dir, { recursive: true, force: true }) })
  dom.window.TextDecoder = TextDecoder
  dom.window.fetch = async () => {
    const response = new Response('<OpenSearchDescription><ShortName>Docs</ShortName>' +
      '<Url type="text/html" template="/search?lang={language}&amp;unused={count?}">' +
      '<Param name="q" value="{searchTerms}"/></Url></OpenSearchDescription>')
    Object.defineProperty(response, 'url', { value: origin + '/open.xml' })
    return response
  }
  let loaded!: () => void
  const page = {
    session: { storagePath: dir }, getURL: () => origin, isDestroyed: () => false, isLoadingMainFrame: () => true,
    on: (_: string, fn: () => void) => { loaded = fn },
    executeJavaScriptInIsolatedWorld: (_: number, scripts: { code: string }[]) => dom.window.eval(scripts[0].code),
  }
  watchSearchSite(page as unknown as import('electron').WebContents)
  loaded()
  await new Promise(resolve => setImmediate(resolve))
  const site = siteSearchStore(dir).sites.find(site => site.name === 'Docs')
  assert.ok(site)
  const result = new URL(siteDestination(site, 'two words'))
  assert.equal(result.origin, origin)
  assert.equal(result.searchParams.get('q'), 'two words')
  assert.ok(!result.searchParams.has('unused'))
})
