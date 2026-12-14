import type { AgentEventItem, AgentRunEntry, ChatTurnRenderSource } from '@inspector/chat-core'
import { resolveChatTurnSteeringPresentation } from './chatTurnSteeringPresentation'
import {
  getCachedChatUserMessageHeight,
  getCachedChatTurnLayoutPlan,
  getCachedChatTurnLayoutPlanFromSource,
  CHAT_TURN_LAYOUT_PLAN_VERSION,
  type ChatTurnLayoutPlan,
} from './chatTurnDeterministicLayout'
import type { ChatTranscriptUserEntry } from '../contexts/ChatTranscriptUserEntry'
import {
  CHAT_AGENT_RUN_ACTIONS_HEIGHT_PX,
  estimateChatTurnRenderManifestHeight,
  estimateWrappedTextLineCount,
} from './chatTurnVirtualization'

export interface TurnGroup<TUser extends ChatTranscriptUserEntry> {
  userEntry: TUser
  agentItem?: { kind: 'agent'; entry: AgentRunEntry }
  intraTurnUserEntries: readonly TUser[]
}

export const MIN_MEASURED_TURN_GROUP_HEIGHT_PX = 1

export function estimateAgentItemHeight(
  item: AgentEventItem,
  charactersPerLine: number,
  includeAgentRunActions = true,
): number {
  switch (item.kind) {
    case 'assistant':
      if (item.asyncQuestions?.length) return 40
      return 24 + estimateWrappedTextLineCount(item.text, charactersPerLine) * 24
    case 'thinking':
      return item.isComplete ? 44 : 52 + Math.min(8, estimateWrappedTextLineCount(item.text, charactersPerLine)) * 20
    case 'tool':
      return 38
    case 'explore':
    case 'interleaved-explore':
      return 44
    case 'system': {
      if (item.details?.projectionPending === true) {
        const layoutPlan = item.details.projectionPendingLayoutPlan as ChatTurnLayoutPlan | undefined
        if (layoutPlan?.version === CHAT_TURN_LAYOUT_PLAN_VERSION) return layoutPlan.height
        const manifestHeight = estimateChatTurnRenderManifestHeight(
          item.details.projectionPendingRenderManifest,
          charactersPerLine,
          { includeAgentRunActions },
        )
        if (manifestHeight !== undefined) return manifestHeight
        const characterCount = Number(item.details.projectionPendingCharacterCount)
        const explicitLineCount = Number(item.details.projectionPendingLineCount)
        const wrappedLineCount = Number.isFinite(characterCount) && characterCount > 0
          ? Math.ceil(characterCount / Math.max(1, charactersPerLine))
          : 1
        const lineCount = Math.max(
          2,
          wrappedLineCount,
          Number.isFinite(explicitLineCount) ? Math.floor(explicitLineCount) : 1,
        )
        // The skeleton is inside an item shell (pb-1) and a response with
        // an action row, even while its copy button is invisible.
        return 24 + lineCount * 22 + 4 + (includeAgentRunActions ? CHAT_AGENT_RUN_ACTIONS_HEIGHT_PX : 0)
      }
      return 24 + estimateWrappedTextLineCount(item.message, charactersPerLine) * 22
    }
    case 'error':
      return 32 + estimateWrappedTextLineCount(item.message, charactersPerLine) * 22
    case 'log':
      return 24 + Math.min(12, estimateWrappedTextLineCount(item.text, charactersPerLine)) * 20
  }
}

export function estimateProjectionPlaceholderHeight<TUser extends ChatTranscriptUserEntry>(
  group: TurnGroup<TUser>,
  viewportWidth: number,
  includeAgentRunActions: boolean,
): number | undefined {
  const steeringHeight = group.intraTurnUserEntries.reduce(
    (height, entry) => height + getCachedChatUserMessageHeight(entry, viewportWidth, { intraTurn: true }),
    0,
  )
  const pendingItem = group.agentItem?.entry.items.find((item) => (
    item.kind === 'system' && item.details?.projectionPending === true
  ))
  if (!pendingItem) {
    if (!group.agentItem) return undefined
    return getCachedChatTurnLayoutPlan(
      [group.agentItem.entry],
      Math.max(320, viewportWidth || 760),
      { includeAgentRunActions },
    ).height + steeringHeight
  }
  const safeWidth = Math.max(320, viewportWidth || 760)
  const agentCharactersPerLine = Math.max(32, Math.floor((safeWidth - 48) / 8))
  const pendingLayoutPlan = pendingItem?.kind === 'system'
    ? pendingItem.details?.projectionPendingLayoutPlan as ChatTurnLayoutPlan | undefined
    : undefined
  if (pendingLayoutPlan?.version === CHAT_TURN_LAYOUT_PLAN_VERSION) {
    return pendingLayoutPlan.height + steeringHeight
  }
  return estimateAgentItemHeight(pendingItem, agentCharactersPerLine, includeAgentRunActions) + steeringHeight
}

export function estimateTurnGroupHeight<TUser extends ChatTranscriptUserEntry>(
  group: TurnGroup<TUser>,
  viewportWidth: number,
  hasModelChangeDivider: boolean,
  includeAgentRunActions: boolean,
): number {
  const safeWidth = Math.max(320, viewportWidth || 760)
  let height = getCachedChatUserMessageHeight(group.userEntry, safeWidth)

  if (group.agentItem) {
    height += estimateProjectionPlaceholderHeight(group, safeWidth, includeAgentRunActions) ?? 0
  }
  if (hasModelChangeDivider) height += 52
  return group.agentItem
    ? Math.max(120, Math.ceil(height))
    : Math.max(MIN_MEASURED_TURN_GROUP_HEIGHT_PX, Math.ceil(height))
}

export function agentItemMeasurementIdentity(item: AgentEventItem): string {
  switch (item.kind) {
    case 'assistant':
      return `${item.kind}:${item.key}:${item.isFinal ? item.text.length : 'streaming'}`
    case 'thinking':
      return `${item.kind}:${item.key}:${item.isComplete ? item.text.length : 'streaming'}:${item.children?.length ?? 0}`
    case 'tool':
      return `${item.kind}:${item.key}:${item.status}:${item.streamingContent?.length ?? 0}:${item.contentHistory?.length ?? 0}`
    case 'explore':
      return `${item.kind}:${item.key}:${item.items.length}:${item.optimisticActive ? 1 : 0}`
    case 'interleaved-explore':
      return `${item.kind}:${item.key}:${item.items.length}:${item.isActive ? 1 : 0}`
    case 'system': {
      const pendingLayoutPlan = item.details?.projectionPendingLayoutPlan as ChatTurnLayoutPlan | undefined
      const layoutIdentity = pendingLayoutPlan?.version === CHAT_TURN_LAYOUT_PLAN_VERSION
        ? `${pendingLayoutPlan.version}:${pendingLayoutPlan.width}:${pendingLayoutPlan.height}:${pendingLayoutPlan.includeAgentRunActions ? 1 : 0}`
        : 'no-layout'
      return `${item.kind}:${item.key}:${item.message.length}:${item.display ?? ''}:${item.details?.steeringSource ?? ''}:${layoutIdentity}`
    }
    case 'error':
      return `${item.kind}:${item.key}:${item.message.length}`
    case 'log':
      return `${item.kind}:${item.key}:${item.text.length}`
  }
}

export function turnGroupMeasurementIdentity<TUser extends ChatTranscriptUserEntry>(
  group: TurnGroup<TUser>,
  hasModelChangeDivider: boolean,
): string {
  return [
    group.userEntry.key,
    group.userEntry.text.length,
    hasModelChangeDivider ? 1 : 0,
    ...group.intraTurnUserEntries.map((entry) => `${entry.key}:${entry.text.length}`),
    ...(group.agentItem?.entry.items.map(agentItemMeasurementIdentity) ?? []),
  ].join('|')
}

export function prepareTurnGroup<TUser extends ChatTranscriptUserEntry>(
  group: TurnGroup<TUser>,
  width: number,
  includeAgentRunActions: boolean,
): TurnGroup<TUser> {
  const agent = group.agentItem
  if (!agent || !agent.entry.items.some(item => item.kind === 'system')) return group
  // Classify legacy steering replies before compiling pending geometry.
  const entry = resolveChatTurnSteeringPresentation(agent.entry, group.intraTurnUserEntries)
  let items: AgentEventItem[] | undefined
  entry.items.forEach((item, index) => {
    if (item.kind !== 'system' || item.details?.projectionPending !== true) return
    const source = item.details.projectionPendingRenderSource as ChatTurnRenderSource | undefined
    if (!source) return
    const plan = getCachedChatTurnLayoutPlanFromSource(source, Math.max(320, width || 760), {
      includeAgentRunActions,
    })
    items ??= entry.items.slice()
    items[index] = { ...item, details: { ...item.details, projectionPendingLayoutPlan: plan } }
  })
  if (!items && entry === agent.entry) return group
  return { ...group, agentItem: { kind: 'agent', entry: items ? { ...entry, items } : entry } }
}

export function mergeAgentRunIntoTurn(
  existing: { kind: 'agent'; entry: AgentRunEntry } | undefined,
  next: { kind: 'agent'; entry: AgentRunEntry },
): { kind: 'agent'; entry: AgentRunEntry } {
  if (!existing) return { kind: 'agent', entry: next.entry }

  const turnId = next.entry.turnId ?? existing.entry.turnId
  return {
    kind: 'agent',
    entry: {
      ...existing.entry,
      ...next.entry,
      ...(turnId ? { turnId } : {}),
      items: [...existing.entry.items, ...next.entry.items],
    },
  }
}
