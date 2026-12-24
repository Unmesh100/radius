/**
 * In-memory LRU for content-fetch results — port of Dia's
 * `ContentFetchCache`. The cache key is `partition|urlTransformHash|conversionStrategy`
 * so cross-profile leaks are impossible (Phase 0 contract).
 *
 * `RefreshMode.fetchOnce` enforces a single read by deleting the entry
 * after the first `get`; a second hit throws
 * `contentAccessedMoreThanOnceWithRefreshModeNone` to mirror Dia.
 *
 * SQLite persistence lives in `content-fetch-cache-store.ts`; this
 * in-memory layer feeds it on `set` and seeds itself from it on boot.
 */

import {
  ContentFetchError,
  type ConversionStrategy,
  type FetchedContent,
  type RefreshMode,
} from '../../../shared/content-fetch/content-fetch-models.ts'
import { tabContextDebugLog } from './debug-log.ts'
import { emitCacheHit, emitCacheMiss, emitTelemetry } from './telemetry.ts'

export interface CacheKey {
  partition: string
  urlTransformHash: string
  conversionStrategy: ConversionStrategy
  /** Options that change how a page read is rendered (style, extractor). */
  extractionKey?: string
}

export interface CacheEntry {
  key: CacheKey
  content: FetchedContent
  refreshMode: RefreshMode
  /** Has this been read at least once? Drives fetchOnce enforcement. */
  reads: number
  insertedAt: number
}

export function serializeCacheKey(key: CacheKey): string {
  const base = `${key.partition || 'default'}|${key.urlTransformHash}|${key.conversionStrategy}`
  return key.extractionKey ? `${base}|${key.extractionKey}` : base
}

export interface CacheOptions {
  /** Max entries before evicting LRU. Default 256. */
  capacity?: number
  /** Optional sink invoked on every `set`; used by the SQLite store. */
  persist?: (entry: CacheEntry) => void
  /** Optional source invoked on cache miss; used to rehydrate from disk. */
  hydrate?: (key: CacheKey) => CacheEntry | undefined
}

export class ContentFetchCache {
  private map = new Map<string, CacheEntry>()
  private capacity: number
  private persist?: (entry: CacheEntry) => void
  private hydrate?: (key: CacheKey) => CacheEntry | undefined

  constructor(options: CacheOptions = {}) {
    this.capacity = options.capacity ?? 256
    this.persist = options.persist
    this.hydrate = options.hydrate
  }

  size(): number {
    return this.map.size
  }

  set(key: CacheKey, content: FetchedContent, refreshMode: RefreshMode = 'refreshPeriodically'): void {
    const serial = serializeCacheKey(key)
    const entry: CacheEntry = { key, content, refreshMode, reads: 0, insertedAt: Date.now() }
    if (this.map.has(serial)) this.map.delete(serial)
    this.map.set(serial, entry)
    while (this.map.size > this.capacity) {
      const oldestKey = this.map.keys().next().value
      if (!oldestKey) break
      tabContextDebugLog('[CACHE] evict LRU', oldestKey)
      this.map.delete(oldestKey)
    }
    this.persist?.(entry)
  }

  get(key: CacheKey): FetchedContent | undefined {
    const serial = serializeCacheKey(key)
    let entry = this.map.get(serial)
    if (!entry && this.hydrate) {
      entry = this.hydrate(key)
      if (entry) {
        this.map.set(serial, entry)
        tabContextDebugLog('[CACHE] hydrated', serial)
      }
    }
    if (!entry) {
      tabContextDebugLog('[CACHE] miss', serial)
      emitCacheMiss({ partition: key.partition, urlTransformHash: key.urlTransformHash, conversionStrategy: key.conversionStrategy })
      return undefined
    }
    if (entry.refreshMode === 'fetchOnce' && entry.reads >= 1) {
      this.map.delete(serial)
      emitTelemetry({
        name: 'inspector.tab-context.error.contentAccessedMoreThanOnceWithRefreshModeNone',
        attributes: { partition: key.partition, urlTransformHash: key.urlTransformHash },
      })
      throw new ContentFetchError(
        'contentAccessedMoreThanOnceWithRefreshModeNone',
        'fetchOnce entry was already read',
        { key },
      )
    }
    if (Date.now() > entry.content.prefetchExpiry) {
      tabContextDebugLog('[CACHE] expired', serial)
      this.map.delete(serial)
      emitCacheMiss({ partition: key.partition, urlTransformHash: key.urlTransformHash, reason: 'expired' })
      return undefined
    }
    entry.reads += 1
    // Refresh LRU order.
    this.map.delete(serial)
    this.map.set(serial, entry)
    tabContextDebugLog('[CACHE] hit', serial, 'reads=', entry.reads)
    emitCacheHit({ partition: key.partition, urlTransformHash: key.urlTransformHash, reads: entry.reads })
    return entry.content
  }

  invalidate(key: CacheKey): void {
    this.map.delete(serializeCacheKey(key))
  }

  clear(): void {
    this.map.clear()
  }

  snapshot(): CacheEntry[] {
    return Array.from(this.map.values())
  }
}

let singleton: ContentFetchCache | null = null

export function getContentFetchCache(): ContentFetchCache {
  if (!singleton) singleton = new ContentFetchCache()
  return singleton
}

export function setContentFetchCache(next: ContentFetchCache): void {
  singleton = next
}

export function resetContentFetchCache(): void {
  singleton = null
}

/**
 * Page reads kept so a prefetch, and each chat turn after it, can reuse one
 * read of a page that has not changed. Deliberately separate from the
 * singleton above: that one can be mirrored to disk, and the text of the
 * pages a user attaches should not be.
 */
let tabReadCache: ContentFetchCache | null = null

export function getTabReadCache(): ContentFetchCache {
  if (!tabReadCache) tabReadCache = new ContentFetchCache({ capacity: 48 })
  return tabReadCache
}

export function resetTabReadCache(): void {
  tabReadCache = null
}
