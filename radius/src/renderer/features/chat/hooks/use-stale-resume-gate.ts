// Pre-submit stale-resume gate.
//
// Mirrors the Claude Code CLI's interactive stale-session warning (which never
// crosses the SDK wire): before dispatching a send, the composer asks the main
// process whether resuming this conversation would re-ingest a large, cold
// transcript billed against subscription usage limits. When it would, the send
// is held and a confirmation card renders above the composer.
//
// The hook is transport- and surface-agnostic: callers supply the advice call,
// the dismissal call, and what "proceed" / "summarize first" do with the held
// send. `held` is opaque to the hook.

import * as React from 'react'

import type { ChatInputPreSendNoticeFeature } from '@inspector/chat-ui'
import type {
  BrowserShellChatResumeAdviceRequest,
  BrowserShellChatResumeAdviceResponse,
  BrowserShellChatResumeWarningDismissRequest,
} from '@shared/chat/contracts'

const OPTION_SUMMARIZE = 'resume-from-summary'
const OPTION_PROCEED = 'resume-as-is'
const OPTION_NEVER = 'dont-ask-again'

/** CLI-parity age label: 12m / 3h 5m / 2d 4h. */
export function formatStaleSessionAge(idleMinutes: number): string {
  const minutes = Math.max(0, Math.floor(idleMinutes))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    const remainderMinutes = minutes % 60
    return remainderMinutes === 0 ? `${hours}h` : `${hours}h ${remainderMinutes}m`
  }
  const days = Math.floor(hours / 24)
  const remainderHours = hours % 24
  return remainderHours === 0 ? `${days}d` : `${days}d ${remainderHours}h`
}

export function formatStaleSessionTokens(tokens: number): string {
  if (tokens >= 1_000 && Math.round(tokens / 1_000) < 1_000) return `${Math.round(tokens / 1_000)}k`
  if (tokens >= 1_000) return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  return `${Math.max(0, Math.round(tokens))}`
}

interface HeldStaleSend<T> {
  held: T
  provider: string
  advice: BrowserShellChatResumeAdviceResponse
}

export interface UseStaleResumeGateOptions<T> {
  requestAdvice: (
    request: BrowserShellChatResumeAdviceRequest,
  ) => Promise<BrowserShellChatResumeAdviceResponse | null | undefined>
  dismissWarning: (request: BrowserShellChatResumeWarningDismissRequest) => Promise<unknown>
  /** Re-dispatch the held send, bypassing the gate. */
  onProceed: (held: T) => void
  /** Compact the session (send `summarizeCommand`), then deliver the held send. */
  onSummarizeFirst: (held: T, summarizeCommand: string) => void
}

export interface StaleResumeGate<T> {
  /**
   * Evaluate a send about to dispatch. Resolves true when the send was held
   * (caller must stop; the card takes over) and false to proceed. Fails open
   * on any transport/advisor error. Also resolves true, without holding, when
   * a warning is due but `cancel` ran while the advice was looked up.
   */
  gate: (held: T, conversationId: string, provider: string) => Promise<boolean>
  /** ChatInput `preSendNotice` feature for the currently held send, if any. */
  notice: ChatInputPreSendNoticeFeature | false
  /**
   * Give up the held send and close the warning. Surfaces call this when the
   * composer's draft changes: the held send was made from the draft as it
   * was, and delivering it later would either clear what the user has written
   * since or go out with attachments it was not sent with. Sending the edited
   * draft brings the warning back. A no-op when nothing is held.
   */
  cancel: () => void
}

export function useStaleResumeGate<T>(options: UseStaleResumeGateOptions<T>): StaleResumeGate<T> {
  const { requestAdvice, dismissWarning, onProceed, onSummarizeFirst } = options
  const [pending, setPending] = React.useState<HeldStaleSend<T> | null>(null)

  // Advances on every `cancel`, so an advice request that was out across one
  // can tell the draft it asked about is gone.
  const cancelEpochRef = React.useRef(0)

  const gate = React.useCallback(async (held: T, conversationId: string, provider: string) => {
    if (!conversationId || !provider) return false
    const cancelEpoch = cancelEpochRef.current
    let advice: BrowserShellChatResumeAdviceResponse | null | undefined
    try {
      advice = await requestAdvice({ conversationId, provider })
    } catch {
      return false
    }
    if (!advice?.warn) return false
    // The draft changed while the advice was looked up. Showing the warning
    // now would hold a send the composer no longer matches, so the send is
    // stopped instead; the user sends again from what is there. A send that
    // needs no warning is not affected: it goes out as it always did.
    if (cancelEpochRef.current !== cancelEpoch) return true
    setPending({ held, provider, advice })
    return true
  }, [requestAdvice])

  const notice = React.useMemo<ChatInputPreSendNoticeFeature | false>(() => {
    if (!pending) return false
    const { advice, provider, held } = pending
    const summarizeCommand = advice.summarizeCommand
    const resolve = () => setPending(null)
    return {
      visible: true,
      title: `This session is ${formatStaleSessionAge(advice.idleMinutes ?? 0)} old and ~${formatStaleSessionTokens(advice.estimatedTokens ?? 0)} tokens.`,
      description: summarizeCommand
        ? 'Resuming the full session will consume a substantial portion of your usage limits. We recommend resuming from a summary.'
        : 'Resuming the full session will consume a substantial portion of your usage limits.',
      options: [
        ...(summarizeCommand
          ? [{
              id: OPTION_SUMMARIZE,
              label: 'Resume from summary (recommended)',
              description: `Runs ${summarizeCommand} before your message`,
            }]
          : []),
        { id: OPTION_PROCEED, label: 'Resume full session as-is' },
        { id: OPTION_NEVER, label: "Don't ask me again" },
      ],
      onSelect: (id: string) => {
        if (id === OPTION_SUMMARIZE && summarizeCommand) {
          resolve()
          onSummarizeFirst(held, summarizeCommand)
          return
        }
        if (id === OPTION_NEVER) {
          resolve()
          void dismissWarning({ provider }).catch(() => undefined)
          onProceed(held)
          return
        }
        if (id === OPTION_PROCEED) {
          resolve()
          onProceed(held)
        }
      },
      onDismiss: resolve,
    }
  }, [dismissWarning, onProceed, onSummarizeFirst, pending])

  const cancel = React.useCallback(() => {
    cancelEpochRef.current += 1
    setPending(null)
  }, [])

  return { gate, notice, cancel }
}
