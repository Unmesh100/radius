import { rendererChatRuntimeService } from '@renderer/features/chat/host/renderer-chat-runtime-service'
import { browserShellTabExtrasStore } from '@renderer/features/tabs/state/tab-extras-store'
import { runtimeModelIconName } from '@shared/chat/runtime-model-icon'
import { rendererChatConversationService } from '@renderer/features/chat/host/renderer-chat-conversation-service'
import { rendererChatHostStore } from '@renderer/features/chat/host/renderer-chat-host-store'
import type { BrowserShellChatHostState } from '@renderer/features/chat/host/browser-shell-chat-host-state'
import type { NativeBrowserShellTabsSource } from '@renderer/features/native-shell/native-browser-shell-tabs-source'
import { rendererProfilesStore, type RendererProfilesSnapshot } from '@renderer/features/profiles/state/renderer-profiles-store'
import {
  rendererAppearanceStore,
  resolveAppearanceSnapshotForMode,
} from '@renderer/shared/appearance/renderer-appearance-store'
import type { AppearanceSnapshot } from '@shared/appearance/contracts'
import { isChatPageUrl, parseChatPageUrl } from '@shared/chat/chat-url'
import { resolveProfileColor } from '@shared/profiles/palette'
import {
  terminalTabCommandRunningStore,
} from '@renderer/features/terminal/terminal-tab-command-store'
import {
  terminalTabDisplayStore,
  type TerminalTabDisplayState,
} from '@renderer/features/terminal/terminal-tab-display-store'
import type { BrowserTabDisplayMetadata } from '../lib/browser-tab-display-metadata'
import { tabDiscardProtectionReason } from '../lib/chat-tab-discard-protection'
import {
  deriveChatTabDisplayMetadata,
  deriveFileViewerTabDisplayMetadata,
  deriveProjectGitDiffTabDisplayMetadata,
} from '../lib/chat-tab-display-title'
import { deriveProjectSettingsTabDisplayMetadata } from '../lib/project-settings-tab-display-metadata'
import {
  applyTerminalDisplayToTabMetadata,
  deriveTerminalTabDisplayMetadataForTab,
} from '../lib/terminal-tab-display-title'
import {
  projectGitDiffTabStatsStore,
  type ProjectGitDiffTabStats,
} from '../state/project-git-diff-tab-stats-store'
import { rendererTabDisplayMetadataStore } from '../state/renderer-tab-display-metadata-store'
import { inspectorClient, readHostChatInspector } from '@renderer/features/chat/inspector/inspector-client'
import { chatTabIndicators } from '@shared/chat/inspector'

type TabDisplaySource = Pick<NativeBrowserShellTabsSource, 'getSnapshot' | 'subscribe'>

interface TabDisplayStateSource<T> {
  getSnapshot: () => T
  subscribe: (listener: () => void) => () => void
}

export interface RendererTabDisplayMetadataBinding {
  setTabAutoDiscardable: (tabId: number, autoDiscardable: boolean) => boolean
}

export interface RendererTabDisplayMetadataDependencies {
  runtime?: Pick<typeof rendererChatRuntimeService, 'getRuntimeSelectionForTab' | 'subscribe'>
  tabExtras?: Pick<typeof browserShellTabExtrasStore, 'subscribe'>
  inspector?: (conversationId: string) => ReturnType<typeof inspectorClient>
  appearance: TabDisplayStateSource<AppearanceSnapshot>
  chat: TabDisplayStateSource<BrowserShellChatHostState>
  clearConversationFaviconStatus: (conversationId: string) => void
  diffStats: TabDisplayStateSource<Record<number, ProjectGitDiffTabStats | undefined>>
  displayMetadata: {
    prune: (liveTabIds: ReadonlySet<number>) => boolean
    set: (tabId: number, metadata: BrowserTabDisplayMetadata | null) => boolean
  }
  profiles: TabDisplayStateSource<RendererProfilesSnapshot>
  terminalCommandRunning: TabDisplayStateSource<ReadonlyMap<number, boolean>>
  terminalDisplay: TabDisplayStateSource<ReadonlyMap<number, TerminalTabDisplayState>>
}

const DEFAULT_DEPENDENCIES: RendererTabDisplayMetadataDependencies = {
  runtime: rendererChatRuntimeService,
  tabExtras: browserShellTabExtrasStore,
  inspector: conversationId => inspectorClient(readHostChatInspector, conversationId),
  appearance: rendererAppearanceStore,
  chat: rendererChatHostStore,
  clearConversationFaviconStatus: (conversationId) => {
    rendererChatConversationService.setConversationFaviconStatus(conversationId, null)
  },
  diffStats: projectGitDiffTabStatsStore,
  displayMetadata: rendererTabDisplayMetadataStore,
  profiles: rendererProfilesStore,
  terminalCommandRunning: terminalTabCommandRunningStore,
  terminalDisplay: terminalTabDisplayStore,
}

/** Projects semantic tab title/favicon/discard state without component effects. */
export class RendererTabDisplayMetadataService {
  private owner: object | null = null
  private source: TabDisplaySource | null = null
  private binding: RendererTabDisplayMetadataBinding | null = null
  private releases: Array<() => void> = []
  private previousActiveTabId: number | null = null
  private hasSeenActiveTab = false
  private refreshing = false
  private refreshPending = false
  private inspectorSubscriptions = new Map<string, { release: () => void; client: ReturnType<typeof inspectorClient> }>()

  constructor(private readonly dependencies = DEFAULT_DEPENDENCIES) {}

  bind(
    owner: object,
    source: TabDisplaySource,
    binding: RendererTabDisplayMetadataBinding,
  ): void {
    if (this.owner !== owner || this.source !== source) {
      this.stop()
      this.owner = owner
      this.source = source
      this.binding = binding
      const activeTabId = this.activeTabId(source)
      this.previousActiveTabId = activeTabId
      this.hasSeenActiveTab = activeTabId !== null
      this.releases = [
        source.subscribe(this.refresh),
        this.dependencies.appearance.subscribe(this.refresh),
        this.dependencies.chat.subscribe(this.refresh),
        this.dependencies.diffStats.subscribe(this.refresh),
        this.dependencies.profiles.subscribe(this.refresh),
        this.dependencies.terminalCommandRunning.subscribe(this.refresh),
        this.dependencies.terminalDisplay.subscribe(this.refresh),
      ]
      if (this.dependencies.runtime) this.releases.push(this.dependencies.runtime.subscribe(this.refresh))
      if (this.dependencies.tabExtras) this.releases.push(this.dependencies.tabExtras.subscribe(this.refresh))
    } else {
      this.binding = binding
    }
    this.refresh()
  }

  release(owner: object): boolean {
    if (this.owner !== owner) return false
    this.stop()
    return true
  }

  private activeTabId(source: TabDisplaySource): number | null {
    const snapshot = source.getSnapshot()
    return snapshot.activeTabId ?? snapshot.tabs.find((tab) => tab.active)?.tabId ?? null
  }

  private readonly refresh = (): void => {
    if (this.refreshing) {
      this.refreshPending = true
      return
    }
    this.refreshing = true
    try {
      do {
        this.refreshPending = false
        this.refreshOnce()
      } while (this.refreshPending)
    } finally {
      this.refreshing = false
    }
  }

  private refreshOnce(): void {
    const source = this.source
    const binding = this.binding
    if (!this.owner || !source || !binding) return
    const snapshot = source.getSnapshot()
    const activeTabId = snapshot.activeTabId
      ?? snapshot.tabs.find((tab) => tab.active)?.tabId
      ?? null
    const chat = this.dependencies.chat.getSnapshot()
    const diffStatsByTabId = this.dependencies.diffStats.getSnapshot()
    const terminalCommandRunningByTabId = this.dependencies.terminalCommandRunning.getSnapshot()
    const terminalDisplayByTabId = this.dependencies.terminalDisplay.getSnapshot()
    const profile = this.dependencies.profiles.getSnapshot().currentProfile
    const effectiveTheme = resolveAppearanceSnapshotForMode(
      this.dependencies.appearance.getSnapshot(),
      profile?.offTheRecord === true ? 'private' : 'standard',
    ).resolvedTheme
    const faviconBadgeColor = resolveProfileColor(profile).hex
    const liveChats = new Set(snapshot.tabs.flatMap(tab => { const id = parseChatPageUrl(tab.url); return id ? [id] : [] }))
    for (const [id, subscription] of this.inspectorSubscriptions) {
      if (!liveChats.has(id)) { subscription.release(); this.inspectorSubscriptions.delete(id) }
    }
    for (const id of liveChats) {
      if (this.dependencies.inspector && !this.inspectorSubscriptions.has(id)) {
        const client = this.dependencies.inspector(id)
        this.inspectorSubscriptions.set(id, { client, release: client.subscribe(this.refresh) })
      }
    }

    for (const tab of snapshot.tabs) {
      const chatId = parseChatPageUrl(tab.url)
      const protectionReason = tabDiscardProtectionReason({
        active: tab.tabId === activeTabId,
        chatFaviconStatus: chatId ? chat.conversationFaviconStatusById[chatId] : null,
        pinned: tab.pinned,
        terminalCommandRunning: terminalCommandRunningByTabId.get(tab.tabId) === true,
      })
      const autoDiscardable = protectionReason === null
      if (tab.autoDiscardable !== autoDiscardable) {
        binding.setTabAutoDiscardable(tab.tabId, autoDiscardable)
      }

      const terminalDisplay = terminalDisplayByTabId.get(tab.tabId) ?? null
      // Existing chats may restore their tab before their saved runtime arrives.
      const selection = chatId
        ? chat.runtimeByConversationId[chatId]
        : isChatPageUrl(tab.url) ? this.dependencies.runtime?.getRuntimeSelectionForTab(tab.tabId) : undefined
      const metadata =
        deriveTerminalTabDisplayMetadataForTab(tab, {
          faviconTheme: effectiveTheme,
          terminalDisplay,
        }) ??
        deriveProjectSettingsTabDisplayMetadata(tab.url, {
          faviconTheme: effectiveTheme,
        }) ??
        applyTerminalDisplayToTabMetadata(
          deriveChatTabDisplayMetadata(tab.url, {
            appIcon: selection && runtimeModelIconName(selection),
            conversationsByScopeId: chat.conversationsByScopeId,
            conversationFaviconStatusById: chat.conversationFaviconStatusById,
            conversationHoverPreviewTextById: chat.conversationHoverPreviewTextById,
            conversationHistoryByScopeId: chat.conversationHistoryByScopeId,
            faviconBadgeColor,
            faviconTheme: effectiveTheme,
            projectsById: chat.projectsById,
          }),
          terminalDisplay,
        ) ??
        deriveProjectGitDiffTabDisplayMetadata(tab.url, tab.tabId, {
          diffStatsByTabId,
        }, tab.title) ??
        deriveFileViewerTabDisplayMetadata(tab.url, { faviconTheme: effectiveTheme })
      const inspector = chatId ? this.inspectorSubscriptions.get(chatId)?.client.getSnapshot() : undefined
      const indicators = inspector?.snapshot ? chatTabIndicators(inspector.snapshot) : null
      this.dependencies.displayMetadata.set(tab.tabId, indicators ? { ...metadata, chatIndicators: indicators } : metadata)
    }
    this.dependencies.displayMetadata.prune(new Set(snapshot.tabs.map((tab) => tab.tabId)))

    const previousActiveTabId = this.previousActiveTabId
    const tabIdsToAcknowledge = new Set<number>()
    if (previousActiveTabId !== activeTabId) {
      this.previousActiveTabId = activeTabId
      if (!this.hasSeenActiveTab) {
        this.hasSeenActiveTab = activeTabId !== null
        return
      }
      if (activeTabId !== null) this.hasSeenActiveTab = true
      if (previousActiveTabId !== null) tabIdsToAcknowledge.add(previousActiveTabId)
    }
    if (activeTabId !== null) tabIdsToAcknowledge.add(activeTabId)

    for (const tabId of tabIdsToAcknowledge) {
      const chatId = parseChatPageUrl(
        snapshot.tabs.find((tab) => tab.tabId === tabId)?.url,
      )
      if (chatId && chat.conversationFaviconStatusById[chatId] === 'done') {
        this.dependencies.clearConversationFaviconStatus(chatId)
      }
    }
  }

  private stop(): void {
    for (const subscription of this.inspectorSubscriptions.values()) subscription.release()
    this.inspectorSubscriptions.clear()
    for (const release of this.releases.splice(0)) release()
    this.owner = null
    this.source = null
    this.binding = null
    this.previousActiveTabId = null
    this.hasSeenActiveTab = false
    this.refreshing = false
    this.refreshPending = false
  }
}

export const rendererTabDisplayMetadataService = new RendererTabDisplayMetadataService()
