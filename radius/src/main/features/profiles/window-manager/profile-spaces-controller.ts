import type { BeginSpaceOperation, SpaceOperation, SpaceOperationAttributes } from '@main/lib/observability/space-lifecycle'
import { BrowserSurfaceRegistry, type BrowserSurface } from './browser-surface-registry'

/** A logical browser surface retains one live tab runtime per Space.
 * Multiple Spaces may use the same Profile/cookie partition.
 * No tabs are copied, reparented, closed or reconstructed when switching.
 * Separate logical surfaces never steal each other's Space windows. */
export interface ProfileSpaceWindow { id: number; isDestroyed(): boolean }

/** Bound simultaneous shell/native-page startup, not the number of ready Spaces. */
export const SPACE_PREPARATION_CONCURRENCY = 6

export class ProfileSpaceSwitchCancelledError extends Error {
  constructor(options?: ErrorOptions) { super('The Space switch was cancelled.', options); this.name = 'ProfileSpaceSwitchCancelledError' }
}

/** A Space page that has not started its browser shell (sign-in or first-run
 * screens come first) is not a failed Space. The host prepares the collection
 * again when the page reports readiness. */
export class ProfileSpaceReadinessDeferredError extends Error {
  constructor(options?: ErrorOptions) { super('The Space sidebar did not finish opening. Try again.', options); this.name = 'ProfileSpaceReadinessDeferredError' }
}

export interface ProfileSpacesHost<W extends ProfileSpaceWindow> {
  beginOperation?: BeginSpaceOperation
  spaceId(window: W): string | null
  hasSpace(spaceId: string): boolean
  create(spaceId: string, source: W): W
  ready(window: W): Promise<void>
  present(source: W, target: W): Promise<void>
  selected(spaceId: string): void
  diagnostic?: (phase: string, window: W, source?: W) => void
  /** Catalog membership is independent of runtime readiness. */
  collection?: {
    /** A cold tab handoff must finish before unrelated runtimes start. */
    canPrepare?(source: W): boolean
    ids(): readonly string[]
    create(spaceId: string, source: W): W
    discard(window: W): void
    claimed?(window: W): void
    changed(): void
    /** Schedule background catalog reconciliation after foreground work. */
    schedule?(work: () => void): () => void
  }
  prewarm?: {
    candidates(source: W): readonly string[]
    create(spaceId: string, source: W): W
    discard(window: W): void
    /** Return a cancellation callback. This is idle work, never input delay. */
    schedule(work: () => void): () => void
    claimed?(window: W): void
  }
}

type Surface<W extends ProfileSpaceWindow> = {
  identity: BrowserSurface<W>
  windows: Map<string, W>
  generation: number
  presentation: Promise<void> | null
  presentingTarget: W | null
  requestedSpaceId: string | null
  cancelPrewarm?: () => void
  prewarmed: Set<W>
  published: Set<string>
  preparing?: { promise: Promise<void>; cancel(): void }
  publicationPending?: boolean
}

export class ProfileSpacesController<W extends ProfileSpaceWindow> {
  private readonly surfaces = new Map<number, Surface<W>>()
  private readonly readiness = new Map<number, Promise<void>>()
  private readonly pageRevisions = new Map<number, number>()

  constructor(private readonly host: ProfileSpacesHost<W>,
    private readonly identities = new BrowserSurfaceRegistry<W>()) {}

  private async observe<T>(operation: SpaceOperation, source: W,
    work: (attributes: SpaceOperationAttributes) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const diagnostic = this.host.beginOperation?.(operation, { sourceWindowId: source.id })
    const attributes: SpaceOperationAttributes = {}
    try {
      const result = await work(attributes)
      diagnostic?.finish('succeeded', attributes)
      return result
    } catch (error) {
      diagnostic?.finish(signal?.aborted || error instanceof ProfileSpaceSwitchCancelledError ? 'cancelled'
        : error instanceof ProfileSpaceReadinessDeferredError ? 'deferred' : 'failed', attributes)
      throw error
    }
  }

  /** Read-only surface identity, including hidden transfer targets on non-stable hosts. */
  sharesSurface(source: W, target: W): boolean {
    if (source.isDestroyed() || target.isDestroyed()) return false
    if (source.id === target.id) return true
    const surface = this.surfaces.get(source.id)
    return Boolean(surface && this.surfaces.get(target.id) === surface)
  }

  private surfaceFor(source: W, sourceSpace: string): Surface<W> {
    let surface = this.surfaces.get(source.id)
    if (!surface) {
      surface = { identity: this.identities.ensure(source), windows: new Map([[sourceSpace, source]]), generation: 0,
        presentation: null, presentingTarget: null, requestedSpaceId: null, prewarmed: new Set(), published: new Set() }
      this.surfaces.set(source.id, surface)
    }
    return surface
  }

  private ready(window: W): Promise<void> {
    let pending = this.readiness.get(window.id)
    if (!pending) {
      pending = Promise.resolve().then(() => this.host.ready(window)).catch(error => {
        // Readiness adapters can reject with their original error on teardown.
        // Preserve cancellation through every operation sharing this wait.
        if (window.isDestroyed()) throw new ProfileSpaceSwitchCancelledError({ cause: error })
        throw error
      })
      this.readiness.set(window.id, pending)
      void pending.finally(() => {
        if (this.readiness.get(window.id) === pending) this.readiness.delete(window.id)
      }).catch(() => {})
    }
    return pending
  }

  /** Ready native pages, not the Space catalog. Selection may prepare a cold
   * page on demand; readiness of unrelated Spaces never gates it. */
  readySpaceIds(source: W): ReadonlySet<string> {
    const surface = this.surfaces.get(source.id)
    return surface?.published ?? new Set()
  }

  retainedWindow(source: W, spaceId: string): W | undefined {
    const target = this.surfaces.get(source.id)?.windows.get(spaceId)
    return target && !target.isDestroyed() ? target : undefined
  }

  invalidatePage(window: W): void {
    const surface = this.surfaces.get(window.id)
    if (!surface) return
    this.pageRevisions.set(window.id, (this.pageRevisions.get(window.id) ?? 0) + 1)
    this.readiness.delete(window.id)
    const id = this.host.spaceId(window)
    if (id && surface.published.delete(id)) this.host.collection?.changed()
  }

  async prepareSurface(source: W): Promise<void> {
    const collection = this.host.collection
    const sourceSpace = this.host.spaceId(source)
    if (!collection || !sourceSpace || source.isDestroyed() || collection.canPrepare?.(source) === false) return
    await this.observe('prepare-collection', source, async attributes => {
      await this.prepareSpace(source, sourceSpace)
      attributes.spaceCount = this.readySpaceIds(source).size
    })
    this.schedulePrewarm(source)
  }

  /** First-show barrier: all catalog Spaces have a live shell/native page.
   * Coalesce reentrant readiness callbacks, cap parallel startup, and publish
   * once instead of reprojecting every retained shell for every completion. */
  prepareAllSpaces(source: W): Promise<void> {
    const collection = this.host.collection, sourceSpace = this.host.spaceId(source)
    if (!collection || !sourceSpace || source.isDestroyed() || collection.canPrepare?.(source) === false) return Promise.resolve()
    const surface = this.surfaceFor(source, sourceSpace)
    if (surface.preparing) return surface.preparing.promise
    let cancelled = false, cancel!: () => void
    const cancellation = new Promise<void>(resolve => { cancel = resolve })
    const check = () => {
      if (cancelled || source.isDestroyed() || surface.identity.closing || this.surfaces.get(source.id) !== surface
        || collection.canPrepare?.(source) === false) throw new ProfileSpaceSwitchCancelledError()
    }
    const run = async () => {
      this.host.diagnostic?.('space-catalog:begin', source)
      const failed = new Map<string, unknown>()
      for (;;) {
        check()
        const ids = [...new Set([sourceSpace, ...collection.ids()])].filter(id => this.host.hasSpace(id))
        const missing = ids.filter(id => !surface.published.has(id) && !failed.has(id))
        if (!missing.length) {
          for (const id of failed.keys()) if (!ids.includes(id)) failed.delete(id)
          if (failed.size) {
            const errors = [...failed.values()]
            if (errors.every(error => error instanceof ProfileSpaceReadinessDeferredError)
              || errors.every(error => error instanceof ProfileSpaceSwitchCancelledError)) throw errors[0]
            throw new AggregateError(errors, `Could not prepare Spaces: ${[...failed.keys()].join(', ')}`)
          }
          this.host.diagnostic?.('space-catalog:ready', source)
          return
        }
        let cursor = 0
        const worker = async () => {
          while (cursor < missing.length) {
            check()
            const id = missing[cursor++]
            if (!this.host.hasSpace(id) || surface.published.has(id)) continue
            try {
              await Promise.race([this.prepareSpace(source, id), cancellation.then(() => {
                throw new ProfileSpaceSwitchCancelledError()
              })])
            } catch (error) { check(); if (this.host.hasSpace(id)) failed.set(id, error) }
          }
        }
        await Promise.all(Array.from({ length: Math.min(SPACE_PREPARATION_CONCURRENCY, missing.length) }, worker))
        // Catalog additions and page invalidations during startup participate
        // in the same barrier; completed native pages are never booted twice.
      }
    }
    const preparation = { promise: Promise.resolve().then(() => this.observe('prepare-collection', source, async attributes => {
      await run()
      attributes.spaceCount = surface.published.size
    })).finally(() => {
      if (surface.preparing !== preparation) return
      surface.preparing = undefined
      if (surface.publicationPending) {
        surface.publicationPending = false
        collection.changed()
      }
    }), cancel: () => {
      cancelled = true; cancel()
      if (surface.preparing === preparation) surface.preparing = undefined
    } }
    surface.preparing = preparation
    return preparation.promise
  }

  private publishReadiness(surface: Surface<W>): void {
    if (surface.preparing) surface.publicationPending = true
    else { surface.publicationPending = false; this.host.collection?.changed() }
  }

  /** Prepare exactly one runtime. Requests for the same runtime share only
   * in-flight readiness, and an invalidated native page cannot publish late. */
  async prepareSpace(source: W, spaceId: string): Promise<W> {
    const sourceSpace = this.host.spaceId(source)
    if (source.isDestroyed() || !sourceSpace || !this.host.hasSpace(spaceId)) {
      throw new ProfileSpaceSwitchCancelledError()
    }
    const surface = this.surfaceFor(source, sourceSpace)
    let target = surface.windows.get(spaceId)
    if (!target || target.isDestroyed()) {
      target = (this.host.collection?.create ?? this.host.create)(spaceId, surface.identity.active)
      surface.windows.set(spaceId, target)
      this.identities.attach(source, target)
      surface.prewarmed.add(target)
      this.surfaces.set(target.id, surface)
    }
    for (;;) {
      const revision = this.pageRevisions.get(target.id) ?? 0
      await this.ready(target)
      if (source.isDestroyed() || target.isDestroyed() || !this.host.hasSpace(spaceId)
        || this.surfaces.get(source.id) !== surface || surface.windows.get(spaceId) !== target) {
        throw new ProfileSpaceSwitchCancelledError()
      }
      if (revision !== (this.pageRevisions.get(target.id) ?? 0)) continue
      if (!surface.published.has(spaceId)) {
        surface.published.add(spaceId)
        this.publishReadiness(surface)
      }
      return target
    }
  }

  /** Prepare both neighbours independently of selection. A drag must not have
   * to select a Space before its native page exists. Never discard visited
   * runtimes; only these at-most-two unclaimed neighbours are speculative. */
  schedulePrewarm(source: W): void {
    if (this.host.collection) {
      this.scheduleCollectionPreparation(source)
      return
    }
    const prewarm = this.host.prewarm, sourceSpace = this.host.spaceId(source)
    if (!prewarm || source.isDestroyed() || !sourceSpace || !this.host.hasSpace(sourceSpace)) return
    const surface = this.surfaceFor(source, sourceSpace)
    surface.cancelPrewarm?.(); surface.cancelPrewarm = undefined
    if (surface.identity.active !== source || surface.presentation || surface.requestedSpaceId) return
    const candidates = () => [...new Set(prewarm.candidates(source))]
      .filter(id => id !== sourceSpace && this.host.hasSpace(id)).slice(0, 2)
    const prune = (wanted: Set<string>) => {
      for (const target of [...surface.prewarmed]) {
        const id = this.host.spaceId(target)
        if (target.isDestroyed() || !id || !wanted.has(id)) this.discardPrewarm(surface, target)
      }
    }
    prune(new Set(candidates()))
    surface.cancelPrewarm = prewarm.schedule(() => {
      surface.cancelPrewarm = undefined
      if (source.isDestroyed() || surface.identity.active !== source || surface.presentation || surface.requestedSpaceId
        || this.surfaces.get(source.id) !== surface) return
      const wanted = new Set(candidates())
      prune(wanted)
      for (const id of wanted) {
        const retained = surface.windows.get(id)
        if (retained && !retained.isDestroyed()) continue
        let target: W
        try { target = prewarm.create(id, source) } catch { continue }
        surface.prewarmed.add(target)
        this.identities.attach(source, target)
        surface.windows.set(id, target); this.surfaces.set(target.id, surface)
        void this.ready(target).then(() => {
          if (!this.host.hasSpace(id) && surface.prewarmed.has(target)) this.discardPrewarm(surface, target)
        }, () => {
          // Claimed runtimes belong to the foreground error/retry path.
          if (surface.prewarmed.has(target)) this.discardPrewarm(surface, target)
        })
      }
    })
  }

  private scheduleCollectionPreparation(source: W): void {
    const collection = this.host.collection
    const sourceSpace = this.host.spaceId(source)
    if (!collection?.schedule || !sourceSpace || source.isDestroyed()
      || collection.canPrepare?.(source) === false) return
    const surface = this.surfaceFor(source, sourceSpace)
    if (surface.identity.active !== source || surface.presentation || surface.requestedSpaceId) return
    surface.cancelPrewarm?.()
    surface.cancelPrewarm = collection.schedule(() => {
      surface.cancelPrewarm = undefined
      if (source.isDestroyed() || this.surfaces.get(source.id) !== surface
        || surface.identity.active !== source || surface.presentation || surface.requestedSpaceId
        || collection.canPrepare?.(source) === false) return
      void this.prepareAllSpaces(source).catch(() => {
        this.host.diagnostic?.('space-catalog:failed', source)
      })
    })
  }

  private discardPrewarm(surface: Surface<W>, target: W): void {
    surface.preparing?.cancel()
    surface.prewarmed.delete(target)
    for (const [id, window] of surface.windows) if (window === target) surface.windows.delete(id)
    this.surfaces.delete(target.id); this.readiness.delete(target.id)
    this.identities.delete(target.id)
    surface.identity.members.delete(target)
    this.pageRevisions.delete(target.id)
    if (!target.isDestroyed()) (this.host.collection ?? this.host.prewarm)?.discard(target)
  }

  isInactive(window: W): boolean {
    const surface = this.surfaces.get(window.id)
    return Boolean(surface && surface.identity.active !== window)
  }

  activeWindowFor(window: W): W {
    return this.identities.get(window.id)?.active ?? window
  }

  /** Persistence or background work promotes a speculative runtime to owned
   * work even when the user has never selected it. */
  claim(window: W): void {
    this.surfaces.get(window.id)?.prewarmed.delete(window)
  }

  /** Relative input follows the newest intent during readiness/presentation,
   * not the old visible profile. No extra input delay or animation queue. */
  async switchAdjacent(source: W, orderedSpaceIds: readonly string[], direction: -1 | 1): Promise<void> {
    const ids = [...new Set(orderedSpaceIds)].filter(id => this.host.hasSpace(id))
    if (source.isDestroyed() || ids.length < 2 || !ids.includes(this.host.spaceId(source) ?? '')) return
    const surface = this.surfaces.get(source.id)
    const requested = surface?.requestedSpaceId
    const currentId = requested && ids.includes(requested)
      ? requested : this.host.spaceId(surface?.identity.active ?? source)
    const index = ids.indexOf(currentId ?? '')
    if (index < 0) return
    await this.switchTo(source, ids[(index + direction + ids.length) % ids.length])
  }

  /** Index-based selection uses catalog order and the same per-target
   * readiness barrier as adjacent switching. */
  async switchToIndex(source: W, orderedSpaceIds: readonly string[], index: number): Promise<void> {
    if (source.isDestroyed() || index < 0) return
    const id = orderedSpaceIds[index]
    if (!id || !this.host.hasSpace(id)) return
    await this.switchTo(source, id)
  }

  /** Retain a destination for tab adoption without changing the visible Space. */
  async prepareTransferTarget(source: W, spaceId: string): Promise<W> {
    return this.observe('prepare-transfer', source, async attributes => {
      const target = await this.performPrepareTransferTarget(source, spaceId)
      attributes.targetWindowId = target.id
      return target
    })
  }

  private async performPrepareTransferTarget(source: W, spaceId: string): Promise<W> {
    const sourceSpace = this.host.spaceId(source)
    if (source.isDestroyed() || !sourceSpace || !this.host.hasSpace(spaceId) || sourceSpace === spaceId) {
      throw new Error('This Space is no longer available.')
    }
    const surface = this.surfaceFor(source, sourceSpace)
    const target = await this.prepareSpace(source, spaceId)
    if (source.isDestroyed() || target.isDestroyed() || !this.host.hasSpace(spaceId)
      || this.surfaces.get(source.id) !== surface || surface.windows.get(spaceId) !== target) {
      throw new ProfileSpaceSwitchCancelledError()
    }
    if (surface.prewarmed.delete(target)) (this.host.collection ?? this.host.prewarm)?.claimed?.(target)
    return target
  }

  async switchTo(source: W, spaceId: string, signal?: AbortSignal): Promise<{ window: W; created: boolean }> {
    return this.observe('switch', source, async attributes => {
      const result = await this.switchWithIntent(source, spaceId, attributes, signal)
      attributes.targetWindowId = result.window.id
      attributes.created = result.created
      return result
    }, signal)
  }

  private async switchWithIntent(source: W, spaceId: string, attributes: SpaceOperationAttributes,
    signal?: AbortSignal): Promise<{ window: W; created: boolean }> {
    signal?.throwIfAborted()
    if (source.isDestroyed()) throw new ProfileSpaceSwitchCancelledError()
    const sourceSpace = this.host.spaceId(source)
    if (!sourceSpace || !this.host.hasSpace(sourceSpace) || !this.host.hasSpace(spaceId)) {
      attributes.failureReason = 'space-unavailable'
      throw new Error('This Space is no longer available.')
    }
    const surface = this.surfaceFor(source, sourceSpace)
    if (surface.identity.active !== source && surface.presentingTarget !== source) {
      attributes.failureReason = 'inactive-source'
      throw new Error('Switch Spaces from the visible browser window.')
    }
    const generation = ++surface.generation
    surface.cancelPrewarm?.(); surface.cancelPrewarm = undefined
    surface.requestedSpaceId = spaceId
    try {
      return await this.performSwitch(source, sourceSpace, spaceId, surface, generation, attributes, signal)
    } finally {
      if (surface.generation === generation) {
        surface.requestedSpaceId = null
        this.schedulePrewarm(surface.identity.active)
      }
    }
  }

  private async performSwitch(source: W, sourceSpace: string, spaceId: string,
    surface: Surface<W>, generation: number, attributes: SpaceOperationAttributes,
    signal?: AbortSignal): Promise<{ window: W; created: boolean }> {
    if (!surface.presentation && sourceSpace === spaceId) return { window: source, created: false }
    let target = surface.windows.get(spaceId)
    const created = !target || target.isDestroyed()
    try { target = await this.prepareSpace(source, spaceId) }
    catch (error) {
      signal?.throwIfAborted()
      if (!(error instanceof ProfileSpaceSwitchCancelledError) && !(error instanceof ProfileSpaceReadinessDeferredError)) {
        attributes.failureReason = 'readiness-failed'
      }
      throw error
    }
    // Serialize OS ownership changes, not user intent. A newer request may
    // prepare while an earlier handoff is running; only the latest proceeds.
    // A failed handoff rolls back in the host and does not poison the next one.
    if (surface.presentation) await surface.presentation.catch(() => {})
    signal?.throwIfAborted()
    if (surface.generation !== generation || source.isDestroyed() || target.isDestroyed()
      || !this.host.hasSpace(spaceId)) throw new ProfileSpaceSwitchCancelledError()
    const from = surface.identity.active
    if (from.isDestroyed()) throw new ProfileSpaceSwitchCancelledError()
    if (from === target) { this.host.selected(spaceId); return { window: target, created } }
    const presentation = Promise.resolve().then(() => {
      signal?.throwIfAborted()
      surface.presentingTarget = target
      if (surface.prewarmed.delete(target)) {
        (this.host.collection ?? this.host.prewarm)?.claimed?.(target)
      }
      return this.host.present(from, target)
    })
    surface.presentation = presentation
    try {
      await presentation
      this.identities.select(surface.identity, target)
      if (surface.generation === generation) this.host.selected(spaceId)
      return { window: target, created }
    } catch (error) {
      if (!(error instanceof ProfileSpaceSwitchCancelledError)) attributes.failureReason = 'present-failed'
      throw error
    } finally {
      if (surface.presentation === presentation) {
        surface.presentation = null; surface.presentingTarget = null
      }
    }
  }

  /** Explicit window activation (Dock/menu) selects its Space in the surface. */
  activate(window: W, options: { persistSelection?: boolean } = {}): W[] {
    const surface = this.surfaces.get(window.id)
    if (!surface || surface.presentation || window.isDestroyed()) return []
    const changed = surface.identity.active !== window
    surface.generation++
    surface.cancelPrewarm?.(); surface.cancelPrewarm = undefined
    if (surface.prewarmed.delete(window)) {
      (this.host.collection ?? this.host.prewarm)?.claimed?.(window)
    }
    surface.requestedSpaceId = null
    this.identities.select(surface.identity, window)
    const spaceId = this.host.spaceId(window)
    if (spaceId && options.persistSelection !== false && (changed || options.persistSelection === true)) this.host.selected(spaceId)
    this.schedulePrewarm(window)
    return [...surface.windows.values()].filter(candidate => candidate !== window && !candidate.isDestroyed())
  }

  cancelPending(windowId: number, spaceId?: string): void {
    const surface = this.surfaces.get(windowId)
    if (!surface || (spaceId !== undefined && surface.requestedSpaceId !== spaceId)) return
    surface.generation++
    surface.requestedSpaceId = null
    surface.preparing?.cancel()
    surface.cancelPrewarm?.(); surface.cancelPrewarm = undefined
  }

  /** Roll back only never-opened runtimes of a cancelled creation. A Space
   * already claimed by another window belongs to the user and must survive. */
  discardUnclaimedSpace(spaceId: string): boolean {
    const targets = [...new Set(this.surfaces.values())].flatMap(surface => {
      const target = surface.windows.get(spaceId)
      return target ? [{ surface, target }] : []
    })
    if (targets.some(({ surface, target }) => surface.identity.active === target
      || surface.presentingTarget === target || !surface.prewarmed.has(target))) return false
    for (const { surface, target } of targets) {
      surface.published.delete(spaceId)
      this.discardPrewarm(surface, target)
    }
    return true
  }

  forget(windowId: number, options: { activeWindow?: W | null; dissolve?: boolean; persistSelection?: boolean } = {}): void {
    const surface = this.surfaces.get(windowId)
    this.surfaces.delete(windowId)
    this.readiness.delete(windowId)
    this.pageRevisions.delete(windowId)
    if (!surface) return
    surface.preparing?.cancel()
    surface.cancelPrewarm?.(); surface.cancelPrewarm = undefined
    for (const target of surface.prewarmed) if (target.id === windowId) surface.prewarmed.delete(target)
    surface.generation++
    surface.requestedSpaceId = null
    for (const [id, window] of surface.windows) if (window.id === windowId) {
      surface.windows.delete(id)
      surface.published.delete(id)
      surface.identity.members.delete(window)
    }
    this.identities.delete(windowId)
    this.host.collection?.changed()
    // Surviving hidden runtimes remain available through their own windows;
    // closing a surface must not silently destroy background work.
    if (!options.dissolve && options.activeWindow && !options.activeWindow.isDestroyed()
      && this.surfaces.get(options.activeWindow.id) === surface) {
      this.identities.select(surface.identity, options.activeWindow)
      const id = this.host.spaceId(options.activeWindow)
      if (id && options.persistSelection !== false) this.host.selected(id)
    } else if (options.dissolve || surface.identity.active.id === windowId) {
      if (!this.host.collection) {
        for (const target of [...surface.prewarmed]) this.discardPrewarm(surface, target)
      }
      for (const window of surface.windows.values()) {
        this.surfaces.delete(window.id)
        this.identities.delete(window.id)
      }
    }
  }
}
