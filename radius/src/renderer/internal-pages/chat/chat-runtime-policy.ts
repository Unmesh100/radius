import type { BrowserShellRuntimeSelection } from '@shared/chat/contracts'
import type { ChatPageSnapshot } from '@shared/internal-pages/contracts/chat'

interface RuntimeSources {
  resolvedChatId: string | null
  snapshot: Pick<ChatPageSnapshot, 'runtime'> | null
  defaultRuntime: BrowserShellRuntimeSelection
  runtimeDefaultsAuthoritative: boolean
  rememberedChatRuntime: BrowserShellRuntimeSelection | null
  localRuntimeOverride: BrowserShellRuntimeSelection | null
  firstSubmitRuntime: BrowserShellRuntimeSelection | null
}

/** A model may be displayed before the host authorizes using it for a send. */
export function resolveChatPageRuntime({
  resolvedChatId, snapshot, defaultRuntime, runtimeDefaultsAuthoritative,
  rememberedChatRuntime, localRuntimeOverride, firstSubmitRuntime,
}: RuntimeSources) {
  const snapshotRuntime = snapshot?.runtime
  // First-submit and conversation revisions belong to different scopes.
  // Hold the submitted model until useFirstSubmitRuntime observes its acknowledgment.
  const newerOverride = localRuntimeOverride && (
    !snapshotRuntime || (localRuntimeOverride.revision ?? -1) > (snapshotRuntime.revision ?? -1)
  )
  const runtime = firstSubmitRuntime
    ?? (newerOverride ? localRuntimeOverride : snapshotRuntime)
    ?? rememberedChatRuntime
    ?? defaultRuntime

  // An existing chat must not save a remembered or default choice over the
  // host's selection while waiting for its first snapshot.
  const sendsOwnChoice = Boolean(firstSubmitRuntime || localRuntimeOverride)
  const presentingRememberedRuntime = !snapshotRuntime && !sendsOwnChoice && rememberedChatRuntime !== null
  const awaitingChatSnapshot = Boolean(resolvedChatId) && !snapshot && !sendsOwnChoice
  const runtimeSelectionAuthoritative = Boolean(snapshotRuntime)
    || (runtimeDefaultsAuthoritative && !presentingRememberedRuntime && !awaitingChatSnapshot)
  return { runtime, runtimeSelectionAuthoritative }
}
