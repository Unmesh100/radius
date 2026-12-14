import { resolveChatPageRuntime } from './chat-runtime-policy'
import { recordChatCreationSeedCheck } from './creation-monitoring'
import { chatCreationSeed } from './creation-bootstrap'
import type { ChatInputModelSelection } from '@inspector/chat-ui'
import React from 'react'
import { runtimeSelectionValuesEqual, useFirstSubmitRuntime } from './use-first-submit-runtime'
import {
  clearStagedNewtabPresentationSeed, readStagedNewtabPresentationSeed, stageNewtabPresentationSeed,
} from '@shared/internal-pages/newtab-presentation-seed'
import type { BrowserShellRuntimeSelection } from '@shared/chat/contracts'
import { newtabPresentationSeedWithRuntimePatch } from '@renderer/features/tabs/runtime/newtab-presentation-seed'
import {
  resolveBrowserShellRuntimeSelection,
  resolveBrowserShellRuntimeSelectionForModelSelection,
} from '@renderer/features/chat/runtime/browser-shell-runtime-selection'
import { capabilitiesForRuntimeProvider } from '@renderer/features/chat/runtime/browser-shell-runtime-providers'
import { debugHarnessSelection } from '@renderer/features/chat/debug/harness-selection-debug-log'
import {
  BOOTSTRAP_PRESENTATION_SEED, BOOT_CHAT_RUNTIME, getPresentationSeedStorage,
} from './chat-runtime-seeds'
import type { ChatPageBridge } from './use-chat-page-bridge'

export type ChatRuntimeSelection = ReturnType<typeof useChatRuntimeSelection>

export function useChatRuntimeSelection({ bridge }: {
  bridge: ChatPageBridge
}) {
  const {
    newtabGlobalSnapshot, snapshot, resolvedChatId, runtimeDefaultsAuthoritative, postChatCommand,
    context,
  } = bridge

  // Host-resolved seed (last-used selection when valid, else catalog default),
  // pushed on the global snapshot so both start surfaces agree.
  const defaultRuntime = newtabGlobalSnapshot.defaultRuntimeSelection
  const [firstSubmitRuntime, setFirstSubmitRuntime] = useFirstSubmitRuntime(
    snapshot?.route.chatId ?? null, snapshot?.runtime,
  )
  const [startRuntimeOverride, setStartRuntimeOverride] =
    React.useState<BrowserShellRuntimeSelection | null>(() =>
      chatCreationSeed?.runtimeInherited && BOOTSTRAP_PRESENTATION_SEED
        ? BOOTSTRAP_PRESENTATION_SEED.runtime.selection : null)
  const [conversationRuntimeOverride, setConversationRuntimeOverride] =
    React.useState<{ chatId: string; runtime: BrowserShellRuntimeSelection } | null>(null)
  React.useEffect(() => {
    setConversationRuntimeOverride((current) => {
      if (!current || current.chatId === resolvedChatId) return current
      return null
    })
  }, [resolvedChatId])
  const localRuntimeOverride = conversationRuntimeOverride?.chatId === resolvedChatId
    ? conversationRuntimeOverride.runtime
    // The first snapshot can still carry the default model. Keep this surface's
    // selection until the host acknowledges it, including across first-submit
    // route adoption. Genuine conversation switches clear it above.
    : startRuntimeOverride
  // Until the host answers, an existing chat keeps the runtime it last
  // presented instead of flashing the shared new-chat default.
  const rememberedChatRuntime = BOOT_CHAT_RUNTIME && BOOT_CHAT_RUNTIME.chatId === (resolvedChatId ?? null)
    ? BOOT_CHAT_RUNTIME.runtime.selection : null
  const { runtime, runtimeSelectionAuthoritative } = resolveChatPageRuntime({
    resolvedChatId, snapshot, defaultRuntime, runtimeDefaultsAuthoritative,
    rememberedChatRuntime, localRuntimeOverride, firstSubmitRuntime,
  })

  React.useEffect(() => {
    debugHarnessSelection('internal-chat:runtime-presented', {
      chatId: resolvedChatId, provider: runtime.provider, model: runtime.model,
      intelligenceLevel: runtime.intelligenceLevel, speed: runtime.speed,
      inherited: chatCreationSeed?.runtimeInherited === true,
    })
  }, [resolvedChatId, runtime.provider, runtime.model, runtime.intelligenceLevel, runtime.speed])
  const stageNextTabRuntimeDefaults = React.useCallback((
    patch: Partial<BrowserShellRuntimeSelection>,
  ) => {
    if (!BOOTSTRAP_PRESENTATION_SEED) return
    const presentationSeed = newtabPresentationSeedWithRuntimePatch(
      BOOTSTRAP_PRESENTATION_SEED,
      { ...runtime, ...patch },
    )
    stageNewtabPresentationSeed(getPresentationSeedStorage(), presentationSeed)
  }, [runtime])
  React.useEffect(() => {
    if (!runtimeDefaultsAuthoritative) return
    const storage = getPresentationSeedStorage()
    const stagedSeed = readStagedNewtabPresentationSeed(storage, {
      profileId: BOOTSTRAP_PRESENTATION_SEED?.profile.id,
    })
    if (!stagedSeed) return
    if (!runtimeSelectionValuesEqual(stagedSeed.runtime.selection, defaultRuntime)) return
    clearStagedNewtabPresentationSeed(storage, stagedSeed.generation)
  }, [defaultRuntime, runtimeDefaultsAuthoritative])
  React.useEffect(() => {
    const snapshotRuntime = snapshot?.runtime
    if (!snapshotRuntime) return
    setStartRuntimeOverride((current) => {
      if (!current) return current
      const currentRevision = current.revision ?? -1
      const snapshotRevision = snapshotRuntime.revision ?? -1
      if (snapshotRevision < currentRevision) return current
      if (!runtimeSelectionValuesEqual(snapshotRuntime, current)) return current
      return null
    })
    setConversationRuntimeOverride((current) => {
      if (!current || current.chatId !== resolvedChatId) return current
      const currentRevision = current.runtime.revision ?? -1
      const snapshotRevision = snapshotRuntime.revision ?? -1
      if (snapshotRevision < currentRevision) return current
      if (!runtimeSelectionValuesEqual(snapshotRuntime, current.runtime)) return current
      return null
    })
  }, [resolvedChatId, snapshot?.runtime])

  React.useEffect(() => {
    if (!chatCreationSeed?.runtimeInherited || !snapshot?.runtime || !BOOTSTRAP_PRESENTATION_SEED) return
    const expected = BOOTSTRAP_PRESENTATION_SEED.runtime.selection
    const actual = snapshot.runtime
    recordChatCreationSeedCheck('runtime', expected.provider === actual.provider && expected.model === actual.model
      && expected.intelligenceLevel === actual.intelligenceLevel && expected.speed === actual.speed)
  }, [snapshot?.runtime])

  const applyOptimisticRuntimePatch = React.useCallback((
    patch: Partial<BrowserShellRuntimeSelection>,
    source: string,
  ) => {
    if (chatCreationSeed?.runtimeInherited) recordChatCreationSeedCheck('runtime', null)
    setFirstSubmitRuntime(null)
    const base = runtime
    const revision = (base.revision ?? 0) + 1
    const nextRuntime = resolveBrowserShellRuntimeSelection({
      patch: {
        ...base,
        ...patch,
        revision,
      },
    })
    debugHarnessSelection('internal-chat:optimistic-runtime-selected', {
      source,
      chatId: resolvedChatId,
      previousProvider: base.provider,
      previousModel: base.model,
      previousRevision: base.revision ?? null,
      nextProvider: nextRuntime.provider,
      nextModel: nextRuntime.model,
      nextRevision: nextRuntime.revision ?? null,
      credentialSource: nextRuntime.credentialSource ?? null,
      chatMode: nextRuntime.chatMode ?? 'agent',
    })
    if (resolvedChatId) {
      setConversationRuntimeOverride({ chatId: resolvedChatId, runtime: nextRuntime })
      return
    }
    setStartRuntimeOverride(nextRuntime)
    postChatCommand({
      type: 'select-start-runtime',
      runtime: nextRuntime,
      ...(source === 'model' || source === 'intelligence' || source === 'speed' ? { userPick: true } : {}),
    })
  }, [postChatCommand, resolvedChatId, runtime, setFirstSubmitRuntime])

  const capabilities = context?.capabilities ?? capabilitiesForRuntimeProvider(runtime.provider)

  const runtimeForModelSelection = React.useCallback((
    selection?: ChatInputModelSelection,
  ): BrowserShellRuntimeSelection => {
    const nextRuntime = resolveBrowserShellRuntimeSelectionForModelSelection({
      runtime,
      selection,
    })

    if (
      nextRuntime.provider !== runtime.provider
      || nextRuntime.model !== runtime.model
      || nextRuntime.credentialSource !== runtime.credentialSource
    ) {
      debugHarnessSelection('internal-chat:content-runtime-override', {
        chatId: resolvedChatId,
        previousProvider: runtime.provider,
        previousModel: runtime.model,
        previousCredentialSource: runtime.credentialSource ?? null,
        nextProvider: nextRuntime.provider,
        nextModel: nextRuntime.model,
        nextCredentialSource: nextRuntime.credentialSource ?? null,
        selection,
      })
    }

    return nextRuntime
  }, [resolvedChatId, runtime])

  return {
    firstSubmitRuntime, setFirstSubmitRuntime, setStartRuntimeOverride, localRuntimeOverride,
    rememberedChatRuntime, runtime, runtimeSelectionAuthoritative, stageNextTabRuntimeDefaults,
    applyOptimisticRuntimePatch, capabilities, runtimeForModelSelection,
  }
}
