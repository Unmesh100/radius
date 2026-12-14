import { activeSlotPanes } from '../tabs/adjacent-split-pane'
import { runtimeModelIconName } from '../chat/runtime-model-icon'
import { isChatCreationUrl } from '../chat/chat-creation-seed'
import { readNewtabPresentationSeedFromUrl } from '../internal-pages/newtab-presentation-seed'
import { getChatAppFavicon, isChatAppFavicon } from '../tabs/chat-app-favicon'
import type { BrowserWindowModel } from './window-session'
import { nativeProductGroups } from '../tabs/native-product-groups'
import { tabTitleOverrideFromMetadata } from '../tabs/tab-title-override-metadata'
import { browserShellTabExtrasFromMetadata } from '../tabs/tab-extras'
import { tabGroupProjectContext } from '../tabs/tab-project-context'
import { buildSidebarGroupSectionMap } from '../tabs/sidebar-sections'
import {
  getBrowserTabFaviconsForUrl,
  getTerminalPageFaviconDataUri,
} from '../tabs/page-favicon'
import { toUserFacingInternalPageUrl } from '../internal-pages/urls'
import { parseRadiusCoreSurfaceUrl } from '../radius-core-surfaces'
import {
  NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
  NATIVE_BROWSER_SHELL_SIDEBAR_MINIMUM_WIDTH,
  NATIVE_BROWSER_SHELL_SIDEBAR_WIDTH,
  type NativeBrowserShellState,
  type NativeBrowserShellPaneToolbarLayout,
  type NativeBrowserShellTabGroup,
} from '../native-shell/contracts'

export interface WindowPresentation {
  shellId: string
  profileName: string
  accentColor: string
  dark: boolean
  privateWindow: boolean
  pagePopup?: boolean
  groupNameProgress?: ReadonlyMap<string, { loading: boolean; generation: number }>
  favicons?: ReadonlyMap<number, string>
}

const emptyToolbar: NativeBrowserShellPaneToolbarLayout = {
  layoutRevision: 0, enabled: false, targetWebContentsId: null,
  bookmarksVisible: false, extensionToolbarVisible: false, extensionActions: [],
  terminalActionVisible: false, terminalActionEnabled: false,
  diffActionVisible: false, diffActionEnabled: false,
  pwaInstallActionVisible: false, pwaInstallActionEnabled: false, pwaInstallAppName: null,
  bookmarkActionVisible: false, bookmarkActionEnabled: false, bookmarkActionBookmarked: false,
  permissionPromptHost: null, permissionPromptId: null, permissionPromptKind: null,
  siteMenuVisible: false, siteActionEnabled: false, siteActionMenuOpen: false, siteActionPrivateBrowsing: false,
}

/** Only call with owned data or already immutable native snapshots. */
export function freezeAppKitProjection<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeAppKitProjection(child)
    Object.freeze(value)
  }
  return value
}

type TabState = BrowserWindowModel['states'][number]
type TabRow = NativeBrowserShellState['tabs'][number]

/** Window-scoped, disposable presentation cache; never predicts native state. */
export class AppKitProjectionCache {
  private rows = new Map<number, { state: TabState; extra: TabRow | undefined; dark: boolean;
    image: string | undefined; active: boolean; row: TabRow }>()
  private inputs = new WeakMap<TabState, string>()
  private groupInputs: string[] = []
  private ids: BrowserWindowModel['ids'] | undefined
  private nativeGroups: BrowserWindowModel['groups'] | undefined
  private groups: ReturnType<typeof nativeProductGroups> = []
  private sections: NativeBrowserShellState['tabSections'] = []

  structure(model: BrowserWindowModel) {
    const keys = model.states.map(state => {
      const previous = Object.isFrozen(state) ? this.inputs.get(state) : undefined
      if (previous !== undefined) return previous
      const extras = browserShellTabExtrasFromMetadata(state.metadata)
      const key = JSON.stringify([state.id, state.groupId, extras?.projectPath, extras?.projectLabel,
        extras?.profileId, extras?.persistenceRootPath, extras?.workspaceKind, extras?.workspaceId, extras?.sourceProjectPath])
      if (Object.isFrozen(state)) this.inputs.set(state, key)
      return key
    })
    if (!Object.isFrozen(model) || this.ids !== model.ids || this.nativeGroups !== model.groups
      || keys.length !== this.groupInputs.length || keys.some((key, index) => key !== this.groupInputs[index])) {
      this.groups = freezeAppKitProjection(nativeProductGroups(model))
      this.sections = freezeAppKitProjection(projectNativeSections(model, null, this.groups))
      this.ids = model.ids; this.nativeGroups = model.groups; this.groupInputs = keys
    }
    return { groups: this.groups, sections: this.sections }
  }

  row(id: number, state: TabState | undefined, extra: TabRow | undefined, dark: boolean,
    image: string | undefined, active: boolean, project: () => TabRow): TabRow {
    // Identity reuse is valid only for deeply immutable session/presentation
    // inputs. Pure callers with mutable fixtures retain uncached semantics.
    if (!state || !Object.isFrozen(state) || (extra && !Object.isFrozen(extra))) return project()
    const previous = this.rows.get(id)
    if (previous?.state === state && previous.extra === extra && previous.dark === dark
      && previous.image === image && previous.active === active) return previous.row
    const row = freezeAppKitProjection(project())
    this.rows.set(id, { state, extra, dark, image, active, row })
    return row
  }

  retain(ids: readonly number[]) {
    const live = new Set(ids)
    for (const id of this.rows.keys()) if (!live.has(id)) this.rows.delete(id)
  }

  clear() {
    this.rows.clear(); this.inputs = new WeakMap(); this.groupInputs = []
    this.ids = undefined; this.nativeGroups = undefined; this.groups = []; this.sections = []
  }
}

/** Resolve UI aliases and empty product groups against native-owned identities. */
export function projectNativeGroups(model: BrowserWindowModel, supplemental: NativeBrowserShellState | null,
  progress?: WindowPresentation['groupNameProgress'], groups = nativeProductGroups(model)) {
  const extraGroups = supplemental ? new Map(supplemental.tabGroups.map(value => [value.id, value])) : null
  return groups.map(group => {
    const extra = extraGroups?.get(`native-${group.nativeGroupId}`) ?? extraGroups?.get(group.id)
    const presentation: NativeBrowserShellTabGroup = {
      id: group.id, managed: group.managed === true, pinned: group.pinned === true,
      name: group.name, tabIds: group.tabIds, color: group.color, collapsed: group.collapsed,
      kind: group.kind, projectId: group.projectId, workspaceKind: group.workspaceKind,
      nativeOrderIndex: group.nativeOrderIndex,
      ...(extra?.name === group.name ? { nameLoading: extra.nameLoading, nameGeneration: extra.nameGeneration } : {}),
      ...(progress?.has(group.id) ? { nameLoading: progress.get(group.id)?.loading, nameGeneration: progress.get(group.id)?.generation } : {}),
    }
    return { nativeGroupId: group.nativeGroupId as number, presentation }
  })
}

/** Workspace ancestry comes from native metadata. Adapters may supply only
 * collapsed presentation, never foreign group membership or folder paths. */
export function projectNativeSections(model: BrowserWindowModel, supplemental: NativeBrowserShellState | null,
  groups = nativeProductGroups(model)) {
  // Preserve the first eligible record in native state order. Iterating group
  // members instead would change precedence when state order differs from ids.
  const groupByTab = new Map(groups.flatMap(group => group.tabIds.map(id => [id, group.nativeGroupId] as const)))
  const extrasByGroup = new Map<number, NonNullable<ReturnType<typeof browserShellTabExtrasFromMetadata>>>()
  for (const tab of model.states) {
    const groupId = groupByTab.get(tab.id)
    if (groupId === undefined || extrasByGroup.has(groupId)) continue
    const extras = browserShellTabExtrasFromMetadata(tab.metadata)
    if (extras?.projectPath) extrasByGroup.set(groupId, extras)
  }
  const projectsById = Object.fromEntries(groups.flatMap(group => {
    const extras = group.nativeGroupId === undefined ? undefined : extrasByGroup.get(group.nativeGroupId)
    const project = tabGroupProjectContext(group, extras).groupProject
    return group.projectId && project ? [[group.projectId, { id: group.projectId, rootPath: project.projectPath,
      label: project.projectLabel ?? group.name, kind: project.workspaceKind, sourceProjectPath: project.sourceProjectPath }]] : []
  }))
  const map = buildSidebarGroupSectionMap({ groups, projectsById })
  const extraSections = supplemental ? new Map(supplemental.tabSections.map(value => [value.id, value])) : null
  return [...new Map([...map.values()].map(section => [section.id, {
    id: section.id, title: section.title ?? '', rootPath: section.rootPath, groupIds: [...section.groupIds],
    collapsed: extraSections?.get(section.id)?.collapsed ?? false,
  }])).values()]
}

/** Presentation only. Even a stale/racing UI cannot replace native topology. */
export function projectAppKitWindow(model: BrowserWindowModel, presentation: WindowPresentation,
  revision: number, supplemental: NativeBrowserShellState | null = null,
  cache?: AppKitProjectionCache): NativeBrowserShellState {
  const states = new Map(model.states.map(tab => [tab.id, tab]))
  const extraTabs = supplemental ? new Map(supplemental.tabs.map(tab => [tab.tabId, tab])) : null
  const extraToolbars = supplemental
    ? new Map(supplemental.splitPaneToolbars.map(toolbar => [`${toolbar.tabId}:${toolbar.cellId}`, toolbar]))
    : null
  const address = (tabId: number | null) => {
    const tab = tabId === null ? undefined : states.get(tabId)
    const extra = supplemental?.addressBarPresentation.tabId === tabId ? supplemental.addressBarPresentation : null
    return {
      displayTitle: null, displaySubtitle: null, displayPathLabel: null, displayPathLabelTrailingSlash: false,
      zoomPercent: null, zoomSequence: null, zoomCommand: null, zoomOccurredAtMs: null,
      ...extra, tabId, url: tab?.url ?? '', loading: Boolean(tab?.loading), loadProgress: tab?.loadProgress ?? 0,
    }
  }
  const visible = activeSlotPanes(model.layout)
  const single = visible.length === 1 ? visible[0].tabId : null
  const { groupNameProgress, favicons, ...chromePresentation } = presentation
  const structure = cache?.structure(model)
  const groups = structure?.groups ?? nativeProductGroups(model)
  const nativeGroups = projectNativeGroups(model, supplemental, groupNameProgress, groups)
  const nativeGroupIds = new Set(nativeGroups.map(group => group.presentation.id))
  const extraSections = new Map(supplemental?.tabSections.map(section => [section.id, section]) ?? [])
  cache?.retain(model.ids)
  return {
    sidebarCollapsed: false, sidebarWidth: NATIVE_BROWSER_SHELL_SIDEBAR_WIDTH,
    sidebarMinimumWidth: NATIVE_BROWSER_SHELL_SIDEBAR_MINIMUM_WIDTH,
    contentFullscreen: false, contentFullscreenWebContentsId: null, browserContentHidden: false,
    projectsCollapsed: false,
    downloadsPresentation: { visible: false, showProgress: false, progress: 0, progressCompletionMs: 0, shimmering: false },
    updatePresentation: { visible: false, busy: false, label: 'Update', tooltip: '' },
    bookmarkBar: { revision: 0, visibility: 'never', items: [] },
    ...supplemental, ...chromePresentation,
    pagePopup: presentation.pagePopup === true,
    nativeSplitControlEnabled: presentation.pagePopup !== true && (supplemental?.nativeSplitControlEnabled ?? true),
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION, revision,
    nativeRevision: model.revision, nativeLayoutRevision: model.layoutRevision,
    activeTabId: model.activeTabId, splitLayout: model.layout,
    addressBarPresentation: address(model.activeTabId),
    singlePaneLayout: {
      ...emptyToolbar, ...(supplemental?.singlePaneLayout.targetWebContentsId === single ? supplemental.singlePaneLayout : {}),
      ...(presentation.pagePopup ? { bookmarksVisible: false } : {}),
      layoutRevision: revision, enabled: single !== null, targetWebContentsId: single,
    },
    splitPaneToolbars: visible.length < 2 ? [] : visible.map(leaf => ({
      ...emptyToolbar, presentationRevision: revision, viewportHostingEligible: true,
      extensionActions: [],
      closeSplitVisible: true, closeSplitEnabled: true, trailingExtensionActionCount: 0,
      trailingTerminalActionVisible: false, trailingDiffActionVisible: false, trailingCloseSplitVisible: true,
      ...extraToolbars?.get(`${leaf.tabId}:${leaf.id}`),
      splitActionVisible: presentation.pagePopup !== true, splitActionEnabled: presentation.pagePopup !== true,
      layoutRevision: revision, cellId: leaf.id, tabId: leaf.tabId, addressBarPresentation: address(leaf.tabId),
    })),
    tabs: model.ids.map(tabId => {
      const tab = states.get(tabId)
      const extra = extraTabs?.get(tabId)
      const project = (): TabRow => {
        // TODO: Resolve titles from saved conversation labels and terminal session state in main
        // so restored Spaces can display them before their renderer attaches.
        const surfaceExtra = extra && extra.url === toUserFacingInternalPageUrl(tab?.url) ? extra : undefined
        const surface = surfaceExtra ? parseRadiusCoreSurfaceUrl(tab?.url)?.surfaceName : null
        const surfaceTitle = (surface === 'chat' || surface === 'terminal') ? surfaceExtra?.title.trim() : null
        const title = tabTitleOverrideFromMetadata(tab?.metadata) ?? (surfaceTitle || tab?.title || tab?.url || 'New Tab')
        const theme = presentation.dark ? 'dark' : 'light'
        const faviconStatus = surfaceExtra?.faviconStatus
        const appFavicon = surface === 'chat' ? surfaceExtra?.favicons.find(isChatAppFavicon) : undefined
        // A new tab can reach AppKit before renderer metadata. Its own creation
        // seed describes the selected runtime even on that first projection.
        const draftRuntime = !appFavicon && tab?.url && isChatCreationUrl(tab.url)
          ? browserShellTabExtrasFromMetadata(tab.metadata)?.startChatRuntime
            ?? readNewtabPresentationSeedFromUrl(tab.url)?.runtime.selection
          : undefined
        const chatFaviconOverride = appFavicon ?? (draftRuntime
          ? getChatAppFavicon(runtimeModelIconName(draftRuntime), faviconStatus === 'done')
          : undefined)
        const image = favicons?.get(tabId)
        const candidates = image ? [image] : extra?.url === tab?.url ? extra?.favicons : tab?.favicons
        const icons = tab?.url?.startsWith('radius://terminal/')
          ? [getTerminalPageFaviconDataUri(theme)]
          : getBrowserTabFaviconsForUrl(tab?.url, candidates, undefined, faviconStatus, undefined, chatFaviconOverride, theme)
        return {
          ...extra,
          faviconStatus,
          tabId, title, url: tab?.url ?? '',
          active: model.activeTabId === tabId, pinned: Boolean(tab?.pinned), loading: Boolean(tab?.loading),
          canGoBack: Boolean(tab?.canGoBack), canGoForward: Boolean(tab?.canGoForward),
          audible: Boolean(tab?.audible), muted: Boolean(tab?.muted),
          favicons: icons.filter(icon => icon.startsWith('data:image/')),
        }
      }
      return cache ? cache.row(tabId, tab, extra, presentation.dark, favicons?.get(tabId),
        model.activeTabId === tabId, project) : project()
    }),
    tabGroups: [...nativeGroups.map(group => group.presentation),
      ...(supplemental?.tabGroups.filter(group => group.tabIds.length === 0 && group.managed
        && !group.id.startsWith('native-') && !nativeGroupIds.has(group.id)) ?? [])],
    tabSections: structure ? structure.sections.map(section => ({ ...section,
      collapsed: extraSections.get(section.id)?.collapsed ?? false,
    })) : projectNativeSections(model, supplemental, groups),
  }
}
