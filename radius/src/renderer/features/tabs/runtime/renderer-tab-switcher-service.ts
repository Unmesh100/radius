import {
  ensureFaviconDataUri,
  getCachedFaviconDataUri,
  prefetchFavicons,
} from '@renderer/shared/lib/favicon-cache'
import { captureActiveTabThumbnail } from '../lib/tab-thumbnails'
import {
  ensureTabPreviewSource,
  getCachedTabPreviewSource,
  hasRealTabPreviewSource,
  isTabPreviewIdentityForTab,
  setLiveCapturedTabPreviewSource,
  type TabPreviewIdentity,
} from '../lib/web-contents-preview'
import { getBrowserTabChromeTitle } from '../lib/browser-tab-title'
import type { TabGroup } from '../groups/tab-groups'
import type {
  TabSlotLeaf,
  TabSlotNode,
  TabSlotView,
} from '../lib/tab-slots'
import type { BrowserTab } from './browser-tab-model'
import type {
  TabSwitcherInputEvent,
  TabSwitcherPreviewLayout,
  TabSwitcherTab,
} from '@shared/tabs/tab-switcher'
import type {
  NativeBrowserShellTabsSource,
  NativeBrowserShellTabsSourceSnapshot,
} from '@renderer/features/native-shell/native-browser-shell-tabs-source'

const MAX_VISIBLE_TABS = 5

interface SwitcherTarget {
  slotId: string
  tabId: number
  focusedCellId: string | null
}

interface SwitcherEntry {
  slot: TabSlotView
  tabs: BrowserTab[]
  target: SwitcherTarget
  targetTab: BrowserTab
}

interface SessionState {
  sessionId: string
  selectedIndex: number
  orderedTargets: SwitcherTarget[]
}

export interface RendererTabSwitcherTransport {
  endTabSwitcher: (request: { sessionId: string }) => Promise<boolean>
  onTabSwitcherInput: (callback: (event: TabSwitcherInputEvent) => void) => () => void
  setTabSwitcherIndex: (request: {
    sessionId: string
    selectedIndex: number
  }) => Promise<boolean>
  startTabSwitcher: (request: {
    sessionId: string
    tabs: TabSwitcherTab[]
    selectedIndex: number
  }) => Promise<boolean>
  updateTabSwitcher: (request: {
    sessionId: string
    tabs: TabSwitcherTab[]
    selectedIndex: number
  }) => Promise<boolean>
}

export interface RendererTabSwitcherRuntimeBinding {
  getContentViewElement: () => Element | null
  source: Pick<NativeBrowserShellTabsSource, 'getSnapshot' | 'subscribe'>
  transport: RendererTabSwitcherTransport
}

interface RendererTabSwitcherDependencies {
  captureActiveThumbnail: typeof captureActiveTabThumbnail
  ensureFavicon: typeof ensureFaviconDataUri
  ensurePreview: typeof ensureTabPreviewSource
  getCachedFavicon: typeof getCachedFaviconDataUri
  getCachedPreview: typeof getCachedTabPreviewSource
  now: () => number
  prefetch: typeof prefetchFavicons
  setLivePreview: typeof setLiveCapturedTabPreviewSource
  sessionId: () => string
}

interface RendererTabSwitcherOwnerRecord {
  activityByTabId: Map<number, number>
}

const defaultDependencies: RendererTabSwitcherDependencies = {
  captureActiveThumbnail: captureActiveTabThumbnail,
  ensureFavicon: ensureFaviconDataUri,
  ensurePreview: ensureTabPreviewSource,
  getCachedFavicon: getCachedFaviconDataUri,
  getCachedPreview: getCachedTabPreviewSource,
  now: Date.now,
  prefetch: prefetchFavicons,
  setLivePreview: setLiveCapturedTabPreviewSource,
  sessionId: () => `tab-switcher:${crypto.randomUUID()}`,
}

function selectTargetLeaf(
  leaves: readonly TabSlotLeaf[],
  activity: ReadonlyMap<number, number>,
  activeTabId: number | null,
): TabSlotLeaf | null {
  if (leaves.length === 0) return null
  const activeLeaf = activeTabId === null
    ? null
    : leaves.find((leaf) => leaf.tabId === activeTabId) ?? null
  if (activeLeaf) return activeLeaf

  let targetLeaf: TabSlotLeaf | null = leaves[0] ?? null
  if (!targetLeaf) return null
  let targetActivity = activity.get(targetLeaf.tabId) ?? 0
  for (const leaf of leaves.slice(1)) {
    const leafActivity = activity.get(leaf.tabId) ?? 0
    if (leafActivity > targetActivity) {
      targetLeaf = leaf
      targetActivity = leafActivity
    }
  }
  return targetLeaf
}

function selectMostRecentEntries(
  tabSlots: readonly TabSlotView[],
  tabs: readonly BrowserTab[],
  activity: ReadonlyMap<number, number>,
  activeTabId: number | null,
  getCachedPreview: typeof getCachedTabPreviewSource,
): SwitcherEntry[] {
  const tabsById = new Map(tabs.map((tab) => [tab.tabId, tab]))
  const indexed = tabSlots
    .map((slot, index): { entry: SwitcherEntry; index: number; ts: number } | null => {
      const liveLeaves = slot.leaves.filter((leaf) => tabsById.has(leaf.tabId))
      const slotTabs = liveLeaves
        .map((leaf) => tabsById.get(leaf.tabId))
        .filter((tab): tab is BrowserTab => Boolean(tab))
      if (!slotTabs.some((tab) => hasRealTabPreviewSource(getCachedPreview(tab)))) return null
      const targetLeaf = selectTargetLeaf(liveLeaves, activity, activeTabId)
      if (!targetLeaf) return null
      const targetTab = tabsById.get(targetLeaf.tabId)
      if (!targetTab) return null
      const ts = Math.max(...slotTabs.map((tab) => activity.get(tab.tabId) ?? 0))
      return {
        entry: {
          slot,
          tabs: slotTabs,
          target: {
            slotId: slot.slotId,
            tabId: targetTab.tabId,
            focusedCellId: targetLeaf.id,
          },
          targetTab,
        },
        index,
        ts,
      }
    })
    .filter((entry): entry is { entry: SwitcherEntry; index: number; ts: number } => Boolean(entry))

  indexed.sort((left, right) => {
    if (right.ts !== left.ts) return right.ts - left.ts
    return left.index - right.index
  })
  return indexed.slice(0, MAX_VISIBLE_TABS).map((entry) => entry.entry)
}

function buildSlotTitle(
  node: TabSlotNode,
  tabsById: ReadonlyMap<number, BrowserTab>,
): string {
  if (node.kind === 'leaf') {
    const tab = tabsById.get(node.tabId)
    return tab ? getBrowserTabChromeTitle(tab) : 'New Tab'
  }
  const separator = node.axis === 'horizontal' ? ' | ' : ' / '
  return node.children.map((child) => buildSlotTitle(child, tabsById)).join(separator)
}

function buildPreviewLayout(
  node: TabSlotNode,
  tabsById: ReadonlyMap<number, BrowserTab>,
  getCachedPreview: typeof getCachedTabPreviewSource,
): TabSwitcherPreviewLayout {
  if (node.kind === 'leaf') {
    const tab = tabsById.get(node.tabId)
    const source = tab && getCachedPreview(tab)
    return {
      kind: 'leaf',
      tabId: node.tabId,
      preview: hasRealTabPreviewSource(source) ? source?.previewDataUri : undefined,
    }
  }
  return {
    kind: 'split',
    axis: node.axis,
    children: node.children.map((child) => buildPreviewLayout(
      child,
      tabsById,
      getCachedPreview,
    )),
    sizes: node.sizes ? [...node.sizes] : undefined,
  }
}

function buildTabGroupByTabId(tabGroups: readonly TabGroup[]): Map<number, TabGroup> {
  const tabGroupByTabId = new Map<number, TabGroup>()
  for (const group of tabGroups) {
    for (const tabId of group.tabIds) tabGroupByTabId.set(tabId, group)
  }
  return tabGroupByTabId
}

function getSwitcherEntryGroupName(
  tabs: readonly BrowserTab[],
  tabGroupByTabId: ReadonlyMap<number, TabGroup>,
): string | undefined {
  for (const tab of tabs) {
    const name = tabGroupByTabId.get(tab.tabId)?.name.trim()
    if (name) return name
  }
  return undefined
}

function buildSwitcherTabs(
  entries: readonly SwitcherEntry[],
  tabGroups: readonly TabGroup[],
  dependencies: RendererTabSwitcherDependencies,
): TabSwitcherTab[] {
  const tabGroupByTabId = buildTabGroupByTabId(tabGroups)
  return entries.map(({ slot, tabs, targetTab }) => {
    const rawFavicon = targetTab.favicons[0]
    const nativePreview = dependencies.getCachedPreview(targetTab)
    const preview = hasRealTabPreviewSource(nativePreview) ? nativePreview?.previewDataUri : undefined
    const tabsById = new Map(tabs.map((entry) => [entry.tabId, entry]))
    return {
      tabId: targetTab.tabId,
      webContentsId: targetTab.webContentsId,
      slotId: slot.slotId,
      tabIds: tabs.map((entry) => entry.tabId),
      title: slot.split ? buildSlotTitle(slot.root, tabsById) : getBrowserTabChromeTitle(targetTab),
      groupName: getSwitcherEntryGroupName(tabs, tabGroupByTabId),
      url: targetTab.url || '',
      favicon: dependencies.getCachedFavicon(rawFavicon),
      thumbnail: nativePreview?.thumbnailDataUri ?? dependencies.getCachedFavicon(rawFavicon),
      preview,
      previewLayout: slot.split
        ? buildPreviewLayout(slot.root, tabsById, dependencies.getCachedPreview)
        : undefined,
      labelItems: slot.split
        ? tabs.map((entry) => ({
            tabId: entry.tabId,
            title: getBrowserTabChromeTitle(entry),
            favicon: dependencies.getCachedFavicon(entry.favicons[0]),
          }))
        : undefined,
    }
  })
}

function isCurrentPreviewIdentity(
  tabs: readonly BrowserTab[],
  identity: TabPreviewIdentity,
): boolean {
  const current = tabs.find((tab) => tab.tabId === identity.tabId)
  return current ? isTabPreviewIdentityForTab(current, identity) : false
}

/**
 * Owns Ctrl-Tab session state and native overlay transport outside React.
 * The selected index and preview lifetime are transient presentation only;
 * committed activation still routes through the Electron-backed tab source.
 */
export class RendererTabSwitcherService {
  private owner: object | null = null
  private binding: RendererTabSwitcherRuntimeBinding | null = null
  private generation = 0
  private session: SessionState | null = null
  private highlightedTabId: number | null = null
  private unsubscribeInput: (() => void) | null = null
  private unsubscribeSource: (() => void) | null = null
  private readonly listeners = new Set<() => void>()
  private readonly records = new WeakMap<object, RendererTabSwitcherOwnerRecord>()

  constructor(
    private readonly dependencies: RendererTabSwitcherDependencies = defaultDependencies,
  ) {}

  readonly getHighlightedTabId = (): number | null => this.highlightedTabId

  readonly subscribeHighlightedTabId = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  bind(owner: object, binding: RendererTabSwitcherRuntimeBinding): void {
    const sourceChanged = this.owner !== owner || this.binding?.source !== binding.source
    const transportChanged = this.owner !== owner || this.binding?.transport !== binding.transport
    const needsSubscriptions = sourceChanged || transportChanged
    if (this.owner && this.owner !== owner) {
      void this.closeSession(this.owner, this.generation, false)
    }
    this.owner = owner
    this.binding = binding
    if (!this.records.has(owner)) this.records.set(owner, { activityByTabId: new Map() })
    if (!needsSubscriptions) return

    this.generation += 1
    this.clearSubscriptions()
    const generation = this.generation
    this.unsubscribeSource = binding.source.subscribe(() => {
      if (!this.isCurrent(owner, generation)) return
      this.observeSource(owner, binding.source.getSnapshot())
    })
    this.unsubscribeInput = binding.transport.onTabSwitcherInput((event) => {
      if (!this.isCurrent(owner, generation)) return
      this.handleInput(owner, generation, event)
    })
    this.observeSource(owner, binding.source.getSnapshot())
  }

  release(owner: object): boolean {
    if (this.owner !== owner) return false
    const generation = this.generation
    void this.closeSession(owner, generation, false)
    this.generation += 1
    this.clearSubscriptions()
    this.owner = null
    this.binding = null
    this.publishHighlightedTabId(null)
    return true
  }

  private observeSource(
    owner: object,
    snapshot: NativeBrowserShellTabsSourceSnapshot,
  ): void {
    const activityByTabId = this.recordFor(owner).activityByTabId
    if (snapshot.activeTabId !== null) {
      activityByTabId.set(snapshot.activeTabId, this.dependencies.now())
    }
    const liveTabIds = new Set(snapshot.tabs.map((tab) => tab.tabId))
    for (const tabId of [...activityByTabId.keys()]) {
      if (!liveTabIds.has(tabId)) activityByTabId.delete(tabId)
    }
    this.dependencies.prefetch(snapshot.tabs.map((tab) => tab.favicons[0]))
  }

  private handleInput(
    owner: object,
    generation: number,
    event: TabSwitcherInputEvent,
  ): void {
    switch (event.kind) {
      case 'advance':
        void this.advance(owner, generation, Boolean(event.shiftKey))
        return
      case 'commit':
        void this.closeSession(owner, generation, true)
        return
      case 'cancel':
        void this.closeSession(owner, generation, false)
        return
      default:
        return
    }
  }

  private async advance(
    owner: object,
    generation: number,
    shiftKey: boolean,
  ): Promise<void> {
    const binding = this.currentBinding(owner, generation)
    if (!binding) return
    const direction: 1 | -1 = shiftKey ? -1 : 1
    if (this.session) {
      const count = this.session.orderedTargets.length
      if (count === 0) return
      this.session.selectedIndex = (
        this.session.selectedIndex + direction + count
      ) % count
      this.publishSessionHighlight(this.session)
      void this.sendIndex(binding, this.session)
      return
    }

    const snapshot = binding.source.getSnapshot()
    const visibleEntries = selectMostRecentEntries(
      snapshot.tabSlots,
      snapshot.tabs,
      this.recordFor(owner).activityByTabId,
      snapshot.activeTabId,
      this.dependencies.getCachedPreview,
    )

    const orderedTargets = visibleEntries.map((entry) => entry.target)
    const activeIndex = visibleEntries.findIndex((entry) => (
      entry.tabs.some((tab) => tab.tabId === snapshot.activeTabId)
    ))
    if (orderedTargets.length === 0 || (activeIndex === 0 && orderedTargets.length === 1)) {
      // Main already owns the chord. An empty start releases it without a panel.
      await binding.transport.startTabSwitcher({
        sessionId: this.dependencies.sessionId(),
        tabs: [],
        selectedIndex: 0,
      }).catch(() => false)
      return
    }
    // If the active slot has no preview, enter from the requested end of the row.
    const startIndex = activeIndex < 0 && shiftKey ? 0 : activeIndex
    const session: SessionState = {
      sessionId: this.dependencies.sessionId(),
      selectedIndex: (startIndex + direction + orderedTargets.length) % orderedTargets.length,
      orderedTargets,
    }
    this.session = session
    const tabs = buildSwitcherTabs(visibleEntries, snapshot.tabGroups, this.dependencies)
    let opened = false
    try {
      opened = await binding.transport.startTabSwitcher({
        sessionId: session.sessionId,
        tabs,
        selectedIndex: session.selectedIndex,
      })
    } catch {
      opened = false
    }
    if (!opened) {
      if (this.session?.sessionId === session.sessionId) this.session = null
      return
    }
    if (!this.isCurrent(owner, generation) || this.session?.sessionId !== session.sessionId) {
      try {
        await binding.transport.endTabSwitcher({ sessionId: session.sessionId })
      } catch {
        // The native overlay may already be gone.
      }
      return
    }
    this.publishSessionHighlight(session)

    void Promise.allSettled(
      visibleEntries.flatMap((entry) => entry.tabs).map((tab) => (
        this.dependencies.ensurePreview(snapshot.getWebContentsById(tab.tabId), tab, {
          isCurrentIdentity: (identity) => {
            const current = this.currentBinding(owner, generation)?.source.getSnapshot()
            return current ? isCurrentPreviewIdentity(current.tabs, identity) : false
          },
        })
      )),
    ).then(() => {
      if (!this.isCurrent(owner, generation) || this.session?.sessionId !== session.sessionId) return
      void this.sendUpdate(binding, session)
    })

    const faviconUrls = visibleEntries
      .flatMap((entry) => entry.tabs)
      .map((tab) => tab.favicons[0])
      .filter((url): url is string => Boolean(url))
    const faviconResults = await Promise.all(
      faviconUrls.map((url) => this.dependencies.ensureFavicon(url)),
    )
    if (
      faviconResults.some((value) => Boolean(value)) &&
      this.isCurrent(owner, generation) &&
      this.session?.sessionId === session.sessionId
    ) {
      await this.sendUpdate(binding, session)
    }

    const activeTabId = snapshot.activeTabId
    if (activeTabId === null) return
    const activeTab = binding.source.getSnapshot().tabs.find((tab) => tab.tabId === activeTabId)
    const refreshed = await this.dependencies.captureActiveThumbnail(
      binding.getContentViewElement() as Parameters<typeof captureActiveTabThumbnail>[0],
      activeTabId,
    )
    if (refreshed && activeTab) this.dependencies.setLivePreview(activeTab, refreshed)
    if (
      refreshed &&
      activeTab &&
      this.isCurrent(owner, generation) &&
      this.session?.sessionId === session.sessionId
    ) {
      await this.sendUpdate(binding, session)
    }
  }

  private async sendUpdate(
    binding: RendererTabSwitcherRuntimeBinding,
    session: SessionState,
  ): Promise<void> {
    const snapshot = binding.source.getSnapshot()
    const orderedSlotIds = session.orderedTargets.map((target) => target.slotId)
    const orderedSet = new Set(orderedSlotIds)
    const entries = selectMostRecentEntries(
      snapshot.tabSlots.filter((slot) => orderedSet.has(slot.slotId)),
      snapshot.tabs,
      this.owner ? this.recordFor(this.owner).activityByTabId : new Map(),
      snapshot.activeTabId,
      this.dependencies.getCachedPreview,
    )
      .sort((left, right) => (
        orderedSlotIds.indexOf(left.slot.slotId) - orderedSlotIds.indexOf(right.slot.slotId)
      ))
    if (entries.length !== orderedSlotIds.length || entries.some((entry, index) => (
      entry.target.tabId !== session.orderedTargets[index].tabId
    ))) {
      if (this.owner) await this.closeSession(this.owner, this.generation, false)
      return
    }
    try {
      await binding.transport.updateTabSwitcher({
        sessionId: session.sessionId,
        tabs: buildSwitcherTabs(entries, snapshot.tabGroups, this.dependencies),
        selectedIndex: session.selectedIndex,
      })
    } catch {
      // The native overlay may have torn down between calls.
    }
  }

  private async sendIndex(
    binding: RendererTabSwitcherRuntimeBinding,
    session: SessionState,
  ): Promise<void> {
    try {
      await binding.transport.setTabSwitcherIndex({
        sessionId: session.sessionId,
        selectedIndex: session.selectedIndex,
      })
    } catch {
      // The native overlay may have torn down between calls.
    }
  }

  private async closeSession(
    owner: object,
    generation: number,
    commit: boolean,
  ): Promise<void> {
    const binding = this.currentBinding(owner, generation)
    const session = this.session
    if (!binding || !session) return
    this.session = null
    this.publishHighlightedTabId(null)
    try {
      await binding.transport.endTabSwitcher({ sessionId: session.sessionId })
    } catch {
      // The native overlay may already have torn down.
    }
    if (!commit || !this.isCurrent(owner, generation)) return
    const target = session.orderedTargets[session.selectedIndex]
    if (!target) return
    try {
      await Promise.resolve(binding.source.getSnapshot().setActiveTab(target.tabId, {
        focusedCellId: target.focusedCellId,
        forceFocus: true,
      }))
    } catch {
      // A disappearing tab should not resurrect a closed switcher.
    }
  }

  private publishSessionHighlight(session: SessionState): void {
    const target = session.orderedTargets[session.selectedIndex] ?? null
    this.publishHighlightedTabId(target?.tabId ?? null)
  }

  private publishHighlightedTabId(tabId: number | null): void {
    if (this.highlightedTabId === tabId) return
    this.highlightedTabId = tabId
    for (const listener of this.listeners) listener()
  }

  private currentBinding(
    owner: object,
    generation: number,
  ): RendererTabSwitcherRuntimeBinding | null {
    return this.owner === owner && this.generation === generation ? this.binding : null
  }

  private isCurrent(owner: object, generation: number): boolean {
    return this.currentBinding(owner, generation) !== null
  }

  private recordFor(owner: object): RendererTabSwitcherOwnerRecord {
    const current = this.records.get(owner)
    if (current) return current
    const created = { activityByTabId: new Map<number, number>() }
    this.records.set(owner, created)
    return created
  }

  private clearSubscriptions(): void {
    this.unsubscribeInput?.()
    this.unsubscribeSource?.()
    this.unsubscribeInput = null
    this.unsubscribeSource = null
  }
}

export const rendererTabSwitcherService = new RendererTabSwitcherService()
