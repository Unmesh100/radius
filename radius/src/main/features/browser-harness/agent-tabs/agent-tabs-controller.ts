import type { WebContents } from 'electron'
import { randomUUID } from 'node:crypto'

import type {
  RadiusAgentHostBrowserHarnessContext,
  RadiusAgentHostBrowserHarnessControlLease,
} from '@shared/agent-runtime/agent-host-contracts'
import {
  AGENT_TABS_ERROR_UNAVAILABLE,
  type AgentTabsCommand,
  type AgentTabsCommandPayload,
  type AgentTabsErrorCode,
  type AgentTabsResponse,
  type AgentTabControlState,
  agentTabOwnerId,
} from '@shared/tabs/agent-tabs'

import { getBrowserHarnessTurn } from '../rpc/browser-harness-turn-registry.ts'
import { isChatSurfaceUrl } from '../session/chat-surface-url.ts'
import {
  AGENT_TAB_TARGET_POLICY_ERROR,
  isAllowedAgentTabTargetUrl,
} from './agent-tab-target-policy.ts'
import type { AgentTabsOwnershipStore } from '@shared/tabs/agent-tabs-ownership-store'

type OwnershipPolicy = Pick<AgentTabsOwnershipStore, 'deleteOwner' | 'setOwnerControlState'>

const AGENT_TABS_LIFECYCLE_DEBUG_ENABLED =
  process.env.RADIUS_CHAT_DEBUG === '1' ||
  process.env.RADIUS_CHAT_SEND_DEBUG === '1'

function logAgentTabsLifecycle(stage: string, detail: Record<string, unknown>): void {
  if (!AGENT_TABS_LIFECYCLE_DEBUG_ENABLED) return
  console.info('[browser-shell:agent-tabs-lifecycle]', stage, detail)
}

type AgentTabsTurn = {
  lease?: RadiusAgentHostBrowserHarnessControlLease
  webContents: WebContents
}

function unresolvedResponse(
  requestId: string,
  reason: string,
  code?: AgentTabsErrorCode,
): AgentTabsResponse {
  return {
    ok: false,
    requestId,
    ...(code ? { code } : {}),
    error: reason,
  }
}

/**
 * Lease-checked dispatch from the harness to main-owned native window services.
 * Controllable target identity still lives on the conversation's
 * AgentBrowserSession, not on a UI adapter or this command dispatcher.
 */
export class AgentTabsController {
  private ownership: OwnershipPolicy | null = null
  private readonly windows = new Map<WebContents, {
    handleCommand(command: AgentTabsCommand): Promise<AgentTabsResponse>
    ownsOwner(ownerId: string): boolean
    documentAuthorized(): boolean
  }>()

  registerWindow(host: WebContents, service: {
    readonly ownership: OwnershipPolicy
    handleCommand(command: AgentTabsCommand): Promise<AgentTabsResponse>
    ownsOwner(ownerId: string): boolean
  }, documentAuthorized: () => boolean): () => void {
    if (this.windows.has(host)) throw new Error('Agent Tabs window is already registered')
    if (this.ownership && this.ownership !== service.ownership) throw new Error('Agent Tabs requires one main-owned policy')
    this.ownership = service.ownership
    this.windows.set(host, { ...service, handleCommand: command => service.handleCommand(command),
      ownsOwner: ownerId => service.ownsOwner(ownerId), documentAuthorized })
    return () => { this.windows.delete(host) }
  }
  private readonly rendererHostsByOwner = new Map<string, Set<WebContents>>()
  private readonly controlStateByOwner = new Map<string, AgentTabControlState | 'revoked'>()
  private readonly pendingMutationsByOwner = new Map<string, number>()

  ownsRenderer(lease: RadiusAgentHostBrowserHarnessControlLease, sender: WebContents): boolean {
    const ownerId = agentTabOwnerId(lease)
    const window = this.windows.get(sender)
    return Boolean(ownerId && window?.documentAuthorized() && window.ownsOwner(ownerId))
  }

  private ownerMutationId(command: AgentTabsCommand): string | null {
    if (command.kind !== 'open' && command.kind !== 'commitClaim') return null
    return command.ownerId ?? null
  }

  private beginOwnerMutation(ownerId: string | null): void {
    if (!ownerId) return
    if (!this.controlStateByOwner.has(ownerId)) this.controlStateByOwner.set(ownerId, 'active')
    this.pendingMutationsByOwner.set(ownerId, (this.pendingMutationsByOwner.get(ownerId) ?? 0) + 1)
  }

  private finishOwnerMutation(ownerId: string | null): void {
    if (!ownerId) return
    const next = (this.pendingMutationsByOwner.get(ownerId) ?? 1) - 1
    if (next > 0) this.pendingMutationsByOwner.set(ownerId, next)
    else this.pendingMutationsByOwner.delete(ownerId)
    this.cleanupRevokedOwner(ownerId)
  }

  private cleanupRevokedOwner(ownerId: string): void {
    if (this.controlStateByOwner.get(ownerId) !== 'revoked') return
    if ((this.pendingMutationsByOwner.get(ownerId) ?? 0) > 0) return
    if ((this.rendererHostsByOwner.get(ownerId)?.size ?? 0) > 0) return
    this.controlStateByOwner.delete(ownerId)
  }

  private rememberRendererHost(ownerId: string | null, webContents: WebContents): void {
    if (!ownerId || webContents.isDestroyed()) return
    const hosts = this.rendererHostsByOwner.get(ownerId) ?? new Set<WebContents>()
    hosts.add(webContents)
    this.rendererHostsByOwner.set(ownerId, hosts)
    const state = this.controlStateByOwner.get(ownerId)
    logAgentTabsLifecycle('remember-renderer-host', {
      webContentsId: webContents.id,
      hostCount: hosts.size,
      controlState: state ?? 'active',
    })
    if (state === 'stale') {
      void this.sendTo(webContents, { kind: 'setControlState', state, ownerId })
    } else if (state === 'revoked') {
      void this.sendTo(webContents, { kind: 'releaseOwner', ownerId }).finally(() => {
        hosts.delete(webContents)
        if (hosts.size === 0) this.rendererHostsByOwner.delete(ownerId)
        this.cleanupRevokedOwner(ownerId)
      })
    }
  }

  private liveRendererHosts(ownerId: string): WebContents[] {
    const hosts = this.rendererHostsByOwner.get(ownerId) ?? new Set<WebContents>()
    // Ownership follows native transfers even if the original host has closed.
    for (const [host, service] of this.windows) {
      if (!host.isDestroyed() && service.ownsOwner(ownerId)) hosts.add(host)
    }
    for (const host of hosts) {
      if (host.isDestroyed()) hosts.delete(host)
    }
    if (hosts.size === 0) this.rendererHostsByOwner.delete(ownerId)
    return [...hosts]
  }

  private turnForContext(
    context: RadiusAgentHostBrowserHarnessContext | undefined,
    requestId: string,
  ): AgentTabsTurn | AgentTabsResponse {
    const lease = context?.controlLease
    const turn = getBrowserHarnessTurn(lease)
    if (!lease || !turn) {
      return unresolvedResponse(
        requestId,
        'Agent Tabs requires an active browser harness turn in a renderer window.',
        AGENT_TABS_ERROR_UNAVAILABLE,
      )
    }
    return { lease, webContents: turn.webContents }
  }

  private async sendNativeCommand(
    turn: AgentTabsTurn,
    payload: AgentTabsCommandPayload,
  ): Promise<AgentTabsResponse> {
    const requestId = `agent-tabs-${randomUUID()}`
    const command: AgentTabsCommand = {
      ...payload,
      requestId,
      ...(turn.lease ? { controlLease: turn.lease } : {}),
      ...(turn.lease ? { ownerId: agentTabOwnerId(turn.lease) ?? undefined } : {}),
    }
    const mutationOwnerId = this.ownerMutationId(command)
    if (mutationOwnerId && turn.lease && getBrowserHarnessTurn(turn.lease)?.webContents !== turn.webContents) {
      return unresolvedResponse(requestId, 'Agent Tabs control lease was revoked.', AGENT_TABS_ERROR_UNAVAILABLE)
    }
    this.beginOwnerMutation(mutationOwnerId)
    const service = this.windows.get(turn.webContents)
    try {
      if (!service) return unresolvedResponse(requestId, 'Native Agent Tabs window is unavailable.', AGENT_TABS_ERROR_UNAVAILABLE)
      return await service.handleCommand(command)
    } catch (error) {
      return unresolvedResponse(requestId, error instanceof Error ? error.message : String(error))
    } finally {
      // A rejected group operation may still leave an owned newly-created tab.
      // Track actual policy, not only successful responses, for lease cleanup.
      if (mutationOwnerId) {
        for (const [host, current] of this.windows) {
          if (current.ownsOwner(mutationOwnerId)) this.rememberRendererHost(mutationOwnerId, host)
        }
      }
      this.finishOwnerMutation(mutationOwnerId)
    }
  }

  async command(
    context: RadiusAgentHostBrowserHarnessContext | undefined,
    payload: AgentTabsCommandPayload,
  ): Promise<AgentTabsResponse> {
    const requestId = `agent-tabs-${randomUUID()}`
    const turn = this.turnForContext(context, requestId)
    if ('ok' in turn) return turn

    switch (payload.kind) {
      case 'claim':
        return this.claimWithTurn(turn, payload)
      default:
        return this.sendNativeCommand(turn, payload)
    }
  }

  /**
   * Claim = native resolve → chat-surface guard → native materialization and
   * commitClaim (borrowed ownership + durable claimed-tab chrome). The caller
   * binds the committed tab to the session.
   */
  private async claimWithTurn(
    turn: AgentTabsTurn,
    payload: Extract<AgentTabsCommandPayload, { kind: 'claim' }>,
  ): Promise<AgentTabsResponse> {
    const resolveResponse = await this.sendNativeCommand(turn, {
      kind: 'resolve',
      tabId: payload.tabId,
      browserTabId: payload.browserTabId,
      targetId: payload.targetId,
      url: payload.url,
    })
    if (!resolveResponse.ok) return resolveResponse
    if (!resolveResponse.tab) {
      return unresolvedResponse(resolveResponse.requestId, 'Agent Tabs resolved no renderer tab to claim.')
    }
    if (isChatSurfaceUrl(resolveResponse.tab.url)) {
      return unresolvedResponse(
        resolveResponse.requestId,
        'browser_claim_tab cannot claim the chat page target.',
      )
    }
    if (!isAllowedAgentTabTargetUrl(resolveResponse.tab.url)) {
      return unresolvedResponse(resolveResponse.requestId, AGENT_TAB_TARGET_POLICY_ERROR)
    }

    return this.sendNativeCommand(turn, {
      kind: 'commitClaim',
      tabId: payload.tabId ?? resolveResponse.tab.identity.tabId,
      browserTabId: payload.browserTabId ?? resolveResponse.tab.identity.browserTabId,
      targetId: payload.targetId,
      url: payload.url,
    })
  }

  /**
   * Sends a native Agent Tabs command to the window identified by its host,
   * outside any browser harness turn. Session lifecycle paths (conversation
   * disposal, idle cleanup) use this after the turn's lease is gone.
   */
  sendTo(webContents: WebContents, payload: AgentTabsCommandPayload): Promise<AgentTabsResponse> {
    if (webContents.isDestroyed()) {
      return Promise.resolve(unresolvedResponse(
        `agent-tabs-${randomUUID()}`,
        'Agent Tabs shell window is no longer available.',
        AGENT_TABS_ERROR_UNAVAILABLE,
      ))
    }
    return this.sendNativeCommand({ webContents }, payload)
  }

  /**
   * Native tab open for the session page factory. The returned browserTabId
   * resolves directly to the controllable WebContents; no UI round trip.
   */
  openOwnedTab(
    context: RadiusAgentHostBrowserHarnessContext | undefined,
    input: Omit<Extract<AgentTabsCommandPayload, { kind: 'open' }>, 'kind'>,
  ): Promise<AgentTabsResponse> {
    return this.command(context, { kind: 'open', ...input })
  }

  list(context: RadiusAgentHostBrowserHarnessContext | undefined): Promise<AgentTabsResponse> {
    return this.command(context, { kind: 'list' })
  }

  claim(
    context: RadiusAgentHostBrowserHarnessContext | undefined,
    input: Omit<Extract<AgentTabsCommandPayload, { kind: 'claim' }>, 'kind'>,
  ): Promise<AgentTabsResponse> {
    return this.command(context, { kind: 'claim', ...input })
  }

  release(
    context: RadiusAgentHostBrowserHarnessContext | undefined,
    input: Omit<Extract<AgentTabsCommandPayload, { kind: 'release' }>, 'kind'>,
  ): Promise<AgentTabsResponse> {
    return this.command(context, { kind: 'release', ...input })
  }

  setControlState(
    context: RadiusAgentHostBrowserHarnessContext | undefined,
    state: AgentTabControlState,
  ): Promise<AgentTabsResponse[]> {
    const ownerId = agentTabOwnerId(context?.controlLease)
    if (!ownerId) return Promise.resolve([])
    this.controlStateByOwner.set(ownerId, state)
    this.ownership?.setOwnerControlState(ownerId, state)
    const hosts = this.liveRendererHosts(ownerId)
    logAgentTabsLifecycle('set-control-state', {
      requestId: context?.controlLease?.requestId ?? null,
      turnId: context?.controlLease?.turnId ?? null,
      state,
      rendererHostIds: hosts.map((webContents) => webContents.id),
    })
    return Promise.all(hosts.map((webContents) => (
      this.sendTo(webContents, { kind: 'setControlState', state, ownerId })
    )))
  }

  async releaseOwner(
    context: Pick<RadiusAgentHostBrowserHarnessContext, 'controlLease'> | undefined,
  ): Promise<AgentTabsResponse[]> {
    const ownerId = agentTabOwnerId(context?.controlLease)
    if (!ownerId) return []
    this.controlStateByOwner.set(ownerId, 'revoked')
    // Includes detached native popup handoffs and tabs transferred after their
    // original host closed. They need no renderer/window round trip to release.
    this.ownership?.deleteOwner(ownerId)
    const hosts = this.liveRendererHosts(ownerId)
    logAgentTabsLifecycle('release-owner', {
      requestId: context?.controlLease?.requestId ?? null,
      turnId: context?.controlLease?.turnId ?? null,
      rendererHostIds: hosts.map((webContents) => webContents.id),
      pendingMutationCount: this.pendingMutationsByOwner.get(ownerId) ?? 0,
    })
    const responses = await Promise.all(hosts.map((webContents) => (
      this.sendTo(webContents, { kind: 'releaseOwner', ownerId })
    )))
    for (const webContents of hosts) this.rendererHostsByOwner.get(ownerId)?.delete(webContents)
    this.rendererHostsByOwner.delete(ownerId)
    this.cleanupRevokedOwner(ownerId)
    return responses
  }
}

export const agentTabsController = new AgentTabsController()
