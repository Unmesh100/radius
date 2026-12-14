import * as React from 'react'

import {
  SurfaceChatTurnRuntime,
  type SurfaceRichTurnIntentOptions,
  type SurfaceChatTurns,
} from './surface-chat-turn-runtime'

export type { SurfaceChatTurns }

export type SurfaceChatTurnsController = SurfaceChatTurns & {
  preloadLayoutPlans: (
    turnIndexes: readonly number[],
    options?: Pick<SurfaceRichTurnIntentOptions, 'layoutWidth' | 'includeAgentRunActions'>,
  ) => Promise<number>
  ensureRichTurns: (
    turnIndexes: readonly number[],
    options?: SurfaceRichTurnIntentOptions,
  ) => Promise<number>
}

/**
 * React binding for the surface chat turn runtime.
 *
 * All of the long-lived stream lifecycle — hydrate, live-turn discovery,
 * subscribe, resume backfill, poll, end, and the don't-resurrect-a-stopped-turn
 * guard — lives in {@link SurfaceChatTurnRuntime}, a plain external store. This
 * hook is just the `useSyncExternalStore` binding plus the effects that forward
 * its props into the runtime, so the component never owns the stream lifecycle
 * (and the runtime stays testable without React).
 *
 * @param chatId          The conversation the surface is rendering, or null.
 * @param activeTurnIdHint The active turn id the host surfaced via snapshot, if
 *                         any. Lets a turn that starts after mount attach
 *                         immediately without polling.
 * @param sessionId       The runtime session the host bound this surface to.
 *                         Scopes active-turn discovery so the surface never
 *                         attaches to another window's run for the same
 *                         conversation.
 * @param activeTurnIndexHint Transcript turn index for the active turn. Lets a
 *                            resubmit prune stale locally-reduced runs before
 *                            the replacement turn streams.
 */
export function useSurfaceChatTurns(
  chatId: string | null,
  activeTurnIdHint: string | null | undefined,
  sessionId: string | null | undefined,
  activeTurnIndexHint?: number | null | undefined,
): SurfaceChatTurnsController {
  const runtimeRef = React.useRef<SurfaceChatTurnRuntime | null>(null)
  if (runtimeRef.current === null) runtimeRef.current = new SurfaceChatTurnRuntime()
  const runtime = runtimeRef.current

  // Conversation lifetime: reset + hydrate on enter, tear down on leave. Keyed
  // on chatId alone — the imperative equivalent of remounting under a `key`.
  React.useEffect(() => {
    runtime.beginConversation(chatId)
    return () => runtime.endConversation()
  }, [runtime, chatId])

  // The host-pushed hint and the session id change within a conversation's life
  // and must not reset the reducer. This effect runs right after
  // beginConversation in the same commit, so it supplies the current hint
  // (beginConversation deliberately clears the previous conversation's) and has
  // the session id in place before the async hydrate resolves.
  React.useEffect(() => {
    runtime.setVolatileInputs(activeTurnIdHint ?? null, sessionId ?? null, activeTurnIndexHint ?? null)
  }, [runtime, activeTurnIdHint, sessionId, activeTurnIndexHint])

  React.useEffect(() => {
    const fonts = typeof document === 'undefined' ? undefined : document.fonts
    if (!fonts) return undefined
    const refreshLayoutPlans = () => runtime.refreshLayoutPlansForFontMetrics()
    fonts.addEventListener('loadingdone', refreshLayoutPlans)
    return () => fonts.removeEventListener('loadingdone', refreshLayoutPlans)
  }, [runtime])

  const snapshot = React.useSyncExternalStore(runtime.subscribe, runtime.getSnapshot)
  return React.useMemo(() => ({
    ...snapshot,
    preloadLayoutPlans: runtime.preloadLayoutPlans,
    ensureRichTurns: runtime.ensureRichTurns,
  }), [runtime, snapshot])
}
