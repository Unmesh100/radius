import * as React from 'react'
import type { AgentRunEntry } from '@inspector/chat-core'

// A single live root can update independently of the groups before it.
// Replacements, multiple runs for the same turn and background continuations
// use the normal grouping path. Compare every history entry by reference so
// a projection arriving in the middle of the transcript is never missed.
export function useTranscriptRuns(runs: AgentRunEntry[], streamingTurn: number | undefined) {
  const committedHistory = React.useRef<readonly AgentRunEntry[]>([])
  const result = React.useMemo(() => {
    const last = runs.at(-1)
    if (!last || last.origin === 'agent' || last.turnIndex !== streamingTurn || !last.items.length) {
      return { history: runs, live: undefined }
    }
    const previous = committedHistory.current
    let unchanged = previous.length === runs.length - 1
    for (let i = 0; i < runs.length - 1; i++) {
      const run = runs[i]
      if (run.turnIndex >= streamingTurn || (run.parentTurnIndex ?? -1) >= streamingTurn) {
        return { history: runs, live: undefined }
      }
      if (previous[i] !== run) unchanged = false
    }
    return { history: unchanged ? previous : runs.slice(0, -1), live: last }
  }, [runs, streamingTurn])
  React.useLayoutEffect(() => { committedHistory.current = result.history }, [result.history])
  return result
}
