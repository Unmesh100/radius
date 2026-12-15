import { isDocumentHidden } from '../helpers/isDocumentHidden'
import * as React from 'react'

import { AgentStreamingContext } from '../contexts/AgentStreamingContext'

type AgentEventPayloadWrapperProps = {
  item: { kind: string; payload?: unknown; [key: string]: unknown }
  children: React.ReactNode
}

const FADE_IN_DURATION_MS = 150
// Identities of items that have already been shown once in this renderer. An
// item that remounts — because its run was re-keyed, split into a follow-up
// run, re-hydrated from a projection, or culled and scrolled back into view —
// is not arriving; it must not fade again. Bounded so a very long session
// cannot grow it without limit.
const SHOWN_ITEM_IDENTITIES = new Set<string>()
const SHOWN_ITEM_IDENTITIES_CAP = 20_000

/**
 * Stable identity for an item across reductions. Run keys and item keys are
 * positional and change when runs are re-derived, so prefer the ids the
 * harness assigned: the assistant segment id, the tool call id, or the first
 * call id inside an interleaved group. Fall back to the item key.
 */
export function agentItemIdentity(item: AgentEventPayloadWrapperProps['item']): string {
  const record = item as Record<string, unknown>
  const segmentId = typeof record.segmentId === 'string' ? record.segmentId : null
  const callId = typeof record.callId === 'string' ? record.callId : null
  let nestedCallId: string | null = null
  if (Array.isArray(record.items)) {
    for (const child of record.items as Array<Record<string, unknown>>) {
      if (typeof child?.callId === 'string') {
        nestedCallId = child.callId
        break
      }
    }
  }
  const key = typeof record.key === 'string' ? record.key : ''
  return `${item.kind}:${segmentId ?? callId ?? nestedCallId ?? key}`
}

function rememberShown(identity: string): void {
  if (SHOWN_ITEM_IDENTITIES.size < SHOWN_ITEM_IDENTITIES_CAP) SHOWN_ITEM_IDENTITIES.add(identity)
}

export function AgentEventPayloadWrapper({
  item,
  children,
}: AgentEventPayloadWrapperProps) {
  const { isStreaming, itemAnimations } = React.useContext(AgentStreamingContext)
  // Only fade in when the wrapper mounts during an active stream — i.e. a
  // genuinely-new item is arriving — and the user can actually see it. On
  // remounts of content that has already been shown the chat is settled, so
  // no fade. An item that mounts while the document is hidden is never seen
  // arriving either: a hidden page runs no animation frames, so its fade
  // would freeze at opacity 0 and play the moment the tab returns, making
  // already-settled content look like it is arriving again.
  const [shouldAnimate, setShouldAnimate] = React.useState<boolean>(() => {
    const identity = agentItemIdentity(item)
    const canAnimate = itemAnimations?.shouldAnimate(item)
      ?? (SHOWN_ITEM_IDENTITIES.size < SHOWN_ITEM_IDENTITIES_CAP && !SHOWN_ITEM_IDENTITIES.has(identity))
    return isStreaming && canAnimate && !isDocumentHidden()
  })

  React.useLayoutEffect(() => {
    if (children) {
      if (itemAnimations) itemAnimations.remember(item)
      else rememberShown(agentItemIdentity(item))
    }
    if (isDocumentHidden()) setShouldAnimate(false)
  }, [children, item, itemAnimations])

  React.useEffect(() => {
    if (!shouldAnimate) return undefined
    const timeoutId = setTimeout(() => setShouldAnimate(false), FADE_IN_DURATION_MS)
    return () => clearTimeout(timeoutId)
  }, [shouldAnimate])

  // A fade that started right before the tab was hidden is frozen mid-way and
  // would finish on return; drop it instead so the item is simply present.
  React.useEffect(() => {
    if (!shouldAnimate || typeof document === 'undefined') return undefined
    const settle = () => setShouldAnimate(false)
    document.addEventListener('visibilitychange', settle)
    return () => document.removeEventListener('visibilitychange', settle)
  }, [shouldAnimate])

  if (!children) return null

  return (
    <div
      className={`relative w-full ${shouldAnimate ? 'agent-item-fade-in' : ''}`}
      data-agent-event-kind={item.kind}
    >
      {children}
    </div>
  )
}
