import type { BrowserWindowModel } from '@inspector/browser-runtime'
import { startGroupTitleCoordinator, type GroupTitleGenerator } from '@shared/tabs/automatic-group-title'
import { nativeProductGroups } from './tab-creation-policy'

export interface WindowGroupTitlesPort {
  read(): BrowserWindowModel
  /** Fresh native read used on explicit registration/rename when queued session
   * observations may not yet contain a just-created group. Defaults to `read()`. */
  readFresh?(): BrowserWindowModel
  subscribe(listener: () => void): () => void
  authorize(): () => boolean
  privateWindow(): boolean
  excludedTabIds(): ReadonlySet<number>
  generate: GroupTitleGenerator
  progress?(id: string, loading: boolean, generation: number): void
  transaction(plan: { expectedRevision: number; operations: Record<string, unknown>[] }): { success: boolean; error: string }
}

/** Window-owned, session-only naming eligibility. A restored name is never an
 * opt-in, and an adapter's lifetime cannot cancel or resurrect this service. */
export class WindowGroupTitles {
  private readonly eligible = new Map<string, { nativeId: number; name: string; tabIds?: readonly number[] }>()
  private readonly listeners = new Set<() => void>()
  private readonly release: () => void
  private readonly stop: () => void
  private disposed = false
  private committing = false
  private hadEligible = false
  private readonly progress = new Map<string, { loading: boolean; generation: number }>()
  private model: BrowserWindowModel

  constructor(private readonly port: WindowGroupTitlesPort, debounceMs?: number) {
    this.model = port.read()
    this.stop = startGroupTitleCoordinator({
      getLatest: fresh => {
        const native = this.model = fresh && port.readFresh ? port.readFresh() : port.read()
        return { groups: nativeProductGroups(native), statesById: new Map(native.states.map(tab => [tab.id, tab])),
          nativeRevision: native.revision }
      },
      subscribe: listener => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } },
      canAutomaticallyNameGroup: id => this.canName(id),
      automaticallyNamedGroupTabIds: id => this.eligible.get(id)?.tabIds,
      setGroupNameLoading: (id, loading) => {
        const previous = this.progress.get(id)
        if ((previous?.loading ?? false) === loading) return
        const generation = (previous?.generation ?? 0) + Number(loading)
        this.progress.set(id, { loading, generation })
        port.progress?.(id, loading, generation)
      },
      renameGroup: (id, name, options) => this.rename(id, name, options.expectedRevision),
    }, { debounceMs, generate: async (tabs, signal, context) => {
      const authorized = port.authorize()
      if (!authorized() || port.privateWindow()) return ''
      const result = await port.generate(tabs, signal, context)
      return authorized() && !this.disposed && !port.privateWindow() ? result : ''
    } })
    this.release = port.subscribe(() => this.changed())
  }

  register(id: string, nativeId: number, name: string): void {
    if (this.disposed) return
    this.eligible.set(id, { nativeId, name })
    this.changed(true)
  }

  /** Even an explicit rename to the same default text revokes eligibility. */
  manualRename(id: string): void {
    this.eligible.delete(id)
    this.changed()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.release()
    this.stop()
    this.eligible.clear()
    this.progress.clear()
    this.listeners.clear()
  }

  private canName(id: string): boolean {
    const candidate = this.eligible.get(id)
    if (!candidate || this.disposed || this.port.privateWindow() || !this.port.authorize()()) return false
    const group = nativeProductGroups(this.model).find(group => group.id === id)
    return Boolean(group && group.nativeGroupId === candidate.nativeId && group.name === candidate.name
      && !group.managed && !group.projectId && (!group.kind || group.kind === 'user')
      && !group.tabIds.some(tabId => this.port.excludedTabIds().has(tabId)))
  }

  private changed(fresh = false): void {
    if (this.disposed || this.committing) return
    if (!fresh && this.eligible.size === 0 && !this.hadEligible) return
    this.model = fresh && this.port.readFresh ? this.port.readFresh() : this.port.read()
    for (const id of this.eligible.keys()) if (!this.canName(id)) this.eligible.delete(id)
    this.hadEligible = this.eligible.size > 0
    for (const listener of this.listeners) listener()
  }

  private rename(id: string, name: string, expectedRevision: number): boolean {
    // The coordinator just validated the fresh page fingerprint in this turn.
    if (!this.canName(id)) return false
    const model = this.model, candidate = this.eligible.get(id)
    if (!candidate) return false
    if (model.revision !== expectedRevision) return false
    const native = model.groups.find(group => group.id === candidate.nativeId)
    if (!native) return false
    const metadata = JSON.parse(native.metadataJson ?? '{}')
    this.committing = true
    try {
      const result = this.port.transaction({ expectedRevision, operations: [{
      type: 'updateTabGroup', groupId: native.id,
      ...(model.ids.length ? { anchorWcId: model.ids[0] } : {}), title: name,
      metadata: { ...metadata, radius: { ...metadata.radius, group: { ...metadata.radius?.group, id, name } } },
      }] })
      if (!result.success) return false
      candidate.name = name
      candidate.tabIds = model.ids.filter(id => model.states.find(tab => tab.id === id)?.groupId === native.id)
      return true
    } catch { return false }
    finally {
      this.committing = false
      queueMicrotask(() => this.changed())
    }
  }
}
