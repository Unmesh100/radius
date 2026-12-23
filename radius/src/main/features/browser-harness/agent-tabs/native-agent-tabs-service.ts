import type { BrowserWindowCommand, BrowserWindowModel, BrowserTabObservation } from '@shared/browser-runtime/window-session'
import { agentTabOwnerId, type AgentTabsCommand, type AgentTabsResponse, type AgentTabSnapshot } from '@shared/tabs/agent-tabs'
import type { AgentTabsOwnershipStore } from '@shared/tabs/agent-tabs-ownership-store'
import { nativeAgentTabSnapshot } from './native-agent-tab-snapshot'
import { assertBrowserHarnessControlLeaseActive } from '../rpc/browser-harness-control-lease'
import {
  AGENT_TAB_TARGET_POLICY_ERROR,
  isAgentTabStartPageUrl,
  isAllowedAgentTabTargetUrl,
  normalizeAgentTabOpenUrl,
} from './agent-tab-target-policy'

export interface NativeAgentTabsPorts {
  read(): BrowserWindowModel
  execute(command: BrowserWindowCommand): Promise<unknown>
  transaction(plan: { expectedRevision: number; operations: Record<string, unknown>[] }): { success: boolean; error: string }
}

function tabId(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const raw = value.trim().replace(/^(?:wc:|tab_)/, '')
  const id = /^\d+$/.test(raw) ? Number(raw) : 0
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

/** Application ownership policy over native commands; never a second tab model. */
export class NativeAgentTabsService {
  constructor(private readonly ports: NativeAgentTabsPorts, readonly ownership: AgentTabsOwnershipStore) {}

  ownsOwner(ownerId: string): boolean {
    try { return this.ownership.owns(ownerId, new Set(this.ports.read().ids)) } catch { return false }
  }

  private resolve(command: AgentTabsCommand): BrowserTabObservation | null {
    const model = this.ports.read()
    const target = command as { tabId?: string; browserTabId?: string; targetId?: string }
    const ids = [target.tabId, target.browserTabId, target.targetId].flatMap(value => {
      return value === undefined ? [] : [tabId(value)]
    })
    // Conflicting or malformed explicit identities must never fall back to the active page.
    if (ids.length) {
      if (ids.some(id => id === null || id !== ids[0])) return null
      return model.states.find(tab => tab.id === ids[0]) ?? null
    }
    if ('url' in command && command.url) {
      const matches = model.states.filter(tab => tab.url === command.url)
      return matches.length === 1 ? matches[0] : null
    }
    return model.states.find(tab => tab.id === model.activeTabId) ?? null
  }

  private snapshot(tab: BrowserTabObservation, model: BrowserWindowModel): AgentTabSnapshot {
    return nativeAgentTabSnapshot(tab, model.activeTabId, this.ownership.ownership(tab.id))
  }

  /** Popup inheritance is synchronous with native new-window delivery. */
  inheritPopup(sourceId: number, childId: number): void {
    if (!this.ports.read().ids.includes(childId)) return
    const record = this.ownership.get(sourceId)
    if (!record) return
    this.ownership.copyOwners(sourceId, childId)
    if (record.ownership === 'owned') this.group(childId, record.groupTitle)
  }

  private group(id: number, rawTitle?: string): void {
    const title = rawTitle?.trim().replace(/\s+/g, ' ').slice(0, 80) || 'Agent Task'
    const model = this.ports.read()
    const existing = model.groups.find(group => {
      const metadata = group.metadataJson ? JSON.parse(group.metadataJson) as { radius?: { group?: { kind?: string; pinned?: boolean } } } : undefined
      return group.title === title && metadata?.radius?.group?.kind === 'agent'
        && metadata.radius.group.pinned !== true
    })
    const result = this.ports.transaction({ expectedRevision: model.revision, operations: [{
      type: 'groupTabs', wcIds: [id], ...(existing ? { groupId: existing.id } : {
        title, collapsed: true,
        metadata: { radius: { group: { id: `agent-group:${id}`, name: title, kind: 'agent',
          managed: true, pinned: false, createdAt: Date.now() } } },
      }),
    }] })
    if (!result.success) throw new Error(result.error)
  }

  async handleCommand(command: AgentTabsCommand): Promise<AgentTabsResponse> {
    const requestId = command.requestId
    const ownerId = command.ownerId || agentTabOwnerId(command.controlLease)
    const respond = (tab: BrowserTabObservation | null): AgentTabsResponse => tab
      ? { ok: true, requestId, tab: this.snapshot(tab, this.ports.read()) }
      : { ok: false, requestId, error: 'Agent Tabs could not resolve the requested native tab.' }
    try {
      if (command.kind === 'list') {
        const model = this.ports.read()
        return { ok: true, requestId, tabs: model.states.filter(tab => isAllowedAgentTabTargetUrl(tab.url))
          .filter(tab => !isAgentTabStartPageUrl(tab.url)
            || tab.id === model.activeTabId || Boolean(this.ownership.get(tab.id)))
          .map(tab => this.snapshot(tab, model)) }
      }
      if (command.kind === 'resolve') {
        const tab = this.resolve(command)
        return respond(tab && isAllowedAgentTabTargetUrl(tab.url) ? tab : null)
      }
      if (!ownerId) throw new Error('Agent Tabs requires an explicit owner')
      if (command.kind === 'releaseOwner') { this.ownership.deleteOwner(ownerId); return { ok: true, requestId } }
      if (command.kind === 'setControlState') {
        this.ownership.setOwnerControlState(ownerId, command.state)
        return { ok: true, requestId }
      }
      if (command.kind === 'open') {
        if (command.url !== undefined && typeof command.url !== 'string') {
          throw new Error('Agent Tabs open expects a string URL.')
        }
        const url = command.url?.trim() ? normalizeAgentTabOpenUrl(command.url) : undefined
        const result = await this.ports.execute({
          type: 'open',
          ...(url !== undefined ? { url } : {}),
          active: command.background === false,
        }) as { tabId: number }
        const title = command.groupTitle?.trim().replace(/\s+/g, ' ').slice(0, 80) || 'Agent Task'
        this.ownership.claimControl(result.tabId, ownerId, {
          ownership: 'owned', controlLease: command.controlLease, groupTitle: title,
        })
        this.group(result.tabId, title)
        return respond(this.ports.read().states.find(tab => tab.id === result.tabId) ?? null)
      }
      const tab = this.resolve(command)
      if (!tab) return respond(null)
      if (command.kind === 'commitClaim') {
        if (!isAllowedAgentTabTargetUrl(tab.url)) throw new Error(AGENT_TAB_TARGET_POLICY_ERROR)
        this.ownership.assertControlAvailable(tab.id, ownerId)
        await this.ports.execute({ type: 'materialize', tabId: tab.id })
        if (command.controlLease) assertBrowserHarnessControlLeaseActive(command.controlLease, 'Agent Tabs claim')
        // Re-resolve after the async command. A closed or transferred page cannot be claimed.
        const current = this.ports.read().states.find(candidate => candidate.id === tab.id)
        if (!current || !isAllowedAgentTabTargetUrl(current.url)) return respond(null)
        this.ownership.claimControl(tab.id, ownerId, {
          ownership: 'borrowed', controlLease: command.controlLease,
        })
        return respond(current)
      }
      if (command.kind === 'release') {
        const record = this.ownership.delete(tab.id, ownerId)
        if (record?.ownership === 'owned' && command.closeOwned && !this.ownership.get(tab.id)) {
          const result = await this.ports.execute({ type: 'close', tabId: tab.id }) as { closed: boolean }
          if (result.closed) return { ok: true, requestId, tab: null }
        }
        return respond(this.ports.read().states.find(candidate => candidate.id === tab.id) ?? null)
      }
      throw new Error('Claim must be resolved and committed by the main-process Agent Tabs controller.')
    } catch (error) {
      return { ok: false, requestId, error: error instanceof Error ? error.message : String(error) }
    }
  }
}
