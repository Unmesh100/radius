import * as React from 'react'

import type { AgentItemAnimationState } from '../hooks/useAgentItemAnimationState'

export interface AgentStreamingContextValue {
  isAwaitingAgentEvent: boolean
  isStreaming: boolean
  isCompacting: boolean
  /**
   * A user-initiated /compact turn is pending but its compaction row hasn't
   * streamed in yet — render the compaction divider in the gap, not the
   * "Thinking" planning shimmer.
   */
  isAwaitingCompaction?: boolean
  lastAgentRunKey: string | null
  planningStatusOverride?: string
  itemAnimations?: AgentItemAnimationState
}

const DEFAULT_VALUE: AgentStreamingContextValue = {
  isAwaitingAgentEvent: false,
  isStreaming: false,
  isCompacting: false,
  lastAgentRunKey: null,
}

export const AgentStreamingContext = React.createContext<AgentStreamingContextValue>(DEFAULT_VALUE)
