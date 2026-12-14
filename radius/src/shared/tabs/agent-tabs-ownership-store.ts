import type { RadiusAgentHostBrowserHarnessControlLease } from '@shared/agent-runtime/agent-host-contracts'
import type { AgentTabControlState, AgentTabOwnership } from '@shared/tabs/agent-tabs'

export type AgentTabRecord = {
  ownership: AgentTabOwnership
  groupTitle?: string
  controlState?: AgentTabControlState
  controlLease?: RadiusAgentHostBrowserHarnessControlLease
}

export class AgentTabsOwnershipStore {
  private readonly records = new Map<number, Map<string, AgentTabRecord>>()
  private readonly listeners = new Set<() => void>()
  private version = 0

  /**
   * External-store contract for React (useSyncExternalStore): ownership
   * mutations arrive from IPC command handling, outside any render, so
   * consumers that derive UI or persistence state from this store must
   * subscribe rather than read it as an unsynchronized side channel.
   */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Monotonic change counter — the snapshot for useSyncExternalStore. */
  readonly getVersion = (): number => this.version

  /** No native membership scan is needed when there is no policy to project or prune. */
  isEmpty(): boolean { return this.records.size === 0 }

  /** UI projection: never export the secret-bearing owner map keys. */
  snapshot(liveTabIds: ReadonlySet<number>): AgentTabsOwnershipSnapshot {
    return { revision: this.version, tabs: [...this.records.keys()]
      .filter(tabId => liveTabIds.has(tabId))
      .flatMap(tabId => {
        const record = this.get(tabId)
        return record ? [{ tabId, record: structuredClone(record),
          activeControl: structuredClone(this.activeControl(tabId)) }] : []
      }) }
  }

  owns(ownerId: string, liveTabIds: ReadonlySet<number>): boolean {
    return [...liveTabIds].some(id => this.records.get(id)?.has(ownerId))
  }

  get(tabId: number, ownerId?: string): AgentTabRecord | undefined {
    const owners = this.records.get(tabId)
    if (!owners) return undefined
    if (ownerId) return owners.get(ownerId)
    const records = [...owners.values()]
    if (records.length === 0) return undefined
    const owned = records.find((record) => record.ownership === 'owned')
    const active = records.find((record) => (record.controlState ?? 'active') === 'active')
    return {
      ...(owned ?? records[0]),
      controlState: active ? 'active' : 'stale',
    }
  }

  /** The exact active owner shown by the page controls, never an aggregate record. */
  activeControl(tabId: number): AgentTabRecord | undefined {
    return [...(this.records.get(tabId)?.values() ?? [])].find((record) => (
      (record.controlState ?? 'active') === 'active' && record.controlLease
    ))
  }

  controlId(tabId: number): string | undefined {
    const lease = this.activeControl(tabId)?.controlLease
    return lease ? `${lease.requestId}:${lease.turnId}` : undefined
  }

  hasOtherController(tabId: number, ownerId: string | null): boolean {
    const owners = this.records.get(tabId)
    // A stale owner keeps its reservation so reconnecting cannot create a second controller.
    return Boolean(owners && owners.size > (ownerId && owners.has(ownerId) ? 1 : 0))
  }

  assertControlAvailable(tabId: number, ownerId: string): void {
    if (this.hasOtherController(tabId, ownerId)) {
      throw new Error('Another browser-use agent controls this tab. Use browser_observe to inspect it, open your own background tab, or retry after the tab is released if you need this exact page.')
    }
  }

  claimControl(tabId: number, ownerId: string, record: AgentTabRecord): void {
    this.assertControlAvailable(tabId, ownerId)
    const existing = this.get(tabId, ownerId)
    if (existing?.controlState === 'active') return
    this.set(tabId, { ...record, ...existing, controlState: 'active' }, ownerId)
  }

  set(tabId: number, record: AgentTabRecord, ownerId = 'legacy'): void {
    const owners = this.records.get(tabId) ?? new Map<string, AgentTabRecord>()
    owners.set(ownerId, { ...record, controlState: record.controlState ?? 'active' })
    this.records.set(tabId, owners)
    this.notify()
  }

  delete(tabId: number, ownerId?: string): AgentTabRecord | undefined {
    const owners = this.records.get(tabId)
    if (!owners) return undefined
    const record = ownerId ? owners.get(ownerId) : this.get(tabId)
    if (ownerId) owners.delete(ownerId)
    else owners.clear()
    if (owners.size === 0) this.records.delete(tabId)
    this.notify()
    return record
  }

  prune(liveTabIds: ReadonlySet<number>): void {
    let changed = false
    for (const tabId of this.records.keys()) {
      if (!liveTabIds.has(tabId)) changed = this.records.delete(tabId) || changed
    }
    if (changed) this.notify()
  }

  copyOwners(sourceTabId: number, targetTabId: number): void {
    const source = this.records.get(sourceTabId)
    if (!source) return
    this.records.set(targetTabId, new Map(
      [...source.entries()].map(([ownerId, record]) => [ownerId, { ...record }]),
    ))
    this.notify()
  }

  setOwnerControlState(ownerId: string, state: AgentTabControlState): void {
    let changed = false
    for (const owners of this.records.values()) {
      const record = owners.get(ownerId)
      if (!record || record.controlState === state) continue
      owners.set(ownerId, { ...record, controlState: state })
      changed = true
    }
    if (changed) this.notify()
  }

  deleteOwner(ownerId: string): void {
    let changed = false
    for (const [tabId, owners] of this.records) {
      if (!owners.delete(ownerId)) continue
      if (owners.size === 0) this.records.delete(tabId)
      changed = true
    }
    if (changed) this.notify()
  }

  private notify(): void {
    this.version += 1
    for (const listener of [...this.listeners]) {
      listener()
    }
  }

  ownership(tabId: number): AgentTabOwnership | null {
    return this.get(tabId)?.ownership ?? null
  }

  /** Tab ids of agent-OWNED tabs — excluded from session persistence. */
  isOwned(tabId: number): boolean {
    const owners = this.records.get(tabId)
    if (!owners) return false
    for (const record of owners.values()) {
      if (record.ownership === 'owned') return true
    }
    return false
  }

  ownedTabIds(): Set<number> {
    const owned = new Set<number>()
    for (const tabId of this.records.keys()) {
      if (this.isOwned(tabId)) owned.add(tabId)
    }
    return owned
  }

  /** Tab ids currently under agent control. Drives claimed-tab chrome. */
  claimedTabIds(): Set<number> {
    const claimed = new Set<number>()
    for (const [tabId, owners] of this.records) {
      if ([...owners.values()].some((record) => (record.controlState ?? 'active') === 'active')) {
        claimed.add(tabId)
      }
    }
    return claimed
  }
}

export interface AgentTabsOwnershipSnapshot {
  revision: number
  tabs: Array<{ tabId: number; record: AgentTabRecord; activeControl?: AgentTabRecord }>
}
