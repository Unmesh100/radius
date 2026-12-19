import test from 'node:test'
import assert from 'node:assert/strict'

import {
  classifyNavigationInput,
  extractSearchTermsFromUrl,
  getSearchProviderById,
  searchProviderFromNativeEnginesInfo,
} from '../../src/shared/navigation/intent.ts'
import { isValidAddressBarUrl, normalizeAddressBarInput } from '../../src/shared/navigation/omnibox/url.ts'

test('built-in native search engine keywords map back to stable Radius provider ids', () => {
  assert.equal(getSearchProviderById('google.com')?.id, 'google')
  assert.equal(getSearchProviderById('www.google.com')?.id, 'google')
  assert.equal(getSearchProviderById('duckduckgo.com')?.id, 'duckduckgo')
  assert.equal(getSearchProviderById('bing.com')?.id, 'bing')
})

test('native engine snapshots prefer the selected default engine over stale rows', () => {
  assert.deepEqual(
    searchProviderFromNativeEnginesInfo({
      defaults: [
        {
          displayName: 'Seznam',
          keyword: 'search.seznam.cz',
          url: 'https://search.seznam.cz/?q=%s',
        },
        {
          displayName: 'Google',
          keyword: 'google.com',
          url: 'https://www.google.com/search?q=%s',
          default: true,
        },
      ],
    }),
    {
      id: 'google',
      name: 'Google',
      searchUrlTemplate: 'https://www.google.com/search?q={searchTerms}',
    },
  )
})

test('native engine snapshots fall back to active default entries when defaults are stale', () => {
  assert.deepEqual(
    searchProviderFromNativeEnginesInfo({
      defaults: [{
        displayName: 'Seznam',
        keyword: 'search.seznam.cz',
        url: 'https://search.seznam.cz/?q=%s',
      }],
      actives: [{
        displayName: 'Google',
        keyword: 'google.com',
        url: 'https://www.google.com/search?q=%s',
        default: true,
      }],
    }),
    {
      id: 'google',
      name: 'Google',
      searchUrlTemplate: 'https://www.google.com/search?q={searchTerms}',
    },
  )
})

test('native engine snapshots never treat starter-pack keywords as web search defaults', () => {
  assert.deepEqual(
    searchProviderFromNativeEnginesInfo({
      defaults: [
        {
          displayName: 'Bookmarks',
          keyword: '@bookmarks',
          url: 'chrome://bookmarks/?q=%s',
          default: true,
          canBeDefault: true,
          isStarterPack: true,
          starterPackId: 1,
        },
        {
          displayName: 'Perplexity',
          keyword: 'perplexity.ai',
          url: 'https://www.perplexity.ai/?q=%s',
        },
      ],
      actives: [{
        displayName: 'DuckDuckGo',
        keyword: 'duckduckgo.com',
        url: 'https://duckduckgo.com/?q=%s',
        default: true,
      }],
    }),
    {
      id: 'duckduckgo',
      name: 'DuckDuckGo',
      searchUrlTemplate: 'https://duckduckgo.com/?q={searchTerms}',
    },
  )
})

test('search result urls expose the original search terms for history suggestions', () => {
  assert.equal(
    extractSearchTermsFromUrl('https://www.google.com/search?q=what+is+the+weather+in+sf'),
    'what is the weather in sf',
  )
  assert.equal(
    extractSearchTermsFromUrl('https://www.bing.com/search?q=swift+animation+library'),
    'swift animation library',
  )
  assert.equal(
    extractSearchTermsFromUrl('https://example.com/search?q=not-a-configured-provider'),
    null,
  )
})

test('Radius aliases for unsafe Chrome commands are treated as search input', () => {
  const intent = classifyNavigationInput('radius://crash')
  assert.equal(intent.direct, false)
  assert.equal(intent.reason, 'unsafe-chrome-command')
})

test('host:port input is a hostname, not a scheme', () => {
  const bare = classifyNavigationInput('example.com:8080')
  assert.equal(bare.reason, 'hostname')
  assert.equal(bare.url, 'https://example.com:8080')
  assert.equal(bare.direct, true)

  const withPath = classifyNavigationInput('example.com:8080/path?q=1')
  assert.equal(withPath.reason, 'hostname')
  assert.equal(withPath.url, 'https://example.com:8080/path?q=1')
  assert.equal(withPath.direct, true)
})

test('an IPv4 address is a destination, not a search, and goes to http', () => {
  for (const input of [
    '127.0.0.1',
    '192.168.1.1',
    '192.168.1.10',
    '127.0.0.1:8080',
    '10.0.0.1/admin',
    '10.0.0.1:3000/path?q=1#top',
    '0.0.0.0',
    '255.255.255.255',
    '10.0.0.1:65535',
  ]) {
    const intent = classifyNavigationInput(input)
    assert.equal(intent.reason, 'hostname', input)
    assert.equal(intent.url, `http://${input}`)
    assert.equal(intent.direct, true)
  }
})

test('numbers that are not an IPv4 address are still searched', () => {
  for (const input of ['1.5', '1.2.3', '1.2.3.4.5', '256.1.1.1', '192.168.099.1', '010.0.0.1', '10.0.0.1:99999', '192.168.1.1 router login']) {
    assert.equal(classifyNavigationInput(input).reason, 'search', input)
  }
})

test('the hostname fallback does not turn decimals and version numbers into IP addresses', () => {
  const searchProvider = getSearchProviderById('duckduckgo')
  for (const input of ['3.14', '1.2.34', '3.14?q=pi', '192.168.010.10', '010.0.0.12:8080/path']) {
    assert.equal(classifyNavigationInput(input).reason, 'search', input)
    assert.equal(
      normalizeAddressBarInput(input, isValidAddressBarUrl, { searchProvider }),
      `https://duckduckgo.com/?q=${encodeURIComponent(input)}`,
      input,
    )
  }
  assert.equal(normalizeAddressBarInput('3.14.example.com'), 'https://3.14.example.com')
  assert.equal(normalizeAddressBarInput('https://3.14'), 'https://3.14')
})

test('localhost and *.localhost go to http, with or without a port', () => {
  for (const input of [
    'localhost',
    'localhost/',
    'localhost:3000',
    'localhost:3000/path?q=1#top',
    'LOCALHOST:8080',
    'app.localhost:5173',
  ]) {
    const intent = classifyNavigationInput(input)
    assert.equal(intent.reason, 'hostname', input)
    assert.equal(intent.url, `http://${input}`)
    assert.equal(intent.direct, true)
  }
})

test('look-alikes of localhost are not local addresses', () => {
  assert.equal(classifyNavigationInput('localhost.com').url, 'https://localhost.com')
  assert.equal(classifyNavigationInput('localhostfoo').reason, 'search')
  assert.notEqual(classifyNavigationInput('mylocalhost:3000').url, 'http://mylocalhost:3000')
})

test('a port above 65535 is searched instead of opening an invalid address', () => {
  for (const input of [
    'localhost:99999',
    'example.com:99999',
    '10.0.0.10:99999',
    'localhost:100000',
    'example.com:100000',
    '10.0.0.1:100000',
  ]) {
    const intent = classifyNavigationInput(input)
    assert.equal(intent.reason, 'search', input)
    assert.equal(intent.direct, false, input)
  }
  assert.equal(classifyNavigationInput('example.com:65535').url, 'https://example.com:65535')
})

test('real schemes are not mistaken for host:port input', () => {
  for (const input of [
    'mailto:a@b.com',
    'tel:5551234',
    'https://example.com:8080',
  ]) {
    const intent = classifyNavigationInput(input)
    assert.equal(intent.reason, 'explicit-scheme')
    assert.equal(intent.url, input)
  }
})

test('text that starts with a word and a colon is searched, not opened as a scheme', () => {
  for (const input of [
    'TypeError: Cannot read properties of undefined',
    'error: failed to push some refs',
    'note: buy milk',
    're: meeting notes',
    'c++: vectors',
  ]) {
    const intent = classifyNavigationInput(input)
    assert.equal(intent.reason, 'search', input)
    assert.equal(intent.direct, false, input)
    const target = normalizeAddressBarInput(input, isValidAddressBarUrl)
    assert.equal(target, intent.url, input)
    assert.ok(target.startsWith('https://www.google.com/search?'), `${input} -> ${target}`)
  }
})

test('URLs whose scheme allows spaces still open as typed', () => {
  for (const input of [
    'file:///Users/me/My Documents/notes.html',
    'data:text/html,<h1>hello world</h1>',
    'javascript:alert("hi there")',
    'mailto:a@b.com?subject=hello there',
    'https://example.com/a b',
  ]) {
    const intent = classifyNavigationInput(input)
    assert.equal(intent.reason, 'explicit-scheme', input)
    assert.equal(intent.url, input)
  }
  // Without spaces, any scheme still opens: an app link is not a search.
  assert.equal(classifyNavigationInput('vscode://file/tmp/a.ts').reason, 'explicit-scheme')
  assert.equal(classifyNavigationInput('slack://open').reason, 'explicit-scheme')
})

test('the submitted address for an invalid port is the search, not the typed text', () => {
  for (const input of ['localhost:99999', 'example.com:99999', 'localhost:100000', 'example.com:100000', '10.0.0.10:99999']) {
    const target = normalizeAddressBarInput(input, isValidAddressBarUrl)
    assert.equal(target, classifyNavigationInput(input).url, input)
    assert.ok(target.startsWith('https://www.google.com/search?'), `${input} -> ${target}`)
  }
  // Valid inputs still resolve as before.
  assert.equal(normalizeAddressBarInput('localhost:3000', isValidAddressBarUrl), 'http://localhost:3000')
  assert.equal(normalizeAddressBarInput('example.com:8080', isValidAddressBarUrl), 'https://example.com:8080')
  assert.equal(normalizeAddressBarInput('mailto:a@b.com', isValidAddressBarUrl), 'mailto:a@b.com')
  assert.equal(normalizeAddressBarInput('about:blank', isValidAddressBarUrl), 'about:blank')
})
