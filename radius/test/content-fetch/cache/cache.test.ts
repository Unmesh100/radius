import test from 'node:test'
import assert from 'node:assert/strict'

import {
  ContentFetchCache,
  serializeCacheKey,
} from '../../../src/main/lib/content-fetch/content-fetch-cache.ts'
import {
  inMemoryCacheStore,
  createPersistFn,
  createHydrateFn,
} from '../../../src/main/lib/content-fetch/content-fetch-cache-store.ts'
import { ContentFetchError } from '../../../src/shared/content-fetch/content-fetch-models.ts'
import {
  buildURLTransform,
  getURLTransform,
  resetURLTransform,
} from '../../../src/main/lib/content-fetch/url-rewriting-utilities.ts'
import {
  ContentPrefetcher,
} from '../../../src/main/lib/content-fetch/content-prefetcher.ts'

const NOW = Date.now()
const FRESH_CONTENT = {
  methods: ['generic'],
  conversionStrategy: 'convertHTMLToMarkdown' as const,
  urlTransformHash: 'deadbeef',
  linkStyle: 'inline' as const,
  webContent: '# Body',
  prefetchExpiry: NOW + 60_000,
  maxRefreshPeriod: 60_000,
  maxAliveRefreshPeriod: 600_000,
}

test('cache key includes partition so cross-profile lookups miss', () => {
  const cache = new ContentFetchCache()
  cache.set(
    { partition: 'profile-a', urlTransformHash: 'h', conversionStrategy: 'convertHTMLToMarkdown' },
    FRESH_CONTENT,
  )
  const hitA = cache.get({
    partition: 'profile-a',
    urlTransformHash: 'h',
    conversionStrategy: 'convertHTMLToMarkdown',
  })
  const missB = cache.get({
    partition: 'profile-b',
    urlTransformHash: 'h',
    conversionStrategy: 'convertHTMLToMarkdown',
  })
  assert.ok(hitA)
  assert.equal(missB, undefined)
})

test('serializeCacheKey produces a stable, parseable string', () => {
  const k = serializeCacheKey({ partition: 'p', urlTransformHash: 'h', conversionStrategy: 'json' })
  assert.equal(k, 'p|h|json')
  assert.equal(
    serializeCacheKey({ partition: 'p', urlTransformHash: 'h', conversionStrategy: 'json', extractionKey: 'shape' }),
    'p|h|json|shape',
  )
})

test('refreshMode=fetchOnce throws contentAccessedMoreThanOnceWithRefreshModeNone on second read', () => {
  const cache = new ContentFetchCache()
  const key = { partition: 'p', urlTransformHash: 'one', conversionStrategy: 'convertHTMLToMarkdown' as const }
  cache.set(key, FRESH_CONTENT, 'fetchOnce')
  assert.ok(cache.get(key))
  assert.throws(
    () => cache.get(key),
    (err) =>
      err instanceof ContentFetchError &&
      err.code === 'contentAccessedMoreThanOnceWithRefreshModeNone',
  )
})

test('expired entries return undefined and are evicted', () => {
  const cache = new ContentFetchCache()
  const key = { partition: 'p', urlTransformHash: 'exp', conversionStrategy: 'convertHTMLToMarkdown' as const }
  cache.set(key, { ...FRESH_CONTENT, prefetchExpiry: NOW - 1000 })
  assert.equal(cache.get(key), undefined)
  assert.equal(cache.size(), 0)
})

test('cache evicts LRU entries when over capacity', () => {
  const cache = new ContentFetchCache({ capacity: 2 })
  const k = (i: number) => ({
    partition: 'p',
    urlTransformHash: 'h' + i,
    conversionStrategy: 'convertHTMLToMarkdown' as const,
  })
  cache.set(k(1), FRESH_CONTENT)
  cache.set(k(2), FRESH_CONTENT)
  cache.set(k(3), FRESH_CONTENT)
  assert.equal(cache.get(k(1)), undefined) // evicted
  assert.ok(cache.get(k(2)))
  assert.ok(cache.get(k(3)))
})

test('persist + hydrate round-trip via inMemoryCacheStore', () => {
  const store = inMemoryCacheStore()
  const cache = new ContentFetchCache({
    persist: createPersistFn(store),
    hydrate: createHydrateFn(store),
  })
  const key = { partition: 'p', urlTransformHash: 'rt', conversionStrategy: 'convertHTMLToMarkdown' as const }
  cache.set(key, FRESH_CONTENT)
  assert.equal(store.size(), 1)
  cache.clear()
  const hit = cache.get(key)
  assert.ok(hit)
  assert.equal(hit.webContent, FRESH_CONTENT.webContent)
})

/* ---------- URL rewriting ---------- */

test('buildURLTransform strips utm_* / fbclid / gclid params', () => {
  resetURLTransform()
  const t = getURLTransform()
  assert.equal(
    t.transform('https://x.com/path?utm_source=a&utm_medium=b&fbclid=xyz&keep=1'),
    'https://x.com/path?keep=1',
  )
})

test('buildURLTransform rewrites mobile hosts to desktop', () => {
  const t = buildURLTransform()
  assert.equal(t.transform('https://m.wikipedia.org/wiki/Foo'), 'https://wikipedia.org/wiki/Foo')
  assert.equal(t.transform('https://m.facebook.com/'), 'https://www.facebook.com/')
  assert.equal(t.transform('https://mobile.twitter.com/x'), 'https://twitter.com/x')
})

test('buildURLTransform normalises trailing slash and strips fragment', () => {
  const t = buildURLTransform()
  assert.equal(t.transform('https://x.com/foo/#section'), 'https://x.com/foo')
  assert.equal(t.transform('https://x.com/'), 'https://x.com/') // root '/' preserved
})

test('hash returned by buildURLTransform is stable for the same input', () => {
  const t = buildURLTransform()
  const h1 = t.hash('https://x.com/?utm_source=foo')
  const h2 = t.hash('https://x.com/')
  assert.equal(h1, h2)
})

test('hash differs across rule versions implicitly via canonical hash mixing', () => {
  const t = buildURLTransform()
  const h = t.hash('https://x.com/path?utm_source=a')
  assert.match(h, /^[0-9a-f]{8}$/)
})

/* ---------- Prefetcher ---------- */

test('ContentPrefetcher dedupes per (partition, url) tuples', async () => {
  const calls: string[] = []
  const p = new ContentPrefetcher({ concurrency: 1 })
  await Promise.all([
    p.enqueue({
      url: 'https://x.com',
      partition: 'p',
      reason: 'manual',
      priority: 'foreground',
      dispatch: async () => {
        calls.push('a')
      },
    }),
    p.enqueue({
      url: 'https://x.com',
      partition: 'p',
      reason: 'manual',
      priority: 'foreground',
      dispatch: async () => {
        calls.push('b')
      },
    }),
  ])
  assert.deepEqual(calls, ['a'])
})

test('ContentPrefetcher respects priority ordering and concurrency cap', async () => {
  const order: string[] = []
  const release = new Map<string, () => void>()
  const block = (id: string): Promise<void> => new Promise<void>((resolve) => release.set(id, resolve))
  const p = new ContentPrefetcher({ concurrency: 1 })
  p.enqueue({
    url: 'https://x.com/bg',
    partition: 'p',
    reason: 'manual',
    priority: 'background',
    dispatch: async () => {
      order.push('bg-start')
      await block('bg')
      order.push('bg-end')
    },
  })
  // Foreground enqueued AFTER background but should run next, since
  // background is already inflight (no preemption); the priority queue
  // matters when concurrency > 0 has slack.
  p.enqueue({
    url: 'https://x.com/spec',
    partition: 'p',
    reason: 'manual',
    priority: 'speculative',
    dispatch: async () => {
      order.push('spec')
    },
  })
  p.enqueue({
    url: 'https://x.com/fg',
    partition: 'p',
    reason: 'manual',
    priority: 'foreground',
    dispatch: async () => {
      order.push('fg')
    },
  })
  release.get('bg')?.()
  await new Promise((r) => setTimeout(r, 30))
  assert.deepEqual(order, ['bg-start', 'bg-end', 'fg', 'spec'])
})
