import { parseSpaceIcon } from '../profiles/spaces'
import { parseSpaceLook } from '../profiles/space-look'
import type { ChatTabIndicators, PullRequestIndicator } from '../chat/inspector'
import {
  NATIVE_BROWSER_SHELL_COMMAND_STATUSES,
  NATIVE_BROWSER_SHELL_PAGE_ZOOM_COMMANDS,
  NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
  NATIVE_BROWSER_SHELL_SIDEBAR_MINIMUM_WIDTH,
  NATIVE_BROWSER_SHELL_SIDEBAR_WIDTH,
  type NativeBrowserShellCommandResult,
  type NativeBrowserShellBookmarkBarItem,
  type NativeBrowserShellExtensionAction,
  type NativeBrowserShellFocusedSplitPaneToolbar,
  type NativeBrowserShellGeometry,
  type NativeBrowserShellPaneToolbarLayout,
  type NativeBrowserShellAddressBarPresentation,
  type NativeBrowserShellState,
  type NativeBrowserShellTabSlotNode,
} from './contracts'

function finiteNumber(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const number = Number(value)
  return Number.isFinite(number) ? Math.min(maximum, Math.max(minimum, number)) : fallback
}

export function sanitizeNativeBrowserShellCommandResult(
  value: unknown,
): NativeBrowserShellCommandResult | null {
  if (!value || typeof value !== 'object') return null
  const input = value as Partial<NativeBrowserShellCommandResult>
  if (input.protocolVersion !== NATIVE_BROWSER_SHELL_PROTOCOL_VERSION) return null
  const shellId = identifier(input.shellId)
  const commandId = identifier(input.commandId)
  const sourceRevision = Number(input.sourceRevision)
  const sourceNativeRevision = Number(input.sourceNativeRevision)
  const sourceNativeLayoutRevision = Number(input.sourceNativeLayoutRevision)
  const acceptedRevision = input.acceptedRevision === null
    ? null
    : Number(input.acceptedRevision)
  const acceptedLayoutRevision = input.acceptedLayoutRevision === null
    ? null
    : Number(input.acceptedLayoutRevision)
  if (
    !shellId ||
    !commandId ||
    !Number.isInteger(sourceRevision) ||
    sourceRevision < 0 ||
    sourceRevision > Number.MAX_SAFE_INTEGER ||
    !Number.isInteger(sourceNativeRevision) ||
    sourceNativeRevision < 0 ||
    sourceNativeRevision > Number.MAX_SAFE_INTEGER ||
    !Number.isInteger(sourceNativeLayoutRevision) ||
    sourceNativeLayoutRevision < 0 ||
    sourceNativeLayoutRevision > Number.MAX_SAFE_INTEGER ||
    !NATIVE_BROWSER_SHELL_COMMAND_STATUSES.includes(
      input.status as (typeof NATIVE_BROWSER_SHELL_COMMAND_STATUSES)[number],
    ) ||
    (acceptedRevision !== null && (
      !Number.isInteger(acceptedRevision) ||
      acceptedRevision < sourceNativeRevision ||
      acceptedRevision > Number.MAX_SAFE_INTEGER
    )) ||
    (acceptedLayoutRevision !== null && (
      !Number.isInteger(acceptedLayoutRevision) ||
      acceptedLayoutRevision < sourceNativeLayoutRevision ||
      acceptedLayoutRevision > Number.MAX_SAFE_INTEGER
    ))
  ) return null
  return {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    shellId,
    commandId,
    sourceRevision,
    sourceNativeRevision,
    sourceNativeLayoutRevision,
    status: input.status as NativeBrowserShellCommandResult['status'],
    acceptedRevision,
    acceptedLayoutRevision,
    message: typeof input.message === 'string' ? input.message.slice(0, 1_000) : null,
  }
}

function identifier(value: unknown, maximumLength = 256): string {
  return String(value ?? '').slice(0, maximumLength)
}

function nullablePositiveInteger(value: unknown): number | null {
  const number = Number(value)
  return Number.isInteger(number) && number > 0 && number <= Number.MAX_SAFE_INTEGER
    ? number
    : null
}

function colorTuple(
  value: unknown,
  fallback: [number, number, number, number],
): [number, number, number, number] {
  if (!Array.isArray(value) || value.length !== 4) return fallback
  return value.map((component, index) => Math.round(finiteNumber(
    component,
    fallback[index] ?? 0,
    0,
    255,
  ))) as [number, number, number, number]
}

function extensionActions(value: unknown): NativeBrowserShellExtensionAction[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  return value.slice(0, 100).flatMap((rawAction) => {
    if (!rawAction || typeof rawAction !== 'object' || Array.isArray(rawAction)) return []
    const action = rawAction as Record<string, unknown>
    const extensionId = identifier(action.extensionId)
    if (!extensionId || seen.has(extensionId)) return []
    seen.add(extensionId)
    return [{
      extensionId,
      extensionName: String(action.extensionName ?? '').slice(0, 1_000),
      title: String(action.title ?? '').slice(0, 1_000),
      enabled: Boolean(action.enabled),
      toolbarOrder: Math.floor(finiteNumber(action.toolbarOrder, 0, 0, 10_000)),
      badgeText: String(action.badgeText ?? '').slice(0, 32),
      badgeBackgroundColor: colorTuple(action.badgeBackgroundColor, [0, 0, 0, 0]),
      badgeTextColor: colorTuple(action.badgeTextColor, [255, 255, 255, 255]),
      hasPopup: Boolean(action.hasPopup),
      popupOpen: Boolean(action.popupOpen),
      iconUrl: typeof action.iconUrl === 'string'
        ? action.iconUrl.slice(0, 1_000_000)
        : '',
    }]
  })
}

function sanitizePaneToolbarLayout(value: unknown): NativeBrowserShellPaneToolbarLayout {
  const input = value && typeof value === 'object'
    ? value as Partial<NativeBrowserShellPaneToolbarLayout>
    : null
  const permissionPromptId = typeof input?.permissionPromptId === 'string'
    ? input.permissionPromptId.trim().slice(0, 512) || null
    : null
  const permissionPromptKind = permissionPromptId && typeof input?.permissionPromptKind === 'string'
    ? input.permissionPromptKind.trim().slice(0, 128) || null
    : null
  const permissionPromptHost = permissionPromptId && typeof input?.permissionPromptHost === 'string'
    ? input.permissionPromptHost.trim().slice(0, 1_000) || null
    : null
  const pwaInstallAppName = typeof input?.pwaInstallAppName === 'string'
    ? input.pwaInstallAppName.trim().slice(0, 160) || null
    : null
  return input
    ? {
        layoutRevision: Math.floor(finiteNumber(
          input.layoutRevision, 0, 0, Number.MAX_SAFE_INTEGER,
        )),
        enabled: Boolean(input.enabled),
        targetWebContentsId: nullablePositiveInteger(input.targetWebContentsId),
        bookmarksVisible: Boolean(input.bookmarksVisible),
        extensionToolbarVisible: Boolean(input.extensionToolbarVisible),
        extensionActions: extensionActions(input.extensionActions),
        terminalActionVisible: Boolean(input.terminalActionVisible),
        terminalActionEnabled: Boolean(input.terminalActionEnabled),
        diffActionVisible: Boolean(input.diffActionVisible),
        diffActionEnabled: Boolean(input.diffActionEnabled),
        pwaInstallActionVisible: Boolean(input.pwaInstallActionVisible),
        pwaInstallActionEnabled: Boolean(input.pwaInstallActionEnabled),
        pwaInstallAppName,
        bookmarkActionVisible: Boolean(input.bookmarkActionVisible),
        bookmarkActionEnabled: Boolean(input.bookmarkActionEnabled),
        bookmarkActionBookmarked: Boolean(input.bookmarkActionBookmarked),
        permissionPromptHost,
        permissionPromptId,
        permissionPromptKind,
        siteMenuVisible: Boolean(input.siteMenuVisible),
        siteActionEnabled: Boolean(input.siteActionEnabled),
        siteActionMenuOpen: Boolean(input.siteActionMenuOpen),
        siteActionPrivateBrowsing: Boolean(input.siteActionPrivateBrowsing),
      }
    : {
        layoutRevision: 0,
        enabled: false,
        targetWebContentsId: null,
        bookmarksVisible: false,
        extensionToolbarVisible: false,
        extensionActions: [],
        terminalActionVisible: false,
        terminalActionEnabled: false,
        diffActionVisible: false,
        diffActionEnabled: false,
        pwaInstallActionVisible: false,
        pwaInstallActionEnabled: false,
        pwaInstallAppName: null,
        bookmarkActionVisible: false,
        bookmarkActionEnabled: false,
        bookmarkActionBookmarked: false,
        permissionPromptHost: null,
        permissionPromptId: null,
        permissionPromptKind: null,
        siteMenuVisible: false,
        siteActionEnabled: false,
        siteActionMenuOpen: false,
        siteActionPrivateBrowsing: false,
      }
}

function sanitizeAddressBarPresentation(
  value: unknown,
  knownTabIds: ReadonlySet<number>,
): NativeBrowserShellAddressBarPresentation {
  const input = value && typeof value === 'object'
    ? value as Partial<NativeBrowserShellAddressBarPresentation>
    : null
  const requestedTabId = nullablePositiveInteger(input?.tabId)
  const zoomSequence = nullablePositiveInteger(input?.zoomSequence)
  const zoomCommand = NATIVE_BROWSER_SHELL_PAGE_ZOOM_COMMANDS.includes(
    input?.zoomCommand as (typeof NATIVE_BROWSER_SHELL_PAGE_ZOOM_COMMANDS)[number],
  )
    ? input?.zoomCommand as NativeBrowserShellAddressBarPresentation['zoomCommand']
    : null
  const zoomOccurredAtMs = nullablePositiveInteger(input?.zoomOccurredAtMs)
  const rawZoomPercent = Number(input?.zoomPercent)
  const zoomPercent = input?.zoomPercent != null && Number.isFinite(rawZoomPercent)
    ? Math.round(Math.min(500, Math.max(25, rawZoomPercent)))
    : null
  const hasCompleteZoomEvent = zoomSequence !== null && zoomCommand !== null &&
    zoomOccurredAtMs !== null && zoomPercent !== null
  return {
    tabId: requestedTabId !== null && knownTabIds.has(requestedTabId)
      ? requestedTabId
      : null,
    url: String(input?.url ?? '').slice(0, 16_384),
    displayTitle: typeof input?.displayTitle === 'string'
      ? input.displayTitle.slice(0, 1_000)
      : null,
    displaySubtitle: typeof input?.displaySubtitle === 'string'
      ? input.displaySubtitle.slice(0, 1_000)
      : null,
    displayPathLabel: typeof input?.displayPathLabel === 'string'
      ? input.displayPathLabel.slice(0, 1_000)
      : null,
    displayPathLabelTrailingSlash: Boolean(input?.displayPathLabelTrailingSlash),
    loading: Boolean(input?.loading),
    loadProgress: finiteNumber(input?.loadProgress, 1, 0, 1),
    zoomPercent: hasCompleteZoomEvent ? zoomPercent : null,
    zoomSequence: hasCompleteZoomEvent ? zoomSequence : null,
    zoomCommand: hasCompleteZoomEvent ? zoomCommand : null,
    zoomOccurredAtMs: hasCompleteZoomEvent ? zoomOccurredAtMs : null,
  }
}

function geometryRect(value: unknown): NativeBrowserShellGeometry['windowContentBounds'] | null {
  if (!value || typeof value !== 'object') return null
  const input = value as Record<string, unknown>
  const x = Number(input.x)
  const y = Number(input.y)
  const width = Number(input.width)
  const height = Number(input.height)
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 0 ||
    height < 0
  ) return null
  return { x, y, width, height }
}

function optionalGeometryRect(
  value: unknown,
): NativeBrowserShellGeometry['windowContentBounds'] | null {
  return value == null ? null : geometryRect(value)
}

function tearOutTargetLayout(
  value: unknown,
): NativeBrowserShellGeometry['tearOutTargetLayout'] | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const input = value as Record<string, unknown>
  if (input.orientation !== 'vertical') return null
  const tabBarRect = geometryRect(input.tabBarRect)
  if (!tabBarRect || !Array.isArray(input.slots) || input.slots.length > 2_048) return null
  const slots = input.slots.flatMap((rawSlot) => {
    if (!rawSlot || typeof rawSlot !== 'object' || Array.isArray(rawSlot)) return []
    const slot = rawSlot as Record<string, unknown>
    const tabId = Number(slot.tabId)
    const rect = geometryRect(slot.rect)
    const tabIds = Array.isArray(slot.tabIds)
      ? slot.tabIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)
      : []
    if (!Number.isInteger(tabId) || tabId <= 0 || !rect || tabIds.length === 0) return []
    if (tabIds.length !== (slot.tabIds as unknown[]).length || !tabIds.includes(tabId)) return []
    return [{ tabId, tabIds, rect }]
  })
  if (slots.length !== input.slots.length) return null
  return { orientation: 'vertical', tabBarRect, slots }
}

function splitViewportGeometry(
  value: unknown,
): NativeBrowserShellGeometry['splitViewports'] | null {
  if (!Array.isArray(value) || value.length > 64) return null
  const seenCellIds = new Set<string>()
  const seenTabIds = new Set<number>()
  const seenTargetWebContentsIds = new Set<number>()
  const splitViewports = value.flatMap((rawViewport) => {
    if (!rawViewport || typeof rawViewport !== 'object' || Array.isArray(rawViewport)) return []
    const viewport = rawViewport as Record<string, unknown>
    const cellId = identifier(viewport.cellId)
    const tabId = nullablePositiveInteger(viewport.tabId)
    const targetWebContentsId = nullablePositiveInteger(viewport.targetWebContentsId)
    const viewportRect = geometryRect(viewport.viewportRect)
    if (
      !cellId
      || tabId === null
      || targetWebContentsId === null
      || !viewportRect
      || seenCellIds.has(cellId)
      || seenTabIds.has(tabId)
      || seenTargetWebContentsIds.has(targetWebContentsId)
    ) return []
    seenCellIds.add(cellId)
    seenTabIds.add(tabId)
    seenTargetWebContentsIds.add(targetWebContentsId)
    return [{ cellId, tabId, targetWebContentsId, viewportRect }]
  })
  return splitViewports.length === value.length ? splitViewports : null
}

function uniquePositiveIntegerList(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length > 500) return null
  const seen = new Set<number>()
  const result: number[] = []
  for (const rawValue of value) {
    const id = nullablePositiveInteger(rawValue)
    if (id === null || seen.has(id)) return null
    seen.add(id)
    result.push(id)
  }
  return result
}

export function sanitizeNativeBrowserShellGeometry(
  value: unknown,
): NativeBrowserShellGeometry | null {
  if (!value || typeof value !== 'object') return null
  const input = value as Partial<NativeBrowserShellGeometry>
  if (input.protocolVersion !== NATIVE_BROWSER_SHELL_PROTOCOL_VERSION) return null
  const shellId = identifier(input.shellId)
  const layoutRevision = Number(input.layoutRevision)
  const nativeLayoutRevision = Number(input.nativeLayoutRevision)
  const sequence = Number(input.sequence)
  const windowContentBounds = geometryRect(input.windowContentBounds)
  const mainRendererFrame = geometryRect(input.mainRendererFrame)
  if (
    !shellId ||
    !Number.isInteger(layoutRevision) ||
    layoutRevision < 0 ||
    layoutRevision > Number.MAX_SAFE_INTEGER ||
    !Number.isInteger(nativeLayoutRevision) ||
    nativeLayoutRevision < 0 ||
    nativeLayoutRevision > Number.MAX_SAFE_INTEGER ||
    !Number.isInteger(sequence) ||
    sequence < 0 ||
    sequence > Number.MAX_SAFE_INTEGER ||
    !windowContentBounds ||
    !mainRendererFrame
  ) return null

  const sidebarFrame = optionalGeometryRect(input.sidebarFrame)
  const browserCardFrame = optionalGeometryRect(input.browserCardFrame)
  const toolbarFrame = optionalGeometryRect(input.toolbarFrame)
  const addressBarFrame = optionalGeometryRect(input.addressBarFrame)
  const omniboxActivationFrame = optionalGeometryRect(input.omniboxActivationFrame)
  const splitControlFrame = optionalGeometryRect(input.splitControlFrame)
  const sanitizedTearOutTargetLayout = input.tearOutTargetLayout == null
    ? null
    : tearOutTargetLayout(input.tearOutTargetLayout)
  const bookmarksFrame = optionalGeometryRect(input.bookmarksFrame)
  const viewportRect = optionalGeometryRect(input.viewportRect)
  const splitViewports = splitViewportGeometry(input.splitViewports)
  const managedViewportTargetWebContentsIds = uniquePositiveIntegerList(
    input.managedViewportTargetWebContentsIds,
  )
  const visibleViewportTargetWebContentsIds = uniquePositiveIntegerList(
    input.visibleViewportTargetWebContentsIds,
  )
  if (
    (input.sidebarFrame != null && !sidebarFrame) ||
    (input.browserCardFrame != null && !browserCardFrame) ||
    (input.toolbarFrame != null && !toolbarFrame) ||
    (input.addressBarFrame != null && !addressBarFrame) ||
    (input.omniboxActivationFrame != null && !omniboxActivationFrame) ||
    (input.splitControlFrame != null && !splitControlFrame) ||
    (input.tearOutTargetLayout != null && !sanitizedTearOutTargetLayout) ||
    (input.bookmarksFrame != null && !bookmarksFrame) ||
    (input.viewportRect != null && !viewportRect) ||
    splitViewports === null ||
    managedViewportTargetWebContentsIds === null ||
    visibleViewportTargetWebContentsIds === null
  ) return null

  const enabled = Boolean(input.enabled)
  const viewportVisibilityAuthoritative = Boolean(input.viewportVisibilityAuthoritative)
  const targetWebContentsId = nullablePositiveInteger(input.targetWebContentsId)
  if (enabled && (targetWebContentsId === null || viewportRect === null)) return null
  if (enabled && splitViewports.length > 0) return null
  if (!enabled && (targetWebContentsId !== null || viewportRect !== null)) return null
  const managedViewportTargetIds = new Set(managedViewportTargetWebContentsIds)
  if (
    visibleViewportTargetWebContentsIds.some((id) => !managedViewportTargetIds.has(id)) ||
    (!viewportVisibilityAuthoritative && (
      managedViewportTargetWebContentsIds.length > 0 ||
      visibleViewportTargetWebContentsIds.length > 0
    )) ||
    (viewportVisibilityAuthoritative && enabled && (
      targetWebContentsId === null || !managedViewportTargetIds.has(targetWebContentsId)
    )) ||
    (viewportVisibilityAuthoritative && splitViewports.some(
      (viewport) => !managedViewportTargetIds.has(viewport.targetWebContentsId),
    ))
  ) return null

  return {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    shellId,
    layoutRevision,
    nativeLayoutRevision,
    sequence,
    enabled,
    targetWebContentsId,
    windowContentBounds,
    mainRendererFrame,
    sidebarFrame,
    browserCardFrame,
    toolbarFrame,
    addressBarFrame,
    omniboxActivationFrame,
    splitControlFrame,
    tearOutTargetLayout: sanitizedTearOutTargetLayout,
    bookmarksFrame,
    viewportRect,
    splitViewports,
    viewportVisibilityAuthoritative,
    spaceCreationActive: input.spaceCreationActive === true,
    managedViewportTargetWebContentsIds,
    visibleViewportTargetWebContentsIds,
  }
}

function sanitizeTabSlotNode(
  value: unknown,
  validTabIds: ReadonlySet<number>,
  usedTabIds: Set<number>,
  depth = 0,
): NativeBrowserShellTabSlotNode | null {
  if (!value || typeof value !== 'object' || depth > 16) return null
  const input = value as Record<string, unknown>
  const id = identifier(input.id)
  if (!id) return null
  if (input.kind === 'leaf') {
    const tabId = Number(input.tabId)
    if (!Number.isInteger(tabId) || !validTabIds.has(tabId) || usedTabIds.has(tabId)) return null
    usedTabIds.add(tabId)
    return { kind: 'leaf', id, tabId }
  }
  if (input.kind !== 'split' || (input.axis !== 'horizontal' && input.axis !== 'vertical')) {
    return null
  }
  const children = Array.isArray(input.children)
    ? input.children.slice(0, 16).flatMap((child) => {
        const sanitized = sanitizeTabSlotNode(child, validTabIds, usedTabIds, depth + 1)
        return sanitized ? [sanitized] : []
      })
    : []
  if (children.length === 0) return null
  const sizes = Array.isArray(input.sizes)
    ? input.sizes.slice(0, children.length).map((size) => finiteNumber(size, 1, 0.01, 100))
    : undefined
  return {
    kind: 'split',
    id,
    axis: input.axis,
    children,
    ...(sizes?.length ? { sizes } : {}),
  }
}

function flattenTabSlotLeaves(
  node: NativeBrowserShellTabSlotNode,
): Array<Extract<NativeBrowserShellTabSlotNode, { kind: 'leaf' }>> {
  return node.kind === 'leaf' ? [node] : node.children.flatMap(flattenTabSlotLeaves)
}

type SplitPaneToolbarSanitizeOptions = {
  activeSlotId: string | null
  activeTabId: number | null
  focusedCellId: string | null
  knownTabIds: ReadonlySet<number>
  singlePaneEnabled: boolean
  slots: NativeBrowserShellState['splitLayout']['slots']
}

function activeSplitPaneLeaves(options: SplitPaneToolbarSanitizeOptions) {
  const activeSlot = (
    options.activeSlotId
      ? options.slots.find((slot) => slot.id === options.activeSlotId) ?? null
      : null
  ) ?? options.slots.find((slot) => (
    options.activeTabId !== null &&
    flattenTabSlotLeaves(slot.root).some((leaf) => leaf.tabId === options.activeTabId)
  )) ?? options.slots[0] ?? null
  const leaves = activeSlot ? flattenTabSlotLeaves(activeSlot.root) : []
  return leaves.length >= 2 ? leaves : []
}

function sanitizeSplitPaneToolbar(
  value: unknown,
  leaf: ReturnType<typeof activeSplitPaneLeaves>[number],
  knownTabIds: ReadonlySet<number>,
): NativeBrowserShellFocusedSplitPaneToolbar | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const input = value as Partial<NativeBrowserShellFocusedSplitPaneToolbar>
  const cellId = identifier(input.cellId)
  const tabId = nullablePositiveInteger(input.tabId)
  if (
    !cellId ||
    tabId === null ||
    !knownTabIds.has(tabId) ||
    leaf.id !== cellId ||
    leaf.tabId !== tabId
  ) return null
  const addressBarPresentation = sanitizeAddressBarPresentation(
    input.addressBarPresentation,
    knownTabIds,
  )
  if (addressBarPresentation.tabId !== tabId) return null
  const permissionPromptId = typeof input.permissionPromptId === 'string'
    ? input.permissionPromptId.trim().slice(0, 512) || null
    : null
  return {
    presentationRevision: Math.floor(finiteNumber(
      input.presentationRevision, 0, 0, Number.MAX_SAFE_INTEGER,
    )),
    cellId,
    tabId,
    bookmarksVisible: Boolean(input.bookmarksVisible),
    viewportHostingEligible: Boolean(input.viewportHostingEligible),
    addressBarPresentation,
    extensionToolbarVisible: Boolean(input.extensionToolbarVisible),
    extensionActions: extensionActions(input.extensionActions),
    terminalActionVisible: Boolean(input.terminalActionVisible),
    terminalActionEnabled: Boolean(input.terminalActionEnabled),
    diffActionVisible: Boolean(input.diffActionVisible),
    diffActionEnabled: Boolean(input.diffActionEnabled),
    pwaInstallActionVisible: Boolean(input.pwaInstallActionVisible),
    pwaInstallActionEnabled: Boolean(input.pwaInstallActionEnabled),
    pwaInstallAppName: typeof input.pwaInstallAppName === 'string'
      ? input.pwaInstallAppName.trim().slice(0, 160) || null
      : null,
    bookmarkActionVisible: Boolean(input.bookmarkActionVisible),
    bookmarkActionEnabled: Boolean(input.bookmarkActionEnabled),
    bookmarkActionBookmarked: Boolean(input.bookmarkActionBookmarked),
    permissionPromptHost: permissionPromptId && typeof input.permissionPromptHost === 'string'
      ? input.permissionPromptHost.trim().slice(0, 1_000) || null
      : null,
    permissionPromptId,
    permissionPromptKind: permissionPromptId && typeof input.permissionPromptKind === 'string'
      ? input.permissionPromptKind.trim().slice(0, 128) || null
      : null,
    siteMenuVisible: Boolean(input.siteMenuVisible),
    siteActionEnabled: Boolean(input.siteActionEnabled),
    siteActionMenuOpen: Boolean(input.siteActionMenuOpen),
    siteActionPrivateBrowsing: Boolean(input.siteActionPrivateBrowsing),
    splitActionVisible: Boolean(input.splitActionVisible),
    splitActionEnabled: Boolean(input.splitActionEnabled),
    closeSplitVisible: Boolean(input.closeSplitVisible),
    closeSplitEnabled: Boolean(input.closeSplitEnabled),
    trailingExtensionActionCount: Math.floor(finiteNumber(
      input.trailingExtensionActionCount, 0, 0, 50,
    )),
    trailingTerminalActionVisible: Boolean(input.trailingTerminalActionVisible),
    trailingDiffActionVisible: Boolean(input.trailingDiffActionVisible),
    trailingCloseSplitVisible: Boolean(input.trailingCloseSplitVisible),
  }
}

function sanitizeSplitPaneToolbars(
  value: unknown,
  options: SplitPaneToolbarSanitizeOptions,
): NativeBrowserShellFocusedSplitPaneToolbar[] {
  if (options.singlePaneEnabled || !Array.isArray(value)) return []
  const leaves = activeSplitPaneLeaves(options)
  if (leaves.length === 0) return []
  const leafByCellId = new Map(leaves.map((leaf) => [leaf.id, leaf]))
  const seenCellIds = new Set<string>()
  const seenTabIds = new Set<number>()
  const toolbarByCellId = new Map<string, NativeBrowserShellFocusedSplitPaneToolbar>()
  for (const candidate of value.slice(0, 500)) {
    const candidateCellId = candidate && typeof candidate === 'object' && !Array.isArray(candidate)
      ? identifier((candidate as { cellId?: unknown }).cellId)
      : ''
    const leaf = leafByCellId.get(candidateCellId)
    if (!leaf || seenCellIds.has(leaf.id) || seenTabIds.has(leaf.tabId)) continue
    const toolbar = sanitizeSplitPaneToolbar(candidate, leaf, options.knownTabIds)
    if (!toolbar) continue
    seenCellIds.add(leaf.id)
    seenTabIds.add(leaf.tabId)
    const focused = leaf.id === options.focusedCellId && leaf.tabId === options.activeTabId
    const paneToolbar = {
      ...toolbar,
    }
    toolbarByCellId.set(leaf.id, focused ? paneToolbar : {
      ...paneToolbar,
      extensionToolbarVisible: paneToolbar.extensionToolbarVisible,
      extensionActions: paneToolbar.extensionActions,
      terminalActionVisible: paneToolbar.terminalActionVisible,
      terminalActionEnabled: paneToolbar.terminalActionEnabled,
      diffActionVisible: paneToolbar.diffActionVisible,
      diffActionEnabled: paneToolbar.diffActionEnabled,
      pwaInstallActionVisible: paneToolbar.pwaInstallActionVisible,
      pwaInstallActionEnabled: paneToolbar.pwaInstallActionEnabled,
      pwaInstallAppName: paneToolbar.pwaInstallAppName,
      bookmarkActionVisible: paneToolbar.bookmarkActionVisible,
      bookmarkActionEnabled: paneToolbar.bookmarkActionEnabled,
      bookmarkActionBookmarked: paneToolbar.bookmarkActionBookmarked,
      permissionPromptHost: paneToolbar.permissionPromptHost,
      permissionPromptId: paneToolbar.permissionPromptId,
      permissionPromptKind: paneToolbar.permissionPromptKind,
      siteMenuVisible: paneToolbar.siteMenuVisible,
      siteActionEnabled: paneToolbar.siteActionEnabled,
      siteActionMenuOpen: false,
      siteActionPrivateBrowsing: paneToolbar.siteActionPrivateBrowsing,
      splitActionVisible: paneToolbar.splitActionVisible,
      splitActionEnabled: paneToolbar.splitActionEnabled,
      closeSplitVisible: paneToolbar.closeSplitVisible && paneToolbar.trailingCloseSplitVisible,
      closeSplitEnabled: paneToolbar.closeSplitEnabled && paneToolbar.trailingCloseSplitVisible,
    })
  }
  return leaves.flatMap((leaf) => {
    const toolbar = toolbarByCellId.get(leaf.id)
    return toolbar ? [toolbar] : []
  })
}

function sanitizeBookmarkBarItems(value: unknown): NativeBrowserShellBookmarkBarItem[] {
  if (!Array.isArray(value)) return []
  const seenIds = new Set<string>()
  const budget = { remaining: 500 }

  const sanitizeItem = (raw: unknown, depth: number): NativeBrowserShellBookmarkBarItem | null => {
    if (
      !raw ||
      typeof raw !== 'object' ||
      Array.isArray(raw) ||
      depth > 12 ||
      budget.remaining <= 0
    ) return null
    const input = raw as Record<string, unknown>
    const id = identifier(input.id, 512)
    if (!id || seenIds.has(id)) return null
    seenIds.add(id)
    budget.remaining -= 1
    const title = String(input.title ?? '').trim().slice(0, 1_000)
    if (input.type === 'bookmark') {
      const url = typeof input.url === 'string' ? input.url.trim().slice(0, 16_384) : ''
      if (!url) return null
      const faviconUrl = typeof input.faviconUrl === 'string'
        && input.faviconUrl.toLowerCase().startsWith('data:image/')
        && input.faviconUrl.length <= 192 * 1024
        ? input.faviconUrl
        : null
      return {
        type: 'bookmark',
        id,
        title: title || url,
        url,
        faviconUrl,
        children: [],
      }
    }
    if (input.type !== 'folder') return null
    const children = Array.isArray(input.children)
      ? input.children.flatMap((child) => {
          const item = sanitizeItem(child, depth + 1)
          return item ? [item] : []
        })
      : []
    return {
      type: 'folder',
      id,
      title: title || 'Untitled folder',
      url: null,
      faviconUrl: null,
      children,
    }
  }

  return value.flatMap((raw) => {
    const item = sanitizeItem(raw, 0)
    return item ? [item] : []
  })
}

const CHAT_PR_INDICATORS: Record<PullRequestIndicator, true> = {
  open: true, draft: true, merged: true, closed: true, pending: true,
  failed: true, blocked: true, ready: true, queued: true, unknown: true,
}

function sanitizeChatIndicators(value: unknown): ChatTabIndicators | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const input = value as Record<string, unknown>
  const status = input.pullRequest
  const state = input.pullRequestState
  return {
    worktree: input.worktree === true,
    pullRequest: status == null ? null
      : typeof status === 'string' && Object.hasOwn(CHAT_PR_INDICATORS, status)
        ? status as PullRequestIndicator : 'unknown',
    ...(status != null && (state === 'open' || state === 'draft' || state === 'merged' || state === 'closed')
      ? { pullRequestState: state } : {}),
    pullRequestCount: typeof input.pullRequestCount === 'number' && Number.isSafeInteger(input.pullRequestCount)
      ? Math.min(1_000, Math.max(0, input.pullRequestCount)) : 0,
    tooltip: typeof input.tooltip === 'string' ? input.tooltip.slice(0, 2_000) : '',
  }
}

export function sanitizeNativeBrowserShellState(value: unknown): NativeBrowserShellState {
  const input = value && typeof value === 'object' ? (value as Partial<NativeBrowserShellState>) : {}
  const shellId = String(input.shellId ?? '').slice(0, 256)
  const seenTabIds = new Set<number>()
  const tabs = Array.isArray(input.tabs)
    ? input.tabs.slice(0, 500).flatMap((tab) => {
        const tabId = Number(tab?.tabId)
        if (!Number.isInteger(tabId) || tabId <= 0 || seenTabIds.has(tabId)) return []
        seenTabIds.add(tabId)
        const chatIndicators = sanitizeChatIndicators(tab?.chatIndicators)
        return [
          {
            tabId,
            title: String(tab?.title ?? '').slice(0, 1_000),
            url: String(tab?.url ?? '').slice(0, 16_384),
            active: Boolean(tab?.active),
            pinned: Boolean(tab?.pinned),
            loading: Boolean(tab?.loading),
            canGoBack: Boolean(tab?.canGoBack),
            canGoForward: Boolean(tab?.canGoForward),
            audible: Boolean(tab?.audible),
            muted: Boolean(tab?.muted),
            ...(tab?.chatInspectorAvailable === true ? { chatInspectorAvailable: true } : {}),
            ...(chatIndicators ? { chatIndicators } : {}),
            ...(typeof tab?.agentControlId === 'string' && tab.agentControlId.length <= 1_000
              ? { agentControlId: tab.agentControlId } : {}),
            ...(tab?.faviconStatus === 'streaming' || tab?.faviconStatus === 'done'
              ? { faviconStatus: tab.faviconStatus } : {}),
            favicons: Array.isArray(tab?.favicons)
              ? tab.favicons.slice(0, 8).map((favicon) => String(favicon).slice(0, 16_384))
              : [],
          },
        ]
      })
    : []
  const knownTabIds = new Set(tabs.map((tab) => tab.tabId))
  const seenGroupIds = new Set<string>()
  const groupedTabIds = new Set<number>()
  const tabGroups = Array.isArray(input.tabGroups)
    ? input.tabGroups.slice(0, 250).flatMap((group) => {
        const id = identifier(group?.id)
        if (!id || seenGroupIds.has(id)) return []
        seenGroupIds.add(id)
        const tabIds = Array.isArray(group?.tabIds)
          ? group.tabIds.slice(0, 500).map(Number).filter((tabId) => {
              if (!Number.isInteger(tabId) || !knownTabIds.has(tabId) || groupedTabIds.has(tabId)) {
                return false
              }
              groupedTabIds.add(tabId)
              return true
            })
          : []
        return [{
          id,
          name: String(group?.name ?? 'Tab Group').slice(0, 1_000),
          ...(group?.nameLoading === true ? { nameLoading: true } : {}),
          ...(typeof group?.nameGeneration === 'number' && Number.isSafeInteger(group.nameGeneration) && group.nameGeneration > 0
            ? { nameGeneration: group.nameGeneration } : {}),
          tabIds,
          collapsed: Boolean(group?.collapsed),
          ...(typeof group?.color === 'string' ? { color: group.color.slice(0, 32) } : {}),
          pinned: Boolean(group?.pinned),
          ...(typeof group?.kind === 'string' ? { kind: group.kind.slice(0, 64) } : {}),
          managed: Boolean(group?.managed),
          ...(typeof group?.projectId === 'string'
            ? { projectId: group.projectId.slice(0, 1_000) }
            : {}),
          ...(typeof group?.workspaceKind === 'string'
            ? { workspaceKind: group.workspaceKind.slice(0, 64) }
            : {}),
          ...(typeof group?.emptyGroupOrderIndex === 'number' &&
            Number.isFinite(group.emptyGroupOrderIndex)
            ? { emptyGroupOrderIndex: Math.max(0, Math.floor(group.emptyGroupOrderIndex)) }
            : {}),
          ...(typeof group?.nativeOrderIndex === 'number' && Number.isSafeInteger(group.nativeOrderIndex) && group.nativeOrderIndex >= 0
            ? { nativeOrderIndex: group.nativeOrderIndex } : {}),
        }]
      })
    : []
  const usedSlotTabIds = new Set<number>()
  const seenSlotIds = new Set<string>()
  const slots = Array.isArray(input.splitLayout?.slots)
    ? input.splitLayout.slots.slice(0, 500).flatMap((slot) => {
        const id = identifier(slot?.id)
        if (!id || seenSlotIds.has(id)) return []
        const root = sanitizeTabSlotNode(slot?.root, knownTabIds, usedSlotTabIds)
        if (!root) return []
        seenSlotIds.add(id)
        return [{ id, root }]
      })
    : []
  const requestedActiveTabId = Number(input.activeTabId)
  const activeTabId = Number.isInteger(requestedActiveTabId) && knownTabIds.has(requestedActiveTabId)
    ? requestedActiveTabId
    : null
  const sidebarMinimumWidth = finiteNumber(
    input.sidebarMinimumWidth,
    NATIVE_BROWSER_SHELL_SIDEBAR_MINIMUM_WIDTH,
    160,
    600,
  )
  const singlePaneLayout = sanitizePaneToolbarLayout(input.singlePaneLayout)
  const sanitizedSinglePaneLayout = {
    ...singlePaneLayout,
    enabled:
      singlePaneLayout.enabled &&
      singlePaneLayout.targetWebContentsId !== null &&
      knownTabIds.has(singlePaneLayout.targetWebContentsId),
  }
  const activeSlotId = input.splitLayout?.activeSlotId == null
    ? null
    : identifier(input.splitLayout.activeSlotId)
  const focusedCellId = input.splitLayout?.focusedCellId == null
    ? null
    : identifier(input.splitLayout.focusedCellId)
  const activeSlot = (
    activeSlotId
      ? slots.find((slot) => slot.id === activeSlotId) ?? null
      : null
  ) ?? slots.find((slot) => (
    activeTabId !== null && flattenTabSlotLeaves(slot.root).some((leaf) => leaf.tabId === activeTabId)
  )) ?? slots[0] ?? null
  const activeSlotTabIds = new Set(
    activeSlot ? flattenTabSlotLeaves(activeSlot.root).map((leaf) => leaf.tabId) : [],
  )
  const requestedContentFullscreenWebContentsId = nullablePositiveInteger(
    input.contentFullscreenWebContentsId,
  )
  const contentFullscreenWebContentsId = requestedContentFullscreenWebContentsId !== null
    && knownTabIds.has(requestedContentFullscreenWebContentsId)
    && activeSlotTabIds.has(requestedContentFullscreenWebContentsId)
    ? requestedContentFullscreenWebContentsId
    : null
  const splitPaneToolbarOptions = {
    activeSlotId,
    activeTabId,
    focusedCellId,
    knownTabIds,
    singlePaneEnabled: sanitizedSinglePaneLayout.enabled,
    slots,
  }
  const splitPaneToolbars = sanitizeSplitPaneToolbars(
    input.splitPaneToolbars,
    splitPaneToolbarOptions,
  )
  const addressBarPresentation = sanitizeAddressBarPresentation(
    input.addressBarPresentation,
    knownTabIds,
  )
  const downloadsPresentation = input.downloadsPresentation
    && typeof input.downloadsPresentation === 'object'
    ? input.downloadsPresentation
    : null
  const bookmarkBar = input.bookmarkBar && typeof input.bookmarkBar === 'object'
    ? input.bookmarkBar
    : null
  const updatePresentation = input.updatePresentation && typeof input.updatePresentation === 'object'
    ? input.updatePresentation : null
  const spaceLook = parseSpaceLook(input.spaceLook)
  return {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    revision: finiteNumber(input.revision, 0, 0, Number.MAX_SAFE_INTEGER),
    nativeRevision: finiteNumber(input.nativeRevision, 0, 0, Number.MAX_SAFE_INTEGER),
    nativeLayoutRevision: finiteNumber(input.nativeLayoutRevision, 0, 0, Number.MAX_SAFE_INTEGER),
    shellId,
    profileName: String(input.profileName ?? 'Profile').slice(0, 160),
    spaceSwipeHaptics: input.spaceSwipeHaptics !== false,
    sidebarOnRight: input.sidebarOnRight === true,
    stackSplitTabFavicons: input.stackSplitTabFavicons === true,
    spaceCreation: {
      profileId: typeof input.spaceCreation?.profileId === 'string' ? input.spaceCreation.profileId.slice(0, 256) : '',
      requestId: finiteNumber(input.spaceCreation?.requestId, 0, 0, Number.MAX_SAFE_INTEGER),
      profiles: Array.isArray(input.spaceCreation?.profiles) ? input.spaceCreation.profiles.slice(0, 100).flatMap(profile =>
        profile && typeof profile.id === 'string' && profile.id && profile.id.length <= 256
          ? [{ id: profile.id, name: String(profile.name ?? 'Profile').slice(0, 160) }] : []) : [],
    },
    ...(spaceLook ? { spaceLook } : {}),
    spaces: Array.isArray(input.spaces) ? input.spaces.slice(0, 100).flatMap((space, index, all) => {
      if (!space || typeof space.id !== 'string' || !space.id || space.id.length > 256
        || all.findIndex(other => other?.id === space.id) !== index) return []
      const icon = parseSpaceIcon(space.icon)
      return [{ id: space.id, name: String(space.name ?? 'Space').slice(0, 160),
        ...(icon ? { icon } : {}),
        ...(typeof space.shortcut === 'string' ? { shortcut: space.shortcut.slice(0, 64) } : {}),
        color: /^#[0-9a-f]{6}$/i.test(space.color) ? space.color : '#808080', active: space.active === true }]
    }) : [],
    accentColor: String(input.accentColor ?? '#7c5cff').slice(0, 16),
    dark: Boolean(input.dark),
    privateWindow: input.privateWindow === true,
    pagePopup: input.pagePopup === true,
    chatTextColor: typeof input.chatTextColor === 'string' && /^#[0-9a-f]{6}$/i.test(input.chatTextColor)
      ? input.chatTextColor : undefined,
    sidebarCollapsed: Boolean(input.sidebarCollapsed),
    activeTabId,
    sidebarWidth: finiteNumber(
      input.sidebarWidth,
      NATIVE_BROWSER_SHELL_SIDEBAR_WIDTH,
      sidebarMinimumWidth,
      600,
    ),
    sidebarMinimumWidth,
    contentFullscreen: contentFullscreenWebContentsId !== null,
    contentFullscreenWebContentsId,
    browserContentHidden: Boolean(input.browserContentHidden),
    singlePaneLayout: sanitizedSinglePaneLayout,
    splitPaneToolbars,
    addressBarPresentation,
    nativeSplitControlEnabled: Boolean(input.nativeSplitControlEnabled),
    projectsCollapsed: Boolean(input.projectsCollapsed),
    downloadsPresentation: {
      visible: Boolean(downloadsPresentation?.visible),
      showProgress: Boolean(downloadsPresentation?.showProgress),
      progress: finiteNumber(downloadsPresentation?.progress, 0, 0, 1),
      progressCompletionMs: finiteNumber(
        downloadsPresentation?.progressCompletionMs,
        0,
        0,
        60_000,
      ),
      shimmering: Boolean(downloadsPresentation?.shimmering),
    },
    updatePresentation: {
      visible: updatePresentation?.visible === true,
      busy: updatePresentation?.busy === true,
      label: updatePresentation?.label === 'Restart' ? 'Restart' : 'Update',
      tooltip: String(updatePresentation?.tooltip ?? 'Update available').slice(0, 240),
    },
    bookmarkBar: {
      revision: Math.floor(finiteNumber(
        bookmarkBar?.revision,
        0,
        0,
        Number.MAX_SAFE_INTEGER,
      )),
      visibility:
        bookmarkBar?.visibility === 'always' ||
        bookmarkBar?.visibility === 'never'
          ? bookmarkBar.visibility
          : 'newtab',
      items: sanitizeBookmarkBarItems(bookmarkBar?.items),
    },
    tabs: tabs.map((tab) => ({ ...tab, active: tab.tabId === activeTabId })),
    tabGroups,
    tabSections: (() => {
      const seenSectionIds = new Set<string>()
      const knownGroupIds = new Set(tabGroups.map((group) => group.id))
      return Array.isArray(input.tabSections)
        ? input.tabSections.slice(0, 250).flatMap((section) => {
            const id = identifier(section?.id, 1_000)
            if (!id || seenSectionIds.has(id)) return []
            seenSectionIds.add(id)
            const seenSectionGroupIds = new Set<string>()
            const groupIds = Array.isArray(section?.groupIds)
              ? section.groupIds.slice(0, 250).flatMap((groupId) => {
                  const normalized = identifier(groupId)
                  if (!knownGroupIds.has(normalized) || seenSectionGroupIds.has(normalized)) return []
                  seenSectionGroupIds.add(normalized)
                  return [normalized]
                })
              : []
            return [{
              id,
              title: String(section?.title ?? '').slice(0, 1_000),
              groupIds,
              rootPath: String(section?.rootPath ?? '').slice(0, 16_384),
              collapsed: Boolean(section?.collapsed),
            }]
          })
        : []
    })(),
    splitLayout: {
      slots,
      activeSlotId,
      focusedCellId,
    },
  }
}
