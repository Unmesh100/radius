import assert from 'node:assert/strict'
import test from 'node:test'

import type { BrowserShellChatHostState } from '../../src/renderer/features/chat/host/browser-shell-chat-host-state.ts'
import type { NativeBrowserShellTabsSourceSnapshot } from '../../src/renderer/features/native-shell/native-browser-shell-tabs-source.ts'
import type { RendererProfilesSnapshot } from '../../src/renderer/features/profiles/state/renderer-profiles-store.ts'
import type { AppearanceSnapshot } from '../../src/shared/appearance/contracts.ts'
import type { BrowserTabDisplayMetadata } from '../../src/renderer/features/tabs/lib/browser-tab-display-metadata.ts'
import { buildRadiusCoreChatPageUrl } from '../../src/shared/chat/chat-url.ts'
import {
  RendererTabDisplayMetadataService,
  type RendererTabDisplayMetadataDependencies,
} from '../../src/renderer/features/tabs/runtime/renderer-tab-display-metadata-service.ts'

import { PI_RUNTIME_PROVIDER_ID } from '../../src/shared/chat/contracts'
import { getChatAppFavicon } from '../../src/shared/tabs/chat-app-favicon'
import { CLAUDE_CODE_PROVIDER_ID } from '../../src/shared/claude-code/claude-code-runtime'
import { CURSOR_AGENT_PROVIDER_ID } from '../../src/shared/cursor/cursor-agent-runtime'

function stateSource<T>(initial: T) {
  let snapshot = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    publish(next: T) {
      snapshot = next
      for (const listener of listeners) listener()
    },
    listenerCount: () => listeners.size,
  }
}

function chatState(): BrowserShellChatHostState {
  return {
    conversationsByScopeId: {
      global: [
        { id: 'chat-1', label: 'First chat', createdAt: 1, lastUsedAt: 1 },
        { id: 'chat-2', label: 'Second chat', createdAt: 1, lastUsedAt: 1 },
      ],
    },
    runtimeByConversationId: { 'chat-1': { provider: CLAUDE_CODE_PROVIDER_ID } },
    conversationHistoryByScopeId: {},
    projectsById: {},
    conversationFaviconStatusById: {
      'chat-1': 'done',
      'chat-2': 'streaming',
    },
    conversationHoverPreviewTextById: {},
  } as unknown as BrowserShellChatHostState
}

test('tab display metadata service derives chrome and discard protection from window stores', () => {
  const chat = stateSource(chatState())
  const appearance = stateSource<AppearanceSnapshot>({
    preference: 'light',
    resolvedTheme: 'light',
    revision: 1,
  })
  const profiles = stateSource<RendererProfilesSnapshot>({
    ready: true,
    currentProfile: { id: 'default', color: 'purple' } as RendererProfilesSnapshot['currentProfile'],
    profiles: [],
  })
  const diffStats = stateSource<Record<number, { additions: number; deletions: number } | undefined>>({})
  const terminalCommandRunning = stateSource<ReadonlyMap<number, boolean>>(new Map())
  const terminalDisplay = stateSource<ReadonlyMap<number, { title: string | null; cliAppId: null }>>(new Map())
  const cleared: string[] = []
  const metadata = new Map<number, BrowserTabDisplayMetadata | null>()
  const dependencies: RendererTabDisplayMetadataDependencies = {
    appearance,
    runtime: {
      getRuntimeSelectionForTab: () => assert.fail('An existing chat must use its conversation runtime'),
      subscribe: () => () => {},
    },
    chat,
    clearConversationFaviconStatus: (conversationId) => { cleared.push(conversationId) },
    diffStats,
    displayMetadata: {
      prune: () => false,
      set: (tabId, value) => {
        metadata.set(tabId, value)
        return true
      },
    },
    profiles,
    terminalCommandRunning,
    terminalDisplay,
  }
  let sourceListener: (() => void) | null = null
  let activeTabId = 1
  const tabs = [
    {
      tabId: 1,
      url: buildRadiusCoreChatPageUrl('chat-1'),
      active: true,
      pinned: false,
      autoDiscardable: true,
    },
    {
      tabId: 2,
      url: buildRadiusCoreChatPageUrl('chat-2'),
      active: false,
      pinned: false,
      autoDiscardable: true,
    },
    {
      tabId: 3,
      url: 'radius://files/?path=%2Fowned%2Fconfig.toml',
      active: false,
      pinned: false,
      autoDiscardable: true,
    },
  ]
  const source = {
    getSnapshot: () => ({
      activeTabId,
      tabs,
    } as unknown as NativeBrowserShellTabsSourceSnapshot),
    subscribe: (listener: () => void) => {
      sourceListener = listener
      return () => { sourceListener = null }
    },
  }
  const discardable: Array<[number, boolean]> = []
  const service = new RendererTabDisplayMetadataService(dependencies)
  const owner = {}
  service.bind(owner, source, {
    setTabAutoDiscardable: (tabId, value) => {
      discardable.push([tabId, value])
      return true
    },
  })

  assert.deepEqual(discardable, [[2, false]])
  assert.equal(metadata.get(1)?.displayTitle, 'First chat')
  assert.equal(metadata.get(1)?.faviconStatus, 'done')
  assert.equal(metadata.get(1)?.faviconOverride, getChatAppFavicon('claude', true))
  // The restored chat is already streaming, but its runtime has not loaded.
  assert.equal(metadata.get(2)?.faviconStatus, 'streaming')
  assert.equal(metadata.get(2)?.faviconOverride, undefined)
  assert.equal(metadata.get(2)?.displayTitle, 'Second chat')
  assert.deepEqual(cleared, ['chat-1'])
  chat.publish({ ...chat.getSnapshot(), conversationFaviconStatusById: { 'chat-2': 'streaming' } })
  const restoreRuntime = (runtime: BrowserShellChatHostState['runtimeByConversationId'][string]) => {
    const current = chat.getSnapshot()
    chat.publish({ ...current, runtimeByConversationId: { ...current.runtimeByConversationId, 'chat-2': runtime } })
  }
  restoreRuntime({ provider: PI_RUNTIME_PROVIDER_ID })
  assert.equal(metadata.get(2)?.faviconOverride, undefined, 'Pi needs its model to identify the inference provider')
  restoreRuntime({ provider: CURSOR_AGENT_PROVIDER_ID })
  assert.equal(metadata.get(2)?.faviconOverride, getChatAppFavicon('cursor', false))
  assert.equal(metadata.get(1)?.faviconOverride, getChatAppFavicon('claude', false))
  assert.equal(metadata.get(1)?.faviconStatus, undefined)
  assert.equal(metadata.get(3)?.displayTitle, 'config.toml')
  assert.equal(metadata.get(3)?.faviconTheme, 'light')
  appearance.publish({ preference: 'dark', resolvedTheme: 'dark', revision: 2 })
  assert.equal(metadata.get(3)?.faviconTheme, 'dark')
  appearance.publish({ preference: 'light', resolvedTheme: 'light', revision: 3 })
  assert.equal(metadata.get(3)?.faviconTheme, 'light')
  profiles.publish({ ...profiles.getSnapshot(), currentProfile: {
    id: 'private', offTheRecord: true,
  } as RendererProfilesSnapshot['currentProfile'] })
  assert.equal(metadata.get(3)?.faviconTheme, 'dark', 'Private chrome must also get readable file icons')

  activeTabId = 2
  tabs[0] = { ...tabs[0], active: false }
  tabs[1] = { ...tabs[1], active: true }
  sourceListener?.()
  assert.equal(service.release(owner), true)
  assert.equal(sourceListener, null)
  assert.equal(chat.listenerCount(), 0)
  assert.equal(appearance.listenerCount(), 0)
})

test('tab display metadata service preserves the first null-to-active acknowledgement rule', () => {
  const chat = stateSource(chatState())
  const appearance = stateSource<AppearanceSnapshot>({ preference: 'light', resolvedTheme: 'light', revision: 1 })
  const profiles = stateSource<RendererProfilesSnapshot>({ ready: true, currentProfile: null, profiles: [] })
  const diffStats = stateSource<Record<number, { additions: number; deletions: number } | undefined>>({})
  const terminalCommandRunning = stateSource<ReadonlyMap<number, boolean>>(new Map())
  const terminalDisplay = stateSource<ReadonlyMap<number, { title: string | null; cliAppId: null }>>(new Map())
  const cleared: string[] = []
  let activeTabId: number | null = null
  const tabs = [{
    tabId: 1,
    url: buildRadiusCoreChatPageUrl('chat-1'),
    active: false,
    pinned: false,
    autoDiscardable: true,
  }]
  const sourceState = stateSource({
    activeTabId,
    tabs,
  } as unknown as NativeBrowserShellTabsSourceSnapshot)
  const source = {
    getSnapshot: sourceState.getSnapshot,
    subscribe: sourceState.subscribe,
  }
  const service = new RendererTabDisplayMetadataService({
    appearance,
    chat,
    clearConversationFaviconStatus: (conversationId) => { cleared.push(conversationId) },
    diffStats,
    displayMetadata: {
      prune: () => false,
      set: () => false,
    },
    profiles,
    terminalCommandRunning,
    terminalDisplay,
  })
  const owner = {}
  service.bind(owner, source, {
    setTabAutoDiscardable: () => true,
  })
  activeTabId = 1
  tabs[0] = { ...tabs[0], active: true }
  sourceState.publish({
    ...sourceState.getSnapshot(),
    activeTabId,
    tabs,
  })
  assert.deepEqual(cleared, [])
  service.release(owner)
})
