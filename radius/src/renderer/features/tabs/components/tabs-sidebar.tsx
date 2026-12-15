import { NEWTAB_URL } from '@shared/internal-pages/urls'
import {
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent,
  type SetStateAction,
  type UIEvent,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { projectFolderIconDataUri } from '@inspector/brand-icons/file-icons'

import { TabsSidebarVisibility, TabsSidebarVisibilityContext } from './tabs-sidebar-visibility'

import {
  TabsSidebarFooter,
  TabsSidebarHeader,
  TabsSidebarProjectsHeader,
  TabsSidebarResizeHandle,
  TabsSidebarTabsHeader,
} from '@renderer/features/tabs/components/tabs-sidebar-chrome'
import { TabsSidebarRows } from '@renderer/features/tabs/components/tabs-sidebar-rows'
import {
  TabsSidebarDragGhost,
  type SidebarRendererDragGhost,
} from '@renderer/features/tabs/components/tabs-sidebar-drag-ghost'
import { TabsSidebarPinnedSection } from '@renderer/features/tabs/components/tabs-sidebar-pinned-section'
import { TabsSidebarSectionBoundary } from '@renderer/features/tabs/components/tabs-sidebar-section-boundary'
import { useAgentClaimedTabIds } from '@renderer/features/tabs/agent-tabs/use-agent-claimed-tab-ids'
import { useTabsBar } from '@renderer/features/tabs/context/tabs-context'
import { useTabHoverCard } from '@renderer/features/tabs/hooks/use-tab-hover-card'
import { useSidebarCollapsedGroupDwell } from '@renderer/features/tabs/hooks/use-sidebar-collapsed-group-dwell'
import { useSidebarDragGeometry } from '@renderer/features/tabs/hooks/use-sidebar-drag-geometry'
import { useSidebarGroupDragController } from '@renderer/features/tabs/hooks/use-sidebar-group-drag-controller'
import { useSidebarHoverInsertion } from '@renderer/features/tabs/hooks/use-sidebar-hover-insertion'
import { useSidebarLayoutState } from '@renderer/features/tabs/hooks/use-sidebar-layout-state'
import { useSidebarPendingGroupDrop } from '@renderer/features/tabs/hooks/use-sidebar-pending-group-drop'
import { useSidebarPinnedSectionLayout } from '@renderer/features/tabs/hooks/use-sidebar-pinned-section-layout'
import { useSidebarPointerGestureController } from '@renderer/features/tabs/hooks/use-sidebar-pointer-gesture-controller'
import { useRafCoalescedPreviewUpdate } from '@renderer/features/tabs/hooks/use-raf-coalesced-preview-update'
import {
  applySidebarRuntimeTransformCommandFrame,
  clearSidebarRuntimeTransformCommandFrame,
  useSidebarRowTransformProjection,
} from '@renderer/features/tabs/hooks/use-sidebar-row-transform-projection'
import { useSidebarRowActions } from '@renderer/features/tabs/hooks/use-sidebar-row-actions'
import { useSidebarRowProps } from '@renderer/features/tabs/hooks/use-sidebar-row-props'
import { useSidebarTabDragController } from '@renderer/features/tabs/hooks/use-sidebar-tab-drag-controller'
import { useSidebarTabReorderShims } from '@renderer/features/tabs/hooks/use-sidebar-tab-reorder-shims'
import {
  useSidebarMeasuredVerticalMotion,
  useSidebarLogicalVerticalMotion,
  useSidebarMotionController,
} from '@renderer/features/tabs/hooks/use-sidebar-motion-controller'
import { useSidebarWidth } from '@renderer/features/tabs/hooks/use-sidebar-width'
import {
  appendSidebarEntriesForMissingTabIds,
  alignSidebarLayoutTopToRenderedList,
  buildSidebarLayoutSnapshot,
  buildSidebarSlotsWithPlaceholder,
  coalesceRepeatedSidebarSectionSlots,
  resolveSidebarListPaddingTop,
  resolveSidebarTabHorizontalGeometry,
  SIDEBAR_LAYOUT_METRICS,
  type SidebarBlockReorderPreviewState,
  type SidebarSourceGroupPlaceholder,
} from '@renderer/features/tabs/lib/sidebar-layout-model'
import {
  projectSidebarTabGroupsForPreview,
  type SidebarTabPreviewShape,
} from '@renderer/features/tabs/lib/sidebar-drag-model'
import {
  createSidebarTabPreviewDataUrl,
} from '@renderer/features/tabs/lib/sidebar-preview-renderer'
import {
  type SidebarPendingGroupDropProjection,
} from '@renderer/features/tabs/lib/sidebar-pending-group-drop'
import {
  assertSidebarRuntimeGroupBackgroundInvariant,
  createSidebarPendingDropProjection,
  sidebarDragProjectionBackgroundGroupId,
  type SidebarDragProjection,
} from '@renderer/features/tabs/lib/sidebar-drag-projection'
import {
  buildSidebarTabGroupIdByTabId,
} from '@renderer/features/tabs/lib/sidebar-tab-groups'
import {
  buildSidebarGroupSectionMap,
  SIDEBAR_PINNED_GROUP_SECTION_MARGIN_TOP_PX,
  buildSidebarSectionsModel,
  resolveSidebarPinnedGroupBoundaryTop,
  type SidebarGroupSectionModel,
  type SidebarSectionId,
} from '@renderer/features/tabs/lib/sidebar-sections'
import {
  normalizeProjectRootPath,
} from '@renderer/features/chat/lib/chat-project-domain'
import {
  buildRadiusCoreProjectSettingsPageUrl,
  parseProjectSettingsPageUrl,
} from '@shared/internal-pages/urls'
import {
  applySidebarPinnedRuntimeTransformCommandFrame,
  buildSidebarPinnedRuntimeTransformCommand,
  clearSidebarPinnedRuntimeTransformCommandFrame,
  type SidebarPinnedRuntimePreviewState,
} from '@renderer/features/tabs/lib/sidebar-pinned-runtime-preview'
import {
  SIDEBAR_PINNED_GROUP_MODEL_HEIGHT_PROPERTY,
  applySidebarPinnedGroupRuntimeGeometry,
  resolveSidebarPinnedGroupGeometry,
  type SidebarPinnedGroupModelGeometry,
} from '@renderer/features/tabs/lib/sidebar-pinned-group-geometry'
import { recordSidebarDragPerformanceCounter } from '@renderer/features/tabs/lib/sidebar-drag-performance'
import {
  markSidebarDragFrameBenchmarkReactCommit,
  markSidebarDragFrameBenchmarkRuntimeMiss,
  markSidebarDragFrameBenchmarkVisualWrite,
} from '@renderer/features/tabs/lib/sidebar-drag-frame-benchmark'
import {
  SIDEBAR_FOOTER_RUNTIME_ROW_KEY,
  createSidebarRuntimeTransformCommand,
  mergeSidebarRuntimeTransformCommands,
  prepareSidebarDragTransaction,
  type SidebarDragTransactionActiveDrag,
  type SidebarRuntimeTransformCommand,
} from '@renderer/features/tabs/lib/sidebar-drag-transaction'
import {
  captureSidebarPinnedLayoutDebugState,
  captureSidebarPointerHitDebugState,
  captureSidebarVisualDebugState,
  captureSidebarVisualDebugSnapshot,
  isSidebarDragDebugAlwaysEnabled,
  isSidebarDragDebugEnabled,
  logSidebarDragDebug,
  logSidebarDragDebugAlways,
} from '@renderer/features/tabs/lib/sidebar-drag-debug-log'
import { benchmarkTime } from '@renderer/features/tabs/lib/benchmark-diagnostics'
import {
  prepareSidebarDragScene,
  resolvePreparedSidebarDragSceneTargetCommand,
  type PreparedSidebarDragScene,
} from '@renderer/features/tabs/lib/sidebar-drag-scene'
import {
  narrowSidebarTabSlotEntryToLeaves,
  splitSidebarTabSlotEntriesForPartialDrag,
  type TabSlotEntry,
} from '@renderer/features/tabs/lib/sidebar-tab-slot-entries'
import {
  isProjectFolderTabGroup,
  orderPinnedTabGroupsBySection,
  type TabGroupMembershipTarget,
} from '@renderer/features/tabs/groups/tab-groups'
import {
  SIDEBAR_TAB_GEOMETRY,
} from '@renderer/features/tabs/lib/sidebar-drag-constants'
import {
  getScreenPointFromMouse,
  getScreenRect,
  readSidebarRowLayoutRect,
  screenRectToClientRect,
} from '@renderer/features/tabs/lib/sidebar-screen-geometry'
import { planSidebarGhostMotion } from '@renderer/features/tabs/lib/sidebar-motion-model'
import { useDragOrClick } from '@renderer/shared/hooks/use-drag-or-click'
import { getBrowserTabChromeTitle } from '@renderer/features/tabs/lib/browser-tab-title'
import type { TabsSidebarEditingTabTitle } from '@renderer/features/tabs/components/tabs-sidebar-row-types'

type SidebarStyle = CSSProperties & Record<`--${string}`, string | number | undefined>
type DraggingGroupVisual = { groupId: string; offsetY: number }
type PinnedGroupReorderPreview = { groupId: string; targetGroupIndex: number }
type SidebarRenderRows = ReturnType<typeof useSidebarLayoutState>['renderRows']
const SIDEBAR_SCROLL_AFFORDANCE_EPSILON_PX = 0.5
// Keep the steady-state DOM bounded before the tab-command stress range.
// Drag/edit flows explicitly disable virtualization below, so they still get
// the complete row set while ordinary Cmd+T/Cmd+W mutations only mount the
// visible neighborhood. A two-to-four-row cushion is enough for wheel/trackpad
// scroll without paying to mount another viewport of hidden tab chrome.
// Keep close bursts windowed through the common 20-30 tab range. At 24 rows
// the old threshold abruptly mounted the whole sidebar and enabled row FLIP
// motion in the middle of repeated Cmd+W, producing 100-150ms frames. Drag and
// edit flows still explicitly disable virtualization when full geometry is
// required.
const SIDEBAR_VIRTUALIZATION_THRESHOLD_ROWS = 12
const SIDEBAR_VIRTUALIZATION_OVERSCAN_PX = 160
// Mirrors browser-shell.css: `.tabs-sidebar__list` spacing. Keep this tied to
// the layout model so virtual spacers and row layout drift together.
const SIDEBAR_VIRTUALIZATION_LIST_GAP_PX = SIDEBAR_LAYOUT_METRICS.listGap
// How long virtualization stays disabled after a drag gesture (and its
// two-frame motion-suppression latch) ends. The post-drop FLIP settle runs
// for SIDEBAR_MOTION_DEFAULTS.durationMs (200ms) once suppression lifts;
// re-virtualizing earlier unmounts rows into spacers mid-animation and the
// enable gate below would cancel the settle entirely, so hold through the
// animation plus a two-frame margin.
const SIDEBAR_VIRTUALIZATION_SETTLE_HOLD_MS = 240
const SIDEBAR_STRUCTURAL_MEASUREMENT_DELAY_MS = 160
const SIDEBAR_SECTION_COLLAPSE_STORAGE_KEY = 'browser-shell:sidebar-sections:collapsed:v1'
const PROJECTS_EMPTY_ROW_HEIGHT_PX = 88
const PROJECTS_EMPTY_SECTION_BOTTOM_GUTTER_PX = 8
const PROJECTS_PINNED_GROUP_BOUNDARY_HEIGHT_PX = 8
const TABS_SECTION_HEADER_HEIGHT_PX = 30
const TABS_SECTION_CHROME_AFTER_PROJECTS_PX =
  PROJECTS_PINNED_GROUP_BOUNDARY_HEIGHT_PX +
  TABS_SECTION_HEADER_HEIGHT_PX +
  SIDEBAR_LAYOUT_METRICS.listGap * 2
const PROJECTS_TABS_BOUNDARY_RUNTIME_ROW_KEY = 'section-chrome:projects-tabs-boundary'
const TABS_HEADER_RUNTIME_ROW_KEY = 'section-chrome:tabs-header'

const SIDEBAR_WINDOW_DRAG_INTERACTIVE_SELECTOR = [
  'button',
  'input',
  'textarea',
  'select',
  'a',
  '[role="button"]',
  '[data-no-window-drag]',
  '.tabs-sidebar__tab',
  '.tabs-sidebar__pinned-tab',
  '.tabs-sidebar__group-header',
  '.tabs-sidebar__footer-item',
  '.tabs-sidebar__resize-handle',
].join(',')

function readCollapsedSidebarSectionIds(): Set<SidebarSectionId> {
  if (typeof window === 'undefined') return new Set()
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(SIDEBAR_SECTION_COLLAPSE_STORAGE_KEY) ?? '[]',
    ) as unknown
    if (!Array.isArray(parsed)) return new Set()
    return new Set(
      parsed.filter((value): value is SidebarSectionId =>
        value === 'pinned-tabs' ||
        value === 'pinned-tab-groups' ||
        value === 'normal-tabs' ||
        (typeof value === 'string' && value.startsWith('project:'))
      ),
    )
  } catch {
    return new Set()
  }
}

function writeCollapsedSidebarSectionIds(sectionIds: ReadonlySet<SidebarSectionId>) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(
      SIDEBAR_SECTION_COLLAPSE_STORAGE_KEY,
      JSON.stringify([...sectionIds]),
    )
  } catch {
    // Storage can be unavailable in constrained renderer contexts.
  }
}

function sidebarVirtualWindowForScrollArea(input: {
  scrollArea: HTMLDivElement | null
  strip: HTMLUListElement | null
}): { bottom: number; top: number } {
  const { scrollArea, strip } = input
  if (!scrollArea || !strip) {
    return { top: 0, bottom: Number.POSITIVE_INFINITY }
  }
  const top = Math.max(0, scrollArea.scrollTop - strip.offsetTop)
  return {
    top,
    bottom: top + scrollArea.clientHeight,
  }
}

function findSidebarVirtualStartIndex(rows: SidebarRenderRows, top: number): number {
  let low = 0
  let high = rows.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    const row = rows[mid]
    if (!row || row.layout.top + row.layout.height >= top) {
      high = mid
    } else {
      low = mid + 1
    }
  }
  return low < rows.length ? low : -1
}

function findSidebarVirtualEndIndex(
  rows: SidebarRenderRows,
  bottom: number,
  startIndex: number,
): number {
  let low = Math.max(0, startIndex)
  let high = rows.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    const row = rows[mid]
    if (!row || row.layout.top > bottom) {
      high = mid
    } else {
      low = mid + 1
    }
  }
  return low
}

function sidebarVirtualRows(
  rows: SidebarRenderRows,
  window: { bottom: number; top: number },
  listPaddingTopPx: number,
): {
  rows: SidebarRenderRows
  spacers: { after: number; before: number } | null
} {
  if (rows.length <= SIDEBAR_VIRTUALIZATION_THRESHOLD_ROWS) {
    return { rows, spacers: null }
  }

  const top = Math.max(0, window.top - SIDEBAR_VIRTUALIZATION_OVERSCAN_PX)
  const bottom = window.bottom + SIDEBAR_VIRTUALIZATION_OVERSCAN_PX
  // The scroll offset can transiently point past every row (e.g. right after
  // a mass close); clamp into the valid range instead of collapsing the list
  // to zero rows + zero spacers for that frame.
  const firstMatchIndex = findSidebarVirtualStartIndex(rows, top)
  const startIndex = firstMatchIndex < 0 ? rows.length - 1 : firstMatchIndex

  let endIndex = findSidebarVirtualEndIndex(rows, bottom, startIndex)
  endIndex = Math.max(endIndex, startIndex + 1)

  const visibleRows = rows.slice(startIndex, endIndex)
  const firstRow = visibleRows[0]
  const lastRow = visibleRows[visibleRows.length - 1]
  const finalRow = rows[rows.length - 1]
  if (!firstRow || !lastRow || !finalRow) {
    return { rows: [], spacers: { before: 0, after: 0 } }
  }

  const before = Math.max(
    0,
    firstRow.layout.top -
      listPaddingTopPx -
      SIDEBAR_VIRTUALIZATION_LIST_GAP_PX,
  )
  const lastRowBottom = lastRow.layout.top + lastRow.layout.height
  const totalRowsBottom = finalRow.layout.top + finalRow.layout.height
  const after = Math.max(
    0,
    totalRowsBottom -
      lastRowBottom -
      SIDEBAR_VIRTUALIZATION_LIST_GAP_PX,
  )

  return {
    rows: visibleRows,
    spacers: { before, after },
  }
}

function shouldStartSidebarWindowDrag(event: PointerEvent<HTMLElement>): boolean {
  const target = event.target
  if (!(target instanceof Element)) return true
  return !target.closest(SIDEBAR_WINDOW_DRAG_INTERACTIVE_SELECTOR)
}

function omitFooterRuntimeTransform(
  command: SidebarRuntimeTransformCommand,
  footerDocked: boolean,
): SidebarRuntimeTransformCommand {
  if (!footerDocked || !command.transforms.has(SIDEBAR_FOOTER_RUNTIME_ROW_KEY)) {
    return command
  }

  const transforms = new Map(command.transforms)
  transforms.delete(SIDEBAR_FOOTER_RUNTIME_ROW_KEY)
  return {
    ...command,
    transforms,
  }
}

function sidebarDragSceneContainsDraggedTabs(
  scene: PreparedSidebarDragScene<TabSlotEntry> | null,
  draggedTabIds: readonly number[],
): boolean {
  if (!scene || draggedTabIds.length === 0) return false
  const draggedTabIdSet = new Set(draggedTabIds)
  return scene.transaction.baseLayout.rows.some((row) =>
    (row.kind === 'group-tab' || row.kind === 'ungrouped-tab') &&
    row.entry.leaves.some((leaf) => draggedTabIdSet.has(leaf.tabId))
  )
}

type PreparedSidebarRenderRows = {
  groupHeaderIndexById: ReadonlyMap<string, number>
  insertionTopByIndex: readonly number[]
  rowsWithoutPhantom: SidebarRenderRows
}

function dragFramePx(value: number): string {
  return `${Math.round(value * 100) / 100}px`
}

function projectPinnedTabGroupsForReorder<T extends { id: string }>(
  groups: readonly T[],
  preview: PinnedGroupReorderPreview | null,
): T[] {
  if (!preview) return [...groups]
  const sourceIndex = groups.findIndex((group) => group.id === preview.groupId)
  if (sourceIndex < 0) return [...groups]
  const next = [...groups]
  const [draggedGroup] = next.splice(sourceIndex, 1)
  if (!draggedGroup) return [...groups]
  const targetIndex = Math.max(0, Math.min(preview.targetGroupIndex, next.length))
  next.splice(targetIndex, 0, draggedGroup)
  return next
}

function pinnedGroupRowBelongsTo(
  row: SidebarRenderRows[number],
  groupIds: ReadonlySet<string>,
): boolean {
  if (row.kind === 'group-spacer') return groupIds.has(row.groupId)
  if (
    row.kind === 'group-header' ||
    row.kind === 'group-empty' ||
    row.kind === 'group-tab'
  ) {
    return groupIds.has(row.group.id)
  }
  return false
}

function separatePinnedGroupLayout(input: {
  layout: { rows: SidebarRenderRows; totalHeight: number }
  ordinaryGroupIds: ReadonlySet<string>
  projectsCollapsed: boolean
  projectsEmpty: boolean
}): {
  layout: { rows: SidebarRenderRows; totalHeight: number }
  ordinaryRows: SidebarRenderRows
  projectRows: SidebarRenderRows
} {
  const firstOrdinaryRowIndex = input.layout.rows.findIndex((row) =>
    pinnedGroupRowBelongsTo(row, input.ordinaryGroupIds)
  )
  if (firstOrdinaryRowIndex < 0) {
    const totalHeight = input.layout.rows.length > 0
      ? input.layout.totalHeight + TABS_SECTION_CHROME_AFTER_PROJECTS_PX
      : input.projectsEmpty && !input.projectsCollapsed
        ? PROJECTS_EMPTY_ROW_HEIGHT_PX +
          PROJECTS_PINNED_GROUP_BOUNDARY_HEIGHT_PX +
          TABS_SECTION_HEADER_HEIGHT_PX +
          SIDEBAR_LAYOUT_METRICS.listGap * 2 +
          PROJECTS_EMPTY_SECTION_BOTTOM_GUTTER_PX
        : PROJECTS_PINNED_GROUP_BOUNDARY_HEIGHT_PX +
          TABS_SECTION_HEADER_HEIGHT_PX +
          SIDEBAR_LAYOUT_METRICS.listGap +
          PROJECTS_EMPTY_SECTION_BOTTOM_GUTTER_PX
    return {
      layout: {
        rows: input.layout.rows,
        totalHeight,
      },
      ordinaryRows: [],
      projectRows: input.layout.rows,
    }
  }

  const projectRows = input.layout.rows.slice(0, firstOrdinaryRowIndex)
  const ordinaryRows = input.layout.rows.slice(firstOrdinaryRowIndex)
  const ordinaryRowOffset = input.projectsEmpty && !input.projectsCollapsed
    ? PROJECTS_EMPTY_ROW_HEIGHT_PX +
      PROJECTS_PINNED_GROUP_BOUNDARY_HEIGHT_PX +
      TABS_SECTION_HEADER_HEIGHT_PX +
      SIDEBAR_LAYOUT_METRICS.listGap * 3
    : TABS_SECTION_CHROME_AFTER_PROJECTS_PX
  const shiftedOrdinaryRows = ordinaryRows.map((row) => ({
    ...row,
    layout: {
      ...row.layout,
      top: row.layout.top + ordinaryRowOffset,
    },
  }))

  return {
    layout: {
      rows: [...projectRows, ...shiftedOrdinaryRows],
      totalHeight: input.layout.totalHeight + ordinaryRowOffset,
    },
    ordinaryRows: shiftedOrdinaryRows,
    projectRows,
  }
}

function sidebarLayoutRowsBottom(rows: SidebarRenderRows): number {
  return rows.reduce(
    (bottom, row) => Math.max(bottom, row.layout.top + row.layout.height),
    0,
  )
}

function resolvePinnedGroupEntryOrder(
  entry: TabSlotEntry,
  tabOrderById: ReadonlyMap<number, number>,
): number {
  const orders = [
    tabOrderById.get(entry.tab.tabId),
    ...entry.leaves.map((leaf) => tabOrderById.get(leaf.tabId)),
  ].filter((order): order is number => order !== undefined)
  return Math.min(...orders, Number.MAX_SAFE_INTEGER)
}

function sidebarDebugRect(element: Element | null | undefined) {
  if (!element) return null
  const rect = element.getBoundingClientRect()
  return {
    bottom: Math.round(rect.bottom * 100) / 100,
    height: Math.round(rect.height * 100) / 100,
    left: Math.round(rect.left * 100) / 100,
    right: Math.round(rect.right * 100) / 100,
    top: Math.round(rect.top * 100) / 100,
    width: Math.round(rect.width * 100) / 100,
  }
}

function sidebarDebugElementSnapshot(element: HTMLElement | null | undefined) {
  if (!element) return null
  const style = window.getComputedStyle(element)
  return {
    className: element.className,
    dataset: {
      boundaryId: element.dataset.boundaryId ?? null,
      dragState: element.dataset.dragState ?? null,
      dragging: element.dataset.dragging ?? null,
      fromSection: element.dataset.fromSection ?? null,
      groupPinPreview: element.dataset.groupPinPreview ?? null,
      groupUnpinPreview: element.dataset.groupUnpinPreview ?? null,
      groupId: element.dataset.groupId ?? null,
      normalGroupPreview: element.dataset.normalGroupPreview ?? null,
      state: element.dataset.state ?? null,
      toSection: element.dataset.toSection ?? null,
      visible: element.dataset.visible ?? null,
      rowKind: element.dataset.rowKind ?? null,
    },
    overflow: {
      x: style.overflowX,
      y: style.overflowY,
    },
    position: style.position,
    rect: sidebarDebugRect(element),
    transform: style.transform === 'none' ? null : style.transform,
    zIndex: style.zIndex,
  }
}

function sidebarDebugComputedStyleSnapshot(
  element: HTMLElement | null | undefined,
  pseudoElement?: string,
) {
  if (!element) return null
  const style = window.getComputedStyle(element, pseudoElement)
  return {
    bottom: style.bottom,
    display: style.display,
    height: style.height,
    left: style.left,
    marginBottom: style.marginBottom,
    marginTop: style.marginTop,
    opacity: style.opacity,
    overflow: {
      x: style.overflowX,
      y: style.overflowY,
    },
    paddingBottom: style.paddingBottom,
    paddingTop: style.paddingTop,
    position: style.position,
    right: style.right,
    transform: style.transform === 'none' ? null : style.transform,
    transitionDelay: style.transitionDelay,
    transitionDuration: style.transitionDuration,
    transitionProperty: style.transitionProperty,
    transitionTimingFunction: style.transitionTimingFunction,
    zIndex: style.zIndex,
  }
}

function sidebarDebugAnimationSnapshot(element: HTMLElement | null | undefined) {
  if (!element) return []
  return element.getAnimations({ subtree: false }).slice(0, 8).map((animation) => {
    const timing = animation.effect?.getTiming()
    return {
      currentTime: typeof animation.currentTime === 'number'
        ? Math.round(animation.currentTime * 100) / 100
        : animation.currentTime,
      delay: timing?.delay ?? null,
      duration: timing?.duration ?? null,
      fill: timing?.fill ?? null,
      id: animation.id || null,
      playState: animation.playState,
      playbackRate: animation.playbackRate,
    }
  })
}

function sidebarDebugRowDomSnapshot(element: HTMLElement) {
  const style = window.getComputedStyle(element)
  return {
    animations: sidebarDebugAnimationSnapshot(element),
    className: element.className,
    dataset: {
      dragOverlay: element.dataset.dragOverlay ?? null,
      dragOverlaySource: element.dataset.dragOverlaySource ?? null,
      dragState: element.dataset.dragState ?? null,
      groupId: element.dataset.groupId ?? null,
      normalGroupPreview: element.dataset.normalGroupPreview ?? null,
      pendingDrop: element.dataset.pendingDrop ?? null,
      rowKind: element.dataset.rowKind ?? null,
      tornOut: element.dataset.tornOut ?? null,
    },
    inlineStyle: {
      opacity: element.style.opacity || null,
      transform: element.style.transform || null,
      willChange: element.style.willChange || null,
    },
    opacity: style.opacity,
    rect: sidebarDebugRect(element),
    transform: style.transform === 'none' ? null : style.transform,
    transitionDelay: style.transitionDelay,
    transitionDuration: style.transitionDuration,
    transitionProperty: style.transitionProperty,
    visibility: style.visibility,
    zIndex: style.zIndex,
  }
}

let lastSidebarGhostLayoutDebugSignature = ''

function sidebarDebugLayoutBox(element: HTMLElement | null | undefined) {
  if (!element) return null
  const style = window.getComputedStyle(element)
  return {
    border: {
      left: style.borderLeftWidth,
      right: style.borderRightWidth,
    },
    boxSizing: style.boxSizing,
    contain: style.contain,
    inline: {
      height: element.style.height || null,
      transform: element.style.transform || null,
      width: element.style.width || null,
    },
    padding: {
      left: style.paddingLeft,
      right: style.paddingRight,
    },
    rect: sidebarDebugRect(element),
    width: style.width,
  }
}

function logSidebarGhostLayoutContributors(
  ghostElement: HTMLDivElement | null,
  ghost: SidebarRendererDragGhost,
) {
  if (!ghostElement || !isSidebarDragDebugAlwaysEnabled()) return
  const sidebar = ghostElement.closest<HTMLElement>('.tabs-sidebar')
  const sourceTab = sidebar
    ? [...sidebar.querySelectorAll<HTMLElement>(`.tabs-sidebar__tab[data-tab-id="${ghost.tabId}"]`)]
        .find((element) => !element.closest('.tabs-sidebar__drag-ghost')) ?? null
    : null
  const list = sidebar?.querySelector<HTMLElement>('.tabs-sidebar__list') ?? null
  const ghostTab = ghostElement.querySelector<HTMLElement>(':scope > .tabs-sidebar__tab')
  const snapshot = {
    clusters: {
      favicon: sidebarDebugLayoutBox(ghostTab?.querySelector<HTMLElement>('.tabs-sidebar__favicon-cluster')),
      title: sidebarDebugLayoutBox(ghostTab?.querySelector<HTMLElement>('.tabs-sidebar__title-cluster')),
      trailing: sidebarDebugLayoutBox(ghostTab?.querySelector<HTMLElement>('.tabs-sidebar__trailing-status')),
    },
    ghost: sidebarDebugLayoutBox(ghostElement),
    ghostModel: {
      height: ghost.height,
      left: ghost.left,
      shape: ghost.shape,
      top: ghost.top,
      width: ghost.width,
    },
    ghostTab: sidebarDebugLayoutBox(ghostTab),
    insets: {
      grouped: {
        left: SIDEBAR_TAB_GEOMETRY.groupedLeftInset,
        right: SIDEBAR_TAB_GEOMETRY.groupedRightInset,
      },
      normal: {
        left: SIDEBAR_TAB_GEOMETRY.normalLeftInset,
        right: SIDEBAR_TAB_GEOMETRY.normalRightInset,
      },
    },
    list: sidebarDebugLayoutBox(list),
    sidebar: sidebarDebugLayoutBox(sidebar),
    sourceTab: sidebarDebugLayoutBox(sourceTab),
  }
  const signature = JSON.stringify(snapshot)
  if (signature === lastSidebarGhostLayoutDebugSignature) return
  lastSidebarGhostLayoutDebugSignature = signature
  logSidebarDragDebugAlways('sidebar-drag:layout-contributors', snapshot)
}

function dragGhostNeedsReactCommit(
  previous: SidebarRendererDragGhost | null,
  next: SidebarRendererDragGhost,
): boolean {
  return (
    previous === null ||
    previous.entry !== next.entry ||
    previous.shape !== next.shape ||
    previous.tabId !== next.tabId
  )
}

function applyRendererDragGhostFrame(
  element: HTMLDivElement | null,
  ghost: SidebarRendererDragGhost,
  previous: SidebarRendererDragGhost | null,
) {
  if (!element) return
  element.style.transform = `translate3d(${dragFramePx(ghost.left)}, ${dragFramePx(ghost.top)}, 0)`
  if (previous?.width !== ghost.width) {
    element.style.width = dragFramePx(ghost.width)
  }
  if (previous?.height !== ghost.height) {
    element.style.height = dragFramePx(ghost.height)
  }
  logSidebarGhostLayoutContributors(element, ghost)
}

function cancelSidebarRowElementAnimations(rowElements: ReadonlyMap<string, HTMLElement>) {
  for (const element of rowElements.values()) {
    for (const animation of element.getAnimations?.() ?? []) {
      animation.cancel()
    }
  }
}

type DraggingGroupOverlayRow = {
  baseRect: {
    height: number
    left: number
    top: number
    width: number
  }
  clone: HTMLElement
}

type DraggingGroupOverlay = {
  container: HTMLDivElement
  groupId: string
  hiddenSources: Set<HTMLElement>
  rows: DraggingGroupOverlayRow[]
}

let activeDraggingGroupOverlay: DraggingGroupOverlay | null = null

function sortedDraggingGroupRows(rowElements: ReadonlySet<HTMLElement>): HTMLElement[] {
  return [...rowElements].sort((a, b) => {
    const aRect = a.getBoundingClientRect()
    const bRect = b.getBoundingClientRect()
    if (aRect.top !== bRect.top) return aRect.top - bRect.top
    return aRect.left - bRect.left
  })
}

// The dragged group's row order is stable for the whole gesture except when a
// pin/unpin preview remounts the rows into the other section. Sorting with
// getBoundingClientRect inside the comparator forces a reflow on every
// pointermove frame, so cache the sorted order per gesture and only re-sort
// when the row-element membership structurally changes (remount swaps the
// elements inside the shared per-group Set).
type DraggingGroupRowOrderCache = {
  groupId: string
  rowElements: ReadonlySet<HTMLElement>
  rows: HTMLElement[]
}

let draggingGroupRowOrderCache: DraggingGroupRowOrderCache | null = null

function invalidateDraggingGroupRowOrderCache() {
  draggingGroupRowOrderCache = null
}

function isDraggingGroupRowOrderCacheValid(
  cache: DraggingGroupRowOrderCache | null,
  groupId: string,
  rowElements: ReadonlySet<HTMLElement>,
): cache is DraggingGroupRowOrderCache {
  if (!cache || cache.groupId !== groupId || cache.rowElements !== rowElements) return false
  if (cache.rows.length !== rowElements.size) return false
  return cache.rows.every((row) => rowElements.has(row))
}

function cachedSortedDraggingGroupRows(
  groupId: string,
  rowElements: ReadonlySet<HTMLElement>,
): HTMLElement[] {
  if (isDraggingGroupRowOrderCacheValid(draggingGroupRowOrderCache, groupId, rowElements)) {
    return draggingGroupRowOrderCache.rows
  }
  const rows = sortedDraggingGroupRows(rowElements)
  draggingGroupRowOrderCache = { groupId, rowElements, rows }
  return rows
}

function clearDraggingGroupOverlay() {
  const overlay = activeDraggingGroupOverlay
  if (!overlay) return
  for (const source of overlay.hiddenSources) {
    delete source.dataset.dragOverlaySource
    source.style.removeProperty('opacity')
    source.style.removeProperty('pointer-events')
    source.style.removeProperty('transition')
  }
  overlay.container.remove()
  activeDraggingGroupOverlay = null
}

function cloneDraggingGroupRow(source: HTMLElement): HTMLElement {
  const clone = source.cloneNode(true) as HTMLElement
  clone.removeAttribute('id')
  clone.setAttribute('aria-hidden', 'true')
  clone.dataset.dragOverlay = 'true'
  delete clone.dataset.dragOverlaySource
  clone.querySelectorAll<HTMLElement>('[id]').forEach((element) => element.removeAttribute('id'))
  clone.querySelectorAll<HTMLElement>('button, input, [tabindex]').forEach((element) => {
    element.tabIndex = -1
  })
  clone.style.position = 'fixed'
  clone.style.margin = '0'
  clone.style.pointerEvents = 'none'
  clone.style.transform = 'none'
  clone.style.zIndex = '2147483647'
  return clone
}

function readDraggingGroupOverlayBaseRect(source: HTMLElement) {
  const measuredRect = source.getBoundingClientRect()
  const layoutRect = readSidebarRowLayoutRect(source)
  const width = source.offsetWidth || measuredRect.width
  const height = source.offsetHeight || measuredRect.height
  return {
    height,
    left: layoutRect.left,
    top: layoutRect.top,
    width,
  }
}

function ensureDraggingGroupOverlay(
  groupId: string,
  rowElements: readonly HTMLElement[],
): DraggingGroupOverlay {
  const current = activeDraggingGroupOverlay
  if (current?.groupId === groupId) return current

  clearDraggingGroupOverlay()
  const container = document.createElement('div')
  container.className = 'tabs-sidebar__group-drag-overlay'
  container.setAttribute('aria-hidden', 'true')
  const rows = rowElements.map((source) => {
    const clone = cloneDraggingGroupRow(source)
    container.append(clone)
    return {
      baseRect: readDraggingGroupOverlayBaseRect(source),
      clone,
    }
  })
  document.body.append(container)
  activeDraggingGroupOverlay = { container, groupId, hiddenSources: new Set(), rows }
  return activeDraggingGroupOverlay
}

function applyDraggingGroupVisualFrame(
  groupRowElements: ReadonlyMap<string, ReadonlySet<HTMLElement>>,
  visual: DraggingGroupVisual,
) {
  const rowElements = groupRowElements.get(visual.groupId)
  const sortedRows = rowElements ? cachedSortedDraggingGroupRows(visual.groupId, rowElements) : []
  if (sortedRows.length === 0 && activeDraggingGroupOverlay?.groupId !== visual.groupId) return
  for (const element of sortedRows) {
    element.style.setProperty('--tabs-sidebar-group-drag-y', dragFramePx(visual.offsetY))
  }
  const overlay = ensureDraggingGroupOverlay(visual.groupId, sortedRows)
  for (const source of sortedRows) {
    source.dataset.dragOverlaySource = 'true'
    source.style.setProperty('transition', 'none', 'important')
    source.style.setProperty('opacity', '0', 'important')
    source.style.setProperty('pointer-events', 'none')
    overlay.hiddenSources.add(source)
  }
  for (const { baseRect, clone } of overlay.rows) {
    Object.assign(clone.style, {
      height: dragFramePx(baseRect.height),
      left: dragFramePx(baseRect.left),
      top: dragFramePx(baseRect.top + visual.offsetY),
      width: dragFramePx(baseRect.width),
    })
  }
}

function clearDraggingGroupVisualFrame(
  groupRowElements: ReadonlyMap<string, ReadonlySet<HTMLElement>>,
  groupId: string,
) {
  invalidateDraggingGroupRowOrderCache()
  clearDraggingGroupOverlay()
  const rowElements = groupRowElements.get(groupId)
  if (!rowElements) return
  for (const element of rowElements) {
    element.style.removeProperty('--tabs-sidebar-group-drag-y')
  }
}

function setRuntimePreviewGroupBackground(
  rowElements: ReadonlyMap<string, HTMLElement>,
  previousGroupId: string | null,
  nextGroupId: string | null,
  previousSuppressedGroupId: string | null,
  nextSuppressedGroupId: string | null,
  previousHeightGroupIds: ReadonlySet<string>,
  nextGroupBackgroundHeights: ReadonlyMap<string, string>,
): { groupId: string | null; heightGroupIds: Set<string>; suppressedGroupId: string | null } {
  if (import.meta.env?.DEV) {
    assertSidebarRuntimeGroupBackgroundInvariant({
      backgroundGroupId: nextGroupId,
      groupBackgroundHeights: nextGroupBackgroundHeights,
    })
  }

  if (previousGroupId && previousGroupId !== nextGroupId) {
    const previousHeader = rowElements.get(`group-header:${previousGroupId}`)
    if (previousHeader) {
      delete previousHeader.dataset.runtimePendingDrop
    }
  }
  if (previousSuppressedGroupId && previousSuppressedGroupId !== nextSuppressedGroupId) {
    const previousSuppressedHeader = rowElements.get(`group-header:${previousSuppressedGroupId}`)
    if (previousSuppressedHeader) {
      delete previousSuppressedHeader.dataset.runtimeSuppressBackground
    }
  }
  for (const groupId of previousHeightGroupIds) {
    if (nextGroupBackgroundHeights.has(groupId)) continue
    rowElements
      .get(`group-header:${groupId}`)
      ?.style.removeProperty('--tabs-sidebar-runtime-group-background-height')
  }
  const nextHeightGroupIds = new Set<string>()
  for (const [groupId, height] of nextGroupBackgroundHeights) {
    nextHeightGroupIds.add(groupId)
    rowElements
      .get(`group-header:${groupId}`)
      ?.style.setProperty('--tabs-sidebar-runtime-group-background-height', height)
  }
  if (nextGroupId) {
    const nextHeader = rowElements.get(`group-header:${nextGroupId}`)
    if (nextHeader) {
      nextHeader.dataset.runtimePendingDrop = 'true'
    }
  }
  if (nextSuppressedGroupId) {
    const nextSuppressedHeader = rowElements.get(`group-header:${nextSuppressedGroupId}`)
    if (nextSuppressedHeader) {
      nextSuppressedHeader.dataset.runtimeSuppressBackground = 'true'
    }
  }
  return {
    groupId: nextGroupId,
    heightGroupIds: nextHeightGroupIds,
    suppressedGroupId: nextSuppressedGroupId,
  }
}

function prepareSidebarRenderRows(
  rows: SidebarRenderRows,
  listPaddingTopPx: number,
): PreparedSidebarRenderRows {
  const rowsWithoutPhantom = rows.filter((row) => row.kind !== 'phantom')
  const groupHeaderIndexById = new Map<string, number>()
  const insertionTopByIndex: number[] = [listPaddingTopPx]
  let localTop = listPaddingTopPx

  for (let index = 0; index < rowsWithoutPhantom.length; index += 1) {
    const row = rowsWithoutPhantom[index]
    if (row.kind === 'group-header') {
      groupHeaderIndexById.set(row.group.id, index)
    }
    localTop += row.layout.height + SIDEBAR_TAB_GEOMETRY.listGap
    insertionTopByIndex.push(localTop)
  }

  return {
    groupHeaderIndexById,
    insertionTopByIndex,
    rowsWithoutPhantom,
  }
}

function summarizeSidebarDebugRows(rows: SidebarRenderRows) {
  return rows.map((row, index) => ({
    groupId: row.kind === 'group-header' || row.kind === 'group-tab' || row.kind === 'group-empty'
      ? row.group.id
      : row.kind === 'group-spacer'
        ? row.groupId
        : null,
    height: row.layout.height,
    index,
    kind: row.kind,
    motionKey: row.motionKey,
    pendingDrop: row.kind === 'group-tab' ? row.isPendingDrop : false,
    renderKey: row.renderKey,
    sectionId: row.kind === 'section-header' ? row.section.id : null,
    sectionTitle: row.kind === 'section-header' ? row.section.title : null,
    tabId: row.kind === 'group-tab' || row.kind === 'ungrouped-tab'
      ? row.tabId
      : null,
    top: row.layout.top,
  }))
}

function summarizeSidebarDebugGroups(groups: readonly { id: string; pinned?: boolean; tabIds: readonly number[] }[]) {
  return groups.map((group, index) => ({
    id: group.id,
    index,
    pinned: group.pinned ?? false,
    tabIds: group.tabIds,
  }))
}

/**
 * Vertical-tabs sidebar layout. Activated by Settings → Tabs → Sidebar.
 *
 * Composition (top → bottom) — mirrors the user-facing screenshot:
 *   1. Header row sitting just to the right of the macOS traffic lights:
 *      profile-switcher button on the left, tab-search chevron pinned to
 *      the right edge.
 *   2. Scrollable list of vertical tab rows (favicon + title + close).
 *   3. "+ New Tab" affordance in the footer below the tab list.
 *   4. Vertical drag handle pinned to the right edge — pointer-resizes
 *      the sidebar between its platform-adjusted minimum width and
 *      `MAX_SIDEBAR_WIDTH_PX`. Width persists across sessions via
 *      localStorage so the user's preferred size sticks.
 *
 * Drag / tear-out / reorder behavior mirrors `tabs-bar.tsx` with axes
 * swapped. The state machine is identical (`pressed` → `reordering` /
 * `lifting`); the only difference is which axis triggers each
 * transition: vertical motion drives in-strip reorder, horizontal
 * motion outside the sidebar's X band escalates to a full tear-out
 * lift. Cross-window hover IPC + same-profile hit-test in main are
 * shared with the horizontal layout — the orientation flag in the
 * shared contracts tells main and the receiving renderer which axis
 * to use.
 */
interface TabsSidebarProps {
  sidebarOnRight?: boolean
  collapsed?: boolean
  onEnterFocusMode?: () => void
}

function TabsSidebarComponent({ onEnterFocusMode, sidebarOnRight }: Omit<TabsSidebarProps, 'collapsed'> = {}) {
  const {
    tabs,
    tabGroupSections,
    projectsById,
    editingTabGroupId,
    tabSlots,
    activeTabId,
    activeCellId,
    addTab,
    addTabToGroup,
    addTabToRight,
    addTabToGroupRight,
    attachProjectToBrowserTabAndGroup,
    beginTabGroupTearOutPreview,
    beginTabTearOutLift,
    beginTabTearOutPreview,
    cancelTabTearOutPreview,
    commitTabTearOut,
    reorderTabBlock,
    reorderTabGroup,
    returnTabTearOutToDockedReplica,
    setActiveTab,
    splitTabWithTab,
    splitTabWithNewTab,
    moveSplitTab,
    separateTabFromSplit,
    removeTab,
    commitTabGroupTearOut,
    closeOtherTabs,
    closeTabsOutsideGroup,
    closeTabsToRight,
    closeTabsToRightOfGroup,
    createGroupWithTab,
    createWorktreeFromProjectGroup,
    createWorktreeFromProjectSection,
    deleteWorktreeFromProjectGroup,
    duplicateTab,
    getWebContentsById,
    moveTabToSidebarSlot,
    setTabTitleOverride,
    renameTabGroup,
    reload,
    restoreRecentlyClosedEntry,
    restoreLastRecentlyClosedEntry,
    hasRecentlyClosedEntry,
    toggleTabGroupCollapsed,
    setTabGroupPinned,
    setTabMuted,
    ungroupTab,
    ungroupTabGroup,
    setTabPinned,
    stopTabMediaCapture,
    deleteTabGroup,
    setEditingTabGroupId,
    updateTabTearOutPreview,
    popoverPreviewTabId,
    setPopoverPreviewTabId,
    tabSwitcherHighlightedTabId,
  } = useTabsBar()
  const tabHoverCard = useTabHoverCard()
  // Project groups can be created pinned by explicit project attach actions
  // and render through the same pinned-groups section as user-pinned groups.
  // Managed group affordances are still gated on `group.managed` at action
  // sites (see `useSidebarRowActions`, `pinnedGroupRowDragHandlers`).
  const sidebarTabGroups = tabGroupSections
  const sidebarCaptureElementRef = useRef<HTMLElement | null>(null)
  const sidebarCaptureGeometryRevisionRef = useRef(0)
  const footerRef = useRef<HTMLDivElement | null>(null)
  const footerMeasuredMotionSuppressedRef = useRef(false)
  const footerMeasuredMotionResumeFramesRef = useRef<number[]>([])
  const clearFooterMeasuredMotionResume = useCallback(() => {
    for (const frameId of footerMeasuredMotionResumeFramesRef.current) {
      window.cancelAnimationFrame(frameId)
    }
    footerMeasuredMotionResumeFramesRef.current = []
  }, [])
  const setFooterMeasuredMotionSuppressed = useCallback((suppressed: boolean) => {
    footerMeasuredMotionSuppressedRef.current = suppressed
    const footer = footerRef.current
    if (!footer) return
    if (suppressed) {
      footer.dataset.sidebarMeasuredMotionSuppressed = 'true'
    } else {
      delete footer.dataset.sidebarMeasuredMotionSuppressed
    }
  }, [])
  const scheduleFooterMeasuredMotionResume = useCallback(() => {
    clearFooterMeasuredMotionResume()
    const firstFrame = window.requestAnimationFrame(() => {
      const secondFrame = window.requestAnimationFrame(() => {
        footerMeasuredMotionResumeFramesRef.current = []
        setFooterMeasuredMotionSuppressed(false)
      })
      footerMeasuredMotionResumeFramesRef.current = [secondFrame]
    })
    footerMeasuredMotionResumeFramesRef.current = [firstFrame]
  }, [clearFooterMeasuredMotionResume, setFooterMeasuredMotionSuppressed])
  const addTabToGroupRightForSidebar = useCallback(async (groupId: string, url?: string) => {
    const group = sidebarTabGroups.find((candidate) => candidate.id === groupId)
    const shouldSuppressFooterMotion =
      group?.tabIds.length === 0 &&
      isProjectFolderTabGroup(group)
    if (shouldSuppressFooterMotion) {
      clearFooterMeasuredMotionResume()
      setFooterMeasuredMotionSuppressed(true)
    }
    try {
      return await addTabToGroupRight(groupId, url)
    } finally {
      if (shouldSuppressFooterMotion) {
        scheduleFooterMeasuredMotionResume()
      }
    }
  }, [
    addTabToGroupRight,
    clearFooterMeasuredMotionResume,
    scheduleFooterMeasuredMotionResume,
    setFooterMeasuredMotionSuppressed,
    sidebarTabGroups,
  ])
  useEffect(() => {
    return () => {
      clearFooterMeasuredMotionResume()
      setFooterMeasuredMotionSuppressed(false)
    }
  }, [clearFooterMeasuredMotionResume, setFooterMeasuredMotionSuppressed])

  // ---------- Resizable sidebar width ----------
  const {
    handleResizePointerDown,
    isResizingSidebar,
    setSidebarWidth,
    sidebarMinimumWidth,
    sidebarWidth,
  } = useSidebarWidth(sidebarOnRight)

  useLayoutEffect(() => {
    if (!isSidebarDragDebugAlwaysEnabled()) return
    const element = sidebarCaptureElementRef.current
    if (!element) return
    let lastSignature = ''
    let animationFrame: number | null = null
    const publishGeometry = (reason: string) => {
      animationFrame = null
      const rect = element.getBoundingClientRect()
      const geometry = {
        devicePixelRatio: window.devicePixelRatio,
        innerHeight: window.innerHeight,
        innerWidth: window.innerWidth,
        outerHeight: window.outerHeight,
        outerWidth: window.outerWidth,
        reason,
        rect: {
          height: rect.height,
          width: rect.width,
          x: rect.x,
          y: rect.y,
        },
        screenX: window.screenX,
        screenY: window.screenY,
      }
      const signature = JSON.stringify(geometry)
      if (signature === lastSignature) return
      lastSignature = signature
      sidebarCaptureGeometryRevisionRef.current += 1
      logSidebarDragDebugAlways('sidebar:capture-geometry', {
        ...geometry,
        rendererGeometryRevision: sidebarCaptureGeometryRevisionRef.current,
      })
    }
    const scheduleGeometry = (reason: string) => {
      if (animationFrame !== null) window.cancelAnimationFrame(animationFrame)
      animationFrame = window.requestAnimationFrame(() => publishGeometry(reason))
    }
    const resizeObserver = new ResizeObserver(() => scheduleGeometry('resize-observer'))
    resizeObserver.observe(element)
    const handleWindowResize = () => scheduleGeometry('window-resize')
    window.addEventListener('resize', handleWindowResize)
    publishGeometry('mount')
    return () => {
      if (animationFrame !== null) window.cancelAnimationFrame(animationFrame)
      resizeObserver.disconnect()
      window.removeEventListener('resize', handleWindowResize)
    }
  }, [])

  // ---------- rAF-coalesced preview update ----------
  const scheduleUpdatePreview = useRafCoalescedPreviewUpdate(updateTabTearOutPreview)

  // ---------- Hover / drag state ----------
  const [hoveredGroupId, setHoveredGroupId] = useState<string | null>(null)
  const [draggingTabId, setDraggingTabId] = useState<number | null>(null)
  const [draggingGroupVisual, setDraggingGroupVisual] = useState<DraggingGroupVisual | null>(null)
  const [normalGroupDragPreviewGroupId, setNormalGroupDragPreviewGroupId] = useState<string | null>(null)
  const [pinnedGroupReorderPreview, setPinnedGroupReorderPreview] = useState<PinnedGroupReorderPreview | null>(null)
  const [tornOutGroupId, setTornOutGroupId] = useState<string | null>(null)
  const [pinnedGroupDragPreviewGroupId, setPinnedGroupDragPreviewGroupId] = useState<string | null>(null)
  const [tornOutTabId, setTornOutTabId] = useState<number | null>(null)
  const [reorderingTabId, setReorderingTabId] = useState<number | null>(null)
  const [pinnedDropTargetActive, setPinnedDropTargetActive] = useState(false)
  const [pinnedDropPreviewIndex, setPinnedDropPreviewIndex] = useState<number | null>(null)
  const [rendererDragGhost, setRendererDragGhost] = useState<SidebarRendererDragGhost | null>(null)
  const [sidebarDragGhostLandingActive, setSidebarDragGhostLandingActive] = useState(false)
  const [dragSourceGroupPlaceholder, setDragSourceGroupPlaceholder] = useState<SidebarSourceGroupPlaceholder | null>(null)
  const [sidebarBlockReorderPreviewState, setSidebarBlockReorderPreviewState] =
    useState<SidebarBlockReorderPreviewState | null>(null)
  const [holdNormalRowsForPinnedTabHandoff, setHoldNormalRowsForPinnedTabHandoff] = useState(false)
  const [normalTabsScrolledUnderPinned, setNormalTabsScrolledUnderPinned] = useState(false)
  const [normalTabsScrolledUnderFooter, setNormalTabsScrolledUnderFooter] = useState(false)
  const [editingTabTitle, setEditingTabTitle] = useState<TabsSidebarEditingTabTitle | null>(null)
  const [addingProject, setAddingProject] = useState(false)
  const [clearingTabs, setClearingTabs] = useState(false)
  useLayoutEffect(() => {
    markSidebarDragFrameBenchmarkReactCommit(pinnedDropPreviewIndex)
  }, [pinnedDropPreviewIndex])
  const draggingGroupVisualRef = useRef<DraggingGroupVisual | null>(null)
  const rendererDragGhostRef = useRef<SidebarRendererDragGhost | null>(null)
  const rendererDragGhostElementRef = useRef<HTMLDivElement | null>(null)
  const rendererDragGhostLandingAnimationRef = useRef<Animation | null>(null)
  const suppressedGroupHeaderClickRef = useRef<Set<string>>(new Set())
  const pinnedSectionElementRef = useRef<HTMLDivElement | null>(null)
  const pinnedGroupsSectionRef = useRef<HTMLUListElement | null>(null)
  const pinnedGroupsBoundaryRef = useRef<HTMLDivElement | null>(null)
  const pinnedGroupsRuntimeHeightRef = useRef<number | null>(null)
  const pinnedGroupsModelGeometryRef = useRef<SidebarPinnedGroupModelGeometry>({
    heightPx: 0,
    rowsLength: 0,
  })
  const pinnedGroupSectionBoundaryModelStateRef = useRef({
    baseBoundaryTop: 0,
    currentBoundaryTop: 0,
  })
  const scrollAreaElementRef = useRef<HTMLDivElement | null>(null)
  const scrollDividerRafRef = useRef<number | null>(null)
  const scrollDividerTimeoutRef = useRef<number | null>(null)
  const scrollAreaResizeObserverRef = useRef<ResizeObserver | null>(null)
  const [normalRowsVirtualWindow, setNormalRowsVirtualWindow] = useState<{
    bottom: number
    top: number
  }>({ top: 0, bottom: Number.POSITIVE_INFINITY })
  const sidebarRuntimeTransformFrameRef = useRef(new Map<string, string>())
  const sidebarPinnedRuntimeTransformFrameRef = useRef(new Map<string, string>())
  const runtimePreviewGroupIdRef = useRef<string | null>(null)
  const runtimePreviewGroupBackgroundIdsRef = useRef<Set<string>>(new Set())
  const runtimeSuppressedGroupIdRef = useRef<string | null>(null)
  const sidebarDragSceneRef = useRef<PreparedSidebarDragScene<TabSlotEntry> | null>(null)
  const sidebarPinnedGroupDragSceneRef = useRef<PreparedSidebarDragScene<TabSlotEntry> | null>(null)
  const sidebarRuntimeProjectionSurfaceRef = useRef<'normal' | 'pinned-group' | null>(null)
  const sidebarRuntimeProjectionSettleRafRef = useRef<{ first: number | null; second: number | null }>({
    first: null,
    second: null,
  })
  useLayoutEffect(() => {
    if (!rendererDragGhost) return
    logSidebarGhostLayoutContributors(rendererDragGhostElementRef.current, rendererDragGhost)
  }, [rendererDragGhost])
  const sidebarLayoutDebugFrameBudgetRef = useRef(0)
  const sidebarLayoutDebugSignatureRef = useRef<string | null>(null)
  const [collapsedSectionIds, setCollapsedSectionIds] = useState<ReadonlySet<SidebarSectionId>>(
    () => readCollapsedSidebarSectionIds(),
  )
  useEffect(() => {
    writeCollapsedSidebarSectionIds(collapsedSectionIds)
  }, [collapsedSectionIds])
  const toggleSidebarSectionCollapsed = useCallback((sectionId: SidebarSectionId) => {
    setCollapsedSectionIds((previous) => {
      const next = new Set(previous)
      if (next.has(sectionId)) {
        next.delete(sectionId)
      } else {
        next.add(sectionId)
      }
      return next
    })
  }, [])
  const projectsSectionCollapsed = collapsedSectionIds.has('pinned-tab-groups')
  const toggleProjectsSectionCollapsed = useCallback(() => {
    toggleSidebarSectionCollapsed('pinned-tab-groups')
  }, [toggleSidebarSectionCollapsed])
  const closeProjectSection = useCallback((section: SidebarGroupSectionModel) => {
    void (async () => {
      if (section.groupIds.length > 0) {
        await Promise.all(section.groupIds.map((groupId) => Promise.resolve(deleteTabGroup(groupId))))
        return
      }
      await Promise.all(section.tabIds.map((tabId) => Promise.resolve(removeTab(tabId))))
    })()
  }, [deleteTabGroup, removeTab])
  const openProjectSettings = useCallback((section: SidebarGroupSectionModel) => {
    void (async () => {
      const normalizedRootPath = normalizeProjectRootPath(section.rootPath)
      const existingTab = tabs.find((tab) => {
        const payload = parseProjectSettingsPageUrl(tab.url)
        return payload && normalizeProjectRootPath(payload.projectPath) === normalizedRootPath
      })
      if (section.collapsed) toggleSidebarSectionCollapsed(section.id)
      if (existingTab) {
        await setActiveTab(existingTab.tabId)
        return
      }

      const rootProjectGroupId = section.groupIds.find((groupId) => {
        const group = sidebarTabGroups.find((candidate) => candidate.id === groupId)
        const project = group?.projectId ? projectsById[group.projectId] : null
        return project?.kind !== 'worktree' &&
          normalizeProjectRootPath(project?.rootPath ?? '') === normalizedRootPath
      })
      const targetGroupId = rootProjectGroupId ?? section.groupIds[0]
      if (!targetGroupId) return
      await addTabToGroupRightForSidebar(targetGroupId, buildRadiusCoreProjectSettingsPageUrl({
        projectPath: section.rootPath,
        projectLabel: section.title,
      }))
    })()
  }, [
    addTabToGroupRightForSidebar,
    projectsById,
    setActiveTab,
    sidebarTabGroups,
    tabs,
    toggleSidebarSectionCollapsed,
  ])
  const showProjectSectionMenu = useCallback(async (
    event: ReactMouseEvent<HTMLElement>,
    section: SidebarGroupSectionModel,
  ) => {
    event.preventDefault()
    event.stopPropagation()
    const point = getScreenPointFromMouse(event)
    const result = await window.browserShell.showTabContextMenu({
      sectionId: section.id,
      sectionTitle: section.title,
      sectionCollapsed: section.collapsed,
      canCreateWorktree: true,
      canCloseProjectSection: section.groupIds.length > 0 || section.tabIds.length > 0,
      screenX: point.x,
      screenY: point.y,
    })
    if (result.action === 'create-worktree') {
      createWorktreeFromProjectSection(section)
    } else if (result.action === 'open-project-settings') {
      openProjectSettings(section)
    } else if (result.action === 'toggle-section-collapsed') {
      toggleSidebarSectionCollapsed(section.id)
    } else if (result.action === 'close-project-section') {
      closeProjectSection(section)
    }
  }, [
    closeProjectSection,
    createWorktreeFromProjectSection,
    openProjectSettings,
    toggleSidebarSectionCollapsed,
  ])
  const normalSidebarTabGroupsForSections = useMemo(
    () => {
      const groups: typeof sidebarTabGroups[number][] = []
      for (const group of sidebarTabGroups) {
        if (
          (group.pinned && group.id !== normalGroupDragPreviewGroupId) ||
          group.id === pinnedGroupDragPreviewGroupId
        ) {
          continue
        }
        groups.push(
          group.id === normalGroupDragPreviewGroupId
            ? { ...group, pinned: false }
            : group,
        )
      }
      return groups
    },
    [normalGroupDragPreviewGroupId, pinnedGroupDragPreviewGroupId, sidebarTabGroups],
  )
  const clearableTabsSectionTabIds = useMemo(() => {
    const excludedTabIds = new Set<number>()
    for (const tab of tabs) {
      if (tab.pinned) excludedTabIds.add(tab.tabId)
    }
    for (const group of sidebarTabGroups) {
      if (!group.pinned) continue
      for (const tabId of group.tabIds) excludedTabIds.add(tabId)
    }
    const tabIds: number[] = []
    for (const tab of tabs) {
      if (!excludedTabIds.has(tab.tabId)) tabIds.push(tab.tabId)
    }
    return tabIds
  }, [sidebarTabGroups, tabs])
  const handleClearTabs = useCallback(() => {
    if (clearingTabs || clearableTabsSectionTabIds.length === 0) return
    const tabIds = [...clearableTabsSectionTabIds]
    setClearingTabs(true)
    void (async () => {
      for (const tabId of tabIds) {
        const closed = await removeTab(tabId)
        if (!closed) break
      }
    })().finally(() => {
      setClearingTabs(false)
    })
  }, [clearableTabsSectionTabIds, clearingTabs, removeTab])
  const normalGroupSectionByGroupId = useMemo(
    () => buildSidebarGroupSectionMap({
      collapsedSectionIds,
      groups: normalSidebarTabGroupsForSections,
      projectsById,
    }),
    [collapsedSectionIds, normalSidebarTabGroupsForSections, projectsById],
  )
  const [sidebarMotionReleaseHold, setSidebarMotionReleaseHold] = useState(false)
  const sidebarTabDragVisualActive =
    draggingTabId !== null ||
    (reorderingTabId !== null && !sidebarDragGhostLandingActive) ||
    tornOutTabId !== null
  const sidebarDragVisualActive =
    sidebarTabDragVisualActive ||
    draggingGroupVisual !== null ||
    tornOutGroupId !== null
  // Direct manipulation must suppress CSS/WAAPI motion in the same render that
  // exposes the drag visual. Waiting for an effect leaves the ghost's transform
  // on the new grouped inset while its width is still allowed to transition
  // from the normal-row width. Ghost landing remains the visual owner until
  // its handoff completes, so the generic FLIP controller must keep absorbing
  // committed layouts without animating during that interval. Start the
  // two-frame post-drag latch only after both direct manipulation owners end.
  const sidebarMotionHoldSourceActive =
    sidebarDragVisualActive || sidebarDragGhostLandingActive
  const sidebarMotionSuppressed =
    sidebarMotionHoldSourceActive || sidebarMotionReleaseHold
  useEffect(() => {
    if (sidebarMotionHoldSourceActive) {
      recordSidebarDragPerformanceCounter('cssSuppressionFrames')
      setSidebarMotionReleaseHold(true)
      return
    }

    let firstFrameId: number | null = null
    let secondFrameId: number | null = null
    firstFrameId = window.requestAnimationFrame(() => {
      firstFrameId = null
      secondFrameId = window.requestAnimationFrame(() => {
        secondFrameId = null
        setSidebarMotionReleaseHold(false)
      })
    })
    return () => {
      if (firstFrameId !== null) window.cancelAnimationFrame(firstFrameId)
      if (secondFrameId !== null) window.cancelAnimationFrame(secondFrameId)
    }
  }, [sidebarMotionHoldSourceActive])
  // Virtualization must outlast the motion-suppression latch: the FLIP settle
  // only starts once `sidebarMotionSuppressed` clears, and re-virtualizing at
  // that instant would both unmount settling rows into spacers and trip the
  // motion controller's spacers-based enable gate mid-animation.
  const [sidebarVirtualizationSettleHold, setSidebarVirtualizationSettleHold] = useState(false)
  const sidebarVirtualizationHoldSourceActive = sidebarDragVisualActive || sidebarMotionSuppressed
  useEffect(() => {
    if (sidebarVirtualizationHoldSourceActive) {
      setSidebarVirtualizationSettleHold(true)
      return
    }
    const timeoutId = window.setTimeout(() => {
      setSidebarVirtualizationSettleHold(false)
    }, SIDEBAR_VIRTUALIZATION_SETTLE_HOLD_MS)
    return () => {
      window.clearTimeout(timeoutId)
    }
  }, [sidebarVirtualizationHoldSourceActive])
  const {
    moveTabToUnpinnedSidebarSlot,
    reorderPinnedTabGroup,
    reorderUnpinnedTabBlock,
    reorderUnpinnedTabGroup,
  } = useSidebarTabReorderShims({
    tabs,
    tabGroups: sidebarTabGroups,
    tabSlots,
    moveTabToSidebarSlot,
    reorderTabBlock,
    reorderTabGroup,
  })
  const {
    clearPendingGroupDrop,
    commitPendingGroupDrop,
    pendingGroupDrop,
    pendingGroupDropRef,
    updatePendingGroupDropCommitIntent,
    updatePendingGroupDrop,
  } = useSidebarPendingGroupDrop({ moveTabToSidebarSlot: moveTabToUnpinnedSidebarSlot })
  const suppressSidebarHoverInsertion =
    pinnedDropTargetActive ||
    Boolean(
      pendingGroupDrop?.targetGroupId &&
      sidebarTabGroups.some((group) =>
        group.id === pendingGroupDrop.targetGroupId &&
        group.pinned,
      ),
    )
  const pinningPreviewTabId = pinnedDropTargetActive ? draggingTabId : null

  const {
    clearLocalHoverInsertionState,
    hoverInsertionState,
    phantomGhostRef,
    phantomSlotRef,
  } = useSidebarHoverInsertion({
    suppressHoverInsertion: suppressSidebarHoverInsertion,
  })

  const tabGroupIdByTabId = useMemo(
    () => buildSidebarTabGroupIdByTabId(tabs, sidebarTabGroups),
    [sidebarTabGroups, tabs],
  )
  const agentClaimedTabIds = useAgentClaimedTabIds()
  const agentClaimedGroupIds = useMemo(() => {
    const groupIds = new Set<string>()
    for (const tabId of agentClaimedTabIds) {
      const groupId = tabGroupIdByTabId.get(tabId)
      if (groupId) groupIds.add(groupId)
    }
    return groupIds
  }, [agentClaimedTabIds, tabGroupIdByTabId])
  const tabById = useMemo(
    () => benchmarkTime(
      'tabsSidebar.projection.tabById',
      () => new Map(tabs.map((tab) => [tab.tabId, tab])),
      { tabCount: tabs.length },
    ),
    [tabs],
  )
  const activeEditingTabTitle =
    editingTabTitle && tabById.has(editingTabTitle.tabId)
      ? editingTabTitle
      : null
  const beginEditingTabTitle = useCallback((tabId: number) => {
    const tab = tabById.get(tabId)
    if (!tab) return
    tabHoverCard.hide()
    setEditingTabTitle({
      tabId,
      value: getBrowserTabChromeTitle(tab),
    })
  }, [tabById, tabHoverCard])
  const cancelEditingTabTitle = useCallback((tabId: number) => {
    setEditingTabTitle((current) => current?.tabId === tabId ? null : current)
  }, [])
  const changeEditingTabTitle = useCallback((tabId: number, value: string) => {
    setEditingTabTitle((current) =>
      current?.tabId === tabId
        ? { ...current, value }
        : current,
    )
  }, [])
  const commitEditingTabTitle = useCallback((tabId: number, value: string) => {
    setTabTitleOverride(tabId, value)
    setEditingTabTitle((current) => current?.tabId === tabId ? null : current)
  }, [setTabTitleOverride])
  const unpinnedTabs = useMemo(() => tabs.filter((tab) => !tab.pinned), [tabs])

  const tabGroupIdByTabIdRef = useRef(tabGroupIdByTabId)
  const dragBoundaryLineCacheRef = useRef(new Map<string, number>())
  const pinnedTabHandoffHoldTokenRef = useRef(0)
  tabGroupIdByTabIdRef.current = tabGroupIdByTabId

  const {
    hoverPhantomSlotHeight,
    renderRows,
    renderPendingGroupDrop,
    sidebarLayout,
    sidebarMotionContext,
    sidebarRowTransformProjection,
    computeSidebarRuntimeRowTransformProjection,
    prepareSidebarRuntimeDragTransaction,
    sidebarSlots,
    pinnedTabSlotEntries,
    tabSlotEntries,
  } = useSidebarLayoutState({
    blockReorderPreviewState: sidebarBlockReorderPreviewState,
    draggingGroupVisual,
    dragSourceGroupPlaceholder,
    hoverInsertionState,
    normalGroupDragPreviewGroupId,
    pendingGroupDrop,
    pinnedGroupDragPreviewGroupId,
    pinningPreviewTabId,
    reorderingTabId,
    sectionByGroupId: normalGroupSectionByGroupId,
    tabById,
    tabGroups: sidebarTabGroups,
    tabs,
    tabSlots,
  })
  const draggedOutPinnedTabId =
    pendingGroupDrop?.tabId !== undefined &&
    pinnedTabSlotEntries.some((entry) =>
      entry.leaves.some((leaf) => leaf.tabId === pendingGroupDrop.tabId),
    )
      ? pendingGroupDrop.tabId
      : draggingTabId !== null &&
          !pinnedDropTargetActive &&
          pinnedTabSlotEntries.some((entry) =>
            entry.leaves.some((leaf) => leaf.tabId === draggingTabId),
          )
        ? draggingTabId
        : null
  const shouldCollapseSinglePinnedDragOut =
    pinnedTabSlotEntries.length === 1 &&
    draggedOutPinnedTabId !== null
  const pinnedTabGroups = useMemo(
    () => sidebarTabGroups.filter((group) =>
      group.pinned && group.id !== normalGroupDragPreviewGroupId
    ),
    [normalGroupDragPreviewGroupId, sidebarTabGroups],
  )
  // Pinned groups by committed state, ignoring both drag preview directions.
  // This is the section's true "base": during an unpin preview the dragged
  // group is still pinned in state, so the base keeps its height and the
  // flow compensation below can hold the normal list perfectly still.
  const statePinnedTabGroups = useMemo(
    () => sidebarTabGroups.filter((group) => group.pinned),
    [sidebarTabGroups],
  )
  // Committed section order comes from TabWorkspaceModel. Drag previews may
  // derive a temporary visual order below, but steady-state sidebar layout
  // must not independently reclassify Projects versus Tabs.
  const orderedStatePinnedTabGroups = statePinnedTabGroups
  const stateProjectPinnedTabGroups = useMemo(
    () => orderedStatePinnedTabGroups.filter((group) => isProjectFolderTabGroup(group)),
    [orderedStatePinnedTabGroups],
  )
  const stateOrdinaryPinnedTabGroups = useMemo(
    () => orderedStatePinnedTabGroups.filter((group) => !isProjectFolderTabGroup(group)),
    [orderedStatePinnedTabGroups],
  )
  const statePinnedTabGroupsForLayout = projectsSectionCollapsed
    ? stateOrdinaryPinnedTabGroups
    : orderedStatePinnedTabGroups
  const pinnedGroupBaseTabMetadata = useMemo(() => {
    return benchmarkTime(
      'tabsSidebar.projection.pinnedGroupBaseTabMetadata',
      () => {
        const tabIds = new Set<number>()
        const tabOrderById = new Map<number, number>()
        let orderIndex = 0
        for (const group of statePinnedTabGroupsForLayout) {
          for (const tabId of group.tabIds) {
            tabIds.add(tabId)
            tabOrderById.set(tabId, orderIndex)
            orderIndex += 1
          }
        }
        return { tabIds, tabOrderById }
      },
      {
        groupCount: statePinnedTabGroupsForLayout.length,
      },
    )
  }, [statePinnedTabGroupsForLayout])
  const pinnedGroupBaseTabIds = pinnedGroupBaseTabMetadata.tabIds
  const pinnedGroupBaseTabOrderById = pinnedGroupBaseTabMetadata.tabOrderById
  const pinnedGroupBaseTabSlotEntries = useMemo(
    () => benchmarkTime(
      'tabsSidebar.projection.pinnedGroupBaseTabSlotEntries',
      () => tabSlotEntries
        .filter((entry) =>
          pinnedGroupBaseTabIds.has(entry.tab.tabId) ||
          entry.leaves.some((leaf) => pinnedGroupBaseTabIds.has(leaf.tabId)),
        )
        .sort((left, right) =>
          resolvePinnedGroupEntryOrder(left, pinnedGroupBaseTabOrderById) -
          resolvePinnedGroupEntryOrder(right, pinnedGroupBaseTabOrderById)
        ),
      {
        pinnedGroupBaseTabCount: pinnedGroupBaseTabIds.size,
        tabSlotEntryCount: tabSlotEntries.length,
      },
    ),
    [pinnedGroupBaseTabIds, pinnedGroupBaseTabOrderById, tabSlotEntries],
  )
  const pinnedGroupBaseSidebarSlots = useMemo(
    () => benchmarkTime(
      'tabsSidebar.projection.pinnedGroupBaseSidebarSlots',
      () => buildSidebarSlotsWithPlaceholder(
        pinnedGroupBaseTabSlotEntries,
        statePinnedTabGroupsForLayout,
        (entry) => entry.tab.tabId,
        (entry) => entry.leaves.map((leaf) => leaf.tabId),
        null,
      ),
      {
        groupCount: statePinnedTabGroupsForLayout.length,
        tabSlotEntryCount: pinnedGroupBaseTabSlotEntries.length,
      },
    ),
    [pinnedGroupBaseTabSlotEntries, statePinnedTabGroupsForLayout],
  )
  const pinnedGroupBaseSectionByGroupId = useMemo(
    () => benchmarkTime(
      'tabsSidebar.projection.pinnedGroupBaseSectionByGroupId',
      () => buildSidebarGroupSectionMap({
        collapsedSectionIds,
        groups: statePinnedTabGroupsForLayout,
        projectsById,
      }),
      {
        groupCount: statePinnedTabGroupsForLayout.length,
      },
    ),
    [collapsedSectionIds, projectsById, statePinnedTabGroupsForLayout],
  )
  const rawPinnedGroupBaseLayout = useMemo(
    () => benchmarkTime(
      'tabsSidebar.projection.pinnedGroupBaseLayout',
      () => buildSidebarLayoutSnapshot({
        sectionByGroupId: pinnedGroupBaseSectionByGroupId,
        slots: pinnedGroupBaseSidebarSlots,
      }),
      {
        slotCount: pinnedGroupBaseSidebarSlots.length,
      },
    ),
    [pinnedGroupBaseSectionByGroupId, pinnedGroupBaseSidebarSlots],
  )
  const separatedPinnedGroupBaseLayout = useMemo(
    () => separatePinnedGroupLayout({
      layout: rawPinnedGroupBaseLayout,
      ordinaryGroupIds: new Set(stateOrdinaryPinnedTabGroups.map((group) => group.id)),
      projectsCollapsed: projectsSectionCollapsed,
      projectsEmpty: stateProjectPinnedTabGroups.length === 0,
    }),
    [
      projectsSectionCollapsed,
      rawPinnedGroupBaseLayout,
      stateOrdinaryPinnedTabGroups,
      stateProjectPinnedTabGroups.length,
    ],
  )
  const pinnedGroupBaseLayout = separatedPinnedGroupBaseLayout.layout
  const pinnedGroupBaseProjectRowsBottom = sidebarLayoutRowsBottom(
    separatedPinnedGroupBaseLayout.projectRows,
  )
  const previewPinnedTabGroups = useMemo(() => {
    return benchmarkTime(
      'tabsSidebar.projection.previewPinnedTabGroups',
      () => {
        if (!pinnedGroupDragPreviewGroupId) return pinnedTabGroups
        const previewGroup = sidebarTabGroups.find((group) =>
          group.id === pinnedGroupDragPreviewGroupId && !group.pinned
        )
        if (!previewGroup) return pinnedTabGroups
        return [
          ...pinnedTabGroups,
          {
            ...previewGroup,
            pinned: true,
          },
        ]
      },
      {
        groupCount: sidebarTabGroups.length,
      }
    )
  }, [pinnedGroupDragPreviewGroupId, pinnedTabGroups, sidebarTabGroups])
  const reorderedPreviewPinnedTabGroups = useMemo(
    () => projectPinnedTabGroupsForReorder(previewPinnedTabGroups, pinnedGroupReorderPreview),
    [pinnedGroupReorderPreview, previewPinnedTabGroups],
  )
  const visualPinnedTabGroups = useMemo(
    () => orderPinnedTabGroupsBySection(
      projectSidebarTabGroupsForPreview(reorderedPreviewPinnedTabGroups, renderPendingGroupDrop),
    ),
    [reorderedPreviewPinnedTabGroups, renderPendingGroupDrop],
  )
  const projectPinnedTabGroups = useMemo(
    () => visualPinnedTabGroups.filter((group) => isProjectFolderTabGroup(group)),
    [visualPinnedTabGroups],
  )
  const ordinaryPinnedTabGroups = useMemo(
    () => visualPinnedTabGroups.filter((group) => !isProjectFolderTabGroup(group)),
    [visualPinnedTabGroups],
  )
  const projectsSectionEmpty = projectPinnedTabGroups.length === 0
  const pinnedTabGroupsForLayout = projectsSectionCollapsed
    ? ordinaryPinnedTabGroups
    : visualPinnedTabGroups
  const pinnedGroupSectionByGroupId = useMemo(
    () => benchmarkTime(
      'tabsSidebar.projection.pinnedGroupSectionByGroupId',
      () => buildSidebarGroupSectionMap({
        collapsedSectionIds,
        groups: pinnedTabGroupsForLayout,
        projectsById,
      }),
      {
        groupCount: pinnedTabGroupsForLayout.length,
      },
    ),
    [collapsedSectionIds, pinnedTabGroupsForLayout, projectsById],
  )
  const pinnedGroupTabIds = useMemo(
    () => new Set(pinnedTabGroupsForLayout.flatMap((group) => group.tabIds)),
    [pinnedTabGroupsForLayout],
  )
  const pinnedGroupTabOrderById = useMemo(
    () => {
      const orderById = new Map<number, number>()
      let orderIndex = 0
      for (const group of pinnedTabGroupsForLayout) {
        for (const tabId of group.tabIds) {
          orderById.set(tabId, orderIndex)
          orderIndex += 1
        }
      }
      return orderById
    },
    [pinnedTabGroupsForLayout],
  )
  const pendingPinnedGroupTabId = useMemo(() => {
    if (!renderPendingGroupDrop?.targetGroupId) return null
    return pinnedTabGroupsForLayout.some((group) => group.id === renderPendingGroupDrop.targetGroupId)
      ? renderPendingGroupDrop.tabId
      : null
  }, [pinnedTabGroupsForLayout, renderPendingGroupDrop])
  const pinnedSourceGroupPlaceholder = useMemo(
    () =>
      renderPendingGroupDrop &&
      dragSourceGroupPlaceholder?.group.pinned &&
      dragSourceGroupPlaceholder.group.id === renderPendingGroupDrop.sourceGroupId &&
      !pinnedTabGroupsForLayout.some((group) => group.id === dragSourceGroupPlaceholder.group.id)
        ? dragSourceGroupPlaceholder
        : null,
    [dragSourceGroupPlaceholder, pinnedTabGroupsForLayout, renderPendingGroupDrop],
  )
  const pinnedGroupTabSlotEntries = useMemo(
    () => benchmarkTime(
      'tabsSidebar.projection.pinnedGroupTabSlotEntries',
      () => tabSlotEntries
        .filter((entry) =>
          pinnedGroupTabIds.has(entry.tab.tabId) ||
          entry.leaves.some((leaf) => leaf.tabId === pendingPinnedGroupTabId),
        )
        .sort((left, right) =>
          resolvePinnedGroupEntryOrder(left, pinnedGroupTabOrderById) -
          resolvePinnedGroupEntryOrder(right, pinnedGroupTabOrderById)
        ),
      {
        pinnedGroupTabCount: pinnedGroupTabIds.size,
        tabSlotEntryCount: tabSlotEntries.length,
      },
      ),
    [pendingPinnedGroupTabId, pinnedGroupTabIds, pinnedGroupTabOrderById, tabSlotEntries],
  )
  const pinnedGroupSidebarSlots = useMemo(
    () => {
      const slots = benchmarkTime(
        'tabsSidebar.projection.pinnedGroupSidebarSlots',
        () => buildSidebarSlotsWithPlaceholder(
          pinnedGroupTabSlotEntries,
          pinnedTabGroupsForLayout,
          (entry) => entry.tab.tabId,
          (entry) => entry.leaves.map((leaf) => leaf.tabId),
          pinnedSourceGroupPlaceholder,
          renderPendingGroupDrop?.sourceGroupPlaceholderSide ?? 'before-dragged-tab',
        ),
        {
          groupCount: pinnedTabGroupsForLayout.length,
          tabSlotEntryCount: pinnedGroupTabSlotEntries.length,
        },
      )
      return benchmarkTime(
        'tabsSidebar.projection.pinnedGroupSidebarSlots.coalesce',
        () => coalesceRepeatedSidebarSectionSlots(slots, pinnedGroupSectionByGroupId),
        {
          slotCount: slots.length,
        },
      )
    },
    [
      pinnedGroupTabSlotEntries,
      pinnedGroupSectionByGroupId,
      pinnedSourceGroupPlaceholder,
      renderPendingGroupDrop?.sourceGroupPlaceholderSide,
      pinnedTabGroupsForLayout,
    ],
  )
  const rawPinnedGroupLayout = useMemo(
    () => benchmarkTime(
      'tabsSidebar.projection.pinnedGroupLayout',
      () => buildSidebarLayoutSnapshot({
        pendingGroupDrop: renderPendingGroupDrop,
        sectionByGroupId: pinnedGroupSectionByGroupId,
        slots: pinnedGroupSidebarSlots,
      }),
      {
        slotCount: pinnedGroupSidebarSlots.length,
      },
    ),
    [pinnedGroupSectionByGroupId, pinnedGroupSidebarSlots, renderPendingGroupDrop],
  )
  const separatedPinnedGroupLayout = useMemo(
    () => separatePinnedGroupLayout({
      layout: rawPinnedGroupLayout,
      ordinaryGroupIds: new Set(ordinaryPinnedTabGroups.map((group) => group.id)),
      projectsCollapsed: projectsSectionCollapsed,
      projectsEmpty: projectsSectionEmpty,
    }),
    [
      ordinaryPinnedTabGroups,
      projectsSectionCollapsed,
      projectsSectionEmpty,
      rawPinnedGroupLayout,
    ],
  )
  const pinnedGroupLayout = separatedPinnedGroupLayout.layout
  const pinnedGroupRows = pinnedGroupLayout.rows
  const renderedPinnedGroupLayout = pinnedGroupLayout
  const renderedPinnedGroupRows = renderedPinnedGroupLayout.rows
  const renderedProjectPinnedGroupRows = separatedPinnedGroupLayout.projectRows
  const renderedOrdinaryPinnedGroupRows = separatedPinnedGroupLayout.ordinaryRows
  // This predicate mirrors browser-shell.css. The layout model uses the
  // unpinned list's 8px origin as its canonical coordinate space, while the
  // rendered list moves to 4px when pinned content precedes it.
  const normalRowsListPaddingTopPx = resolveSidebarListPaddingTop(
    pinnedTabSlotEntries.length > 0 || pinnedGroupRows.length > 0,
  )
  const preparedSidebarRenderRows = useMemo(
    () => prepareSidebarRenderRows(renderRows, normalRowsListPaddingTopPx),
    [normalRowsListPaddingTopPx, renderRows],
  )
  const pinnedGroupMotionContext = useMemo(() => {
    const pendingTargetGroupId =
      renderPendingGroupDrop?.previewState?.kind === 'insideGroup'
        ? renderPendingGroupDrop.previewState.targetGroupId
        : renderPendingGroupDrop?.targetGroupId ?? null
    const activePreviewGroupId =
      pendingTargetGroupId && pinnedTabGroups.some((group) => group.id === pendingTargetGroupId)
        ? pendingTargetGroupId
        : null
    return {
      activePreviewGroupId,
      animateRowsDuringGroupDrag: pinnedGroupReorderPreview !== null,
      draggingGroupId: draggingGroupVisual?.groupId ?? null,
      // When a pin preview clears mid-drag, the dragged group's rows leave the
      // pinned layout but remount into the normal list under the same rowKeys.
      // Without a hold, this controller would issue exit fades against those
      // freshly remounted elements (the row element map is shared).
      holdRemovedGroupId: normalGroupDragPreviewGroupId ?? draggingGroupVisual?.groupId ?? null,
      isDraggingGroupVisual: Boolean(draggingGroupVisual),
      pendingPreviewTabId: renderPendingGroupDrop?.tabId ?? null,
      reorderingTabId,
    }
  }, [
    draggingGroupVisual,
    normalGroupDragPreviewGroupId,
    pinnedGroupReorderPreview,
    pinnedTabGroups,
    renderPendingGroupDrop,
    reorderingTabId,
  ])

  const {
    clearSidebarBlockTargetGeometry,
    computeSidebarBlockTargetIndex,
    computePinnedGroupPlacementSlot,
    computePinnedGroupSlotDropTarget,
    computeSidebarPlacementSlot,
    computeSidebarSlotDropTarget,
    findCollapsedGroupTitleAtPointer,
    flushSuppressedTearOutLayoutPublish,
    freezeSidebarBlockTargetGeometry,
    getSidebarDragItems,
    readDragPreviewTargetScreenRect,
    readDraggedTabSlotScreenRect,
    readGroupedDropSlotScreenRect,
    readGroupClientRect,
    readSidebarListClientRect,
    readNormalSidebarSlotScreenRect,
    readPreparedSidebarDragGeometrySnapshot,
    readStableGroupBottomClientY,
    readStableGroupTopClientY,
    refreshSidebarDragGeometry,
    setSidebarItemElementRef,
    setSidebarRowElementRef,
    setSidebarSlotElementRef,
    setTabElementRef,
    sidebarItemElementRefs,
    sidebarGroupRowElementRefs,
    sidebarRowElementRefs,
    stripRef,
    tabElementRefs,
    tabSlotEntriesRef,
  } = useSidebarDragGeometry({
    hoverInsertionState,
    pendingGroupDrop: renderPendingGroupDrop,
    pendingGroupDropRef,
    pinnedGroupSidebarSlots,
    sidebarDragSceneRef,
    sidebarSlots,
    sidebarWidth,
    tabGroupIdByTabIdRef,
    tabGroups: sidebarTabGroups,
    tabs: unpinnedTabs,
    tabSlotEntries,
    tornOutGroupId,
    tornOutTabId,
  })
  const updateNormalRowsVirtualWindow = useCallback((element: HTMLDivElement | null) => {
    const next = sidebarVirtualWindowForScrollArea({
      scrollArea: element,
      strip: stripRef.current,
    })
    setNormalRowsVirtualWindow((previous) =>
      Math.abs(previous.top - next.top) < 0.5 &&
      Math.abs(previous.bottom - next.bottom) < 0.5
        ? previous
        : next
    )
  }, [stripRef])
  const updateSidebarScrollAffordances = useCallback((element: HTMLDivElement | null) => {
    updateNormalRowsVirtualWindow(element)
    const nextScrolled = element ? element.scrollTop > 0.5 : false
    const listElement = stripRef.current
    const listBottom = element && listElement
      ? listElement.offsetTop + listElement.offsetHeight
      : null
    const viewportBottom = element
      ? element.scrollTop + element.clientHeight
      : null
    const nextScrolledUnderFooter =
      listBottom !== null && viewportBottom !== null
        ? viewportBottom < listBottom - SIDEBAR_SCROLL_AFFORDANCE_EPSILON_PX
        : false
    setNormalTabsScrolledUnderPinned((previous) =>
      previous === nextScrolled ? previous : nextScrolled
    )
    setNormalTabsScrolledUnderFooter((previous) =>
      previous === nextScrolledUnderFooter ? previous : nextScrolledUnderFooter
    )
  }, [stripRef, updateNormalRowsVirtualWindow])
  const scheduleSidebarScrollAffordanceUpdate = useCallback((
    element?: HTMLDivElement | null,
    delayMs = 0,
  ) => {
    const target = element ?? scrollAreaElementRef.current
    if (delayMs > 0) {
      if (scrollDividerTimeoutRef.current !== null) {
        window.clearTimeout(scrollDividerTimeoutRef.current)
      }
      scrollDividerTimeoutRef.current = window.setTimeout(() => {
        scrollDividerTimeoutRef.current = null
        scheduleSidebarScrollAffordanceUpdate(target)
      }, delayMs)
      return
    }
    if (scrollDividerTimeoutRef.current !== null) {
      window.clearTimeout(scrollDividerTimeoutRef.current)
      scrollDividerTimeoutRef.current = null
    }
    if (scrollDividerRafRef.current !== null) return
    scrollDividerRafRef.current = window.requestAnimationFrame(() => {
      scrollDividerRafRef.current = null
      updateSidebarScrollAffordances(target)
    })
  }, [updateSidebarScrollAffordances])
  const setScrollAreaElement = useCallback((element: HTMLDivElement | null) => {
    scrollAreaElementRef.current = element
    scrollAreaResizeObserverRef.current?.disconnect()
    scrollAreaResizeObserverRef.current = null
    if (scrollDividerRafRef.current !== null) {
      window.cancelAnimationFrame(scrollDividerRafRef.current)
      scrollDividerRafRef.current = null
    }
    updateSidebarScrollAffordances(element)

    const ResizeObserverCtor = window.ResizeObserver
    if (!element || !ResizeObserverCtor) return

    const observer = new ResizeObserverCtor(() => {
      scheduleSidebarScrollAffordanceUpdate(element, SIDEBAR_STRUCTURAL_MEASUREMENT_DELAY_MS)
    })
    observer.observe(element)
    scrollAreaResizeObserverRef.current = observer
  }, [scheduleSidebarScrollAffordanceUpdate, updateSidebarScrollAffordances])
  const handleSidebarScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget
    scrollAreaElementRef.current = element
    scheduleSidebarScrollAffordanceUpdate(element)
  }, [scheduleSidebarScrollAffordanceUpdate])
  useEffect(() => () => {
    if (scrollDividerTimeoutRef.current !== null) {
      window.clearTimeout(scrollDividerTimeoutRef.current)
      scrollDividerTimeoutRef.current = null
    }
    if (scrollDividerRafRef.current !== null) {
      window.cancelAnimationFrame(scrollDividerRafRef.current)
      scrollDividerRafRef.current = null
    }
    scrollAreaResizeObserverRef.current?.disconnect()
    scrollAreaResizeObserverRef.current = null
  }, [])
  useLayoutEffect(() => {
    scheduleSidebarScrollAffordanceUpdate(undefined, SIDEBAR_STRUCTURAL_MEASUREMENT_DELAY_MS)
  }, [
    renderedPinnedGroupLayout.totalHeight,
    renderRows.length,
    scheduleSidebarScrollAffordanceUpdate,
    sidebarLayout.totalHeight,
    sidebarWidth,
  ])
  const readRendererDragGhost = useCallback(() => rendererDragGhostRef.current, [])
  const clearSidebarDragGhostLanding = useCallback(() => {
    const animation = rendererDragGhostLandingAnimationRef.current
    rendererDragGhostLandingAnimationRef.current = null
    animation?.cancel()
    rendererDragGhostElementRef.current?.removeAttribute('data-landing')
    setSidebarDragGhostLandingActive(false)
  }, [])
  const settleSidebarDragGhostToTarget = useCallback(async (
    targetScreenRect: { height: number; width: number; x: number; y: number } | null,
  ): Promise<boolean> => {
    clearSidebarDragGhostLanding()
    const ghost = rendererDragGhostElementRef.current
    const currentGhost = rendererDragGhostRef.current
    if (
      !ghost ||
      !currentGhost ||
      currentGhost.shape === 'pinned' ||
      !targetScreenRect ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return false
    }

    const targetRect = screenRectToClientRect(targetScreenRect)
    const plan = planSidebarGhostMotion({
      current: {
        height: targetRect.height,
        left: targetRect.x,
        shape: currentGhost.shape,
        top: targetRect.y,
        width: targetRect.width,
      },
      durationMs: 180,
      previous: {
        height: currentGhost.height,
        left: currentGhost.left,
        shape: currentGhost.shape,
        top: currentGhost.top,
        width: currentGhost.width,
      },
    })
    if (!plan) return false
    const travel = Math.hypot(plan.to.left - plan.from.left, plan.to.top - plan.from.top)
    const resize = Math.max(
      Math.abs(plan.to.width - plan.from.width),
      Math.abs(plan.to.height - plan.from.height),
    )
    if (travel < 0.5 && resize < 0.5) return false

    setSidebarDragGhostLandingActive(true)
    ghost.dataset.landing = 'true'
    ghost.style.transformOrigin = 'top left'
    const animation = ghost.animate(
      [
        {
          height: `${plan.from.height}px`,
          transform: `translate3d(${plan.from.left}px, ${plan.from.top}px, 0)`,
          width: `${plan.from.width}px`,
        },
        {
          height: `${plan.to.height}px`,
          transform: `translate3d(${plan.to.left}px, ${plan.to.top}px, 0)`,
          width: `${plan.to.width}px`,
        },
      ],
      {
        duration: plan.durationMs,
        easing: plan.easing,
        fill: 'forwards',
      },
    )
    rendererDragGhostLandingAnimationRef.current = animation
    if (isSidebarDragDebugEnabled()) {
      logSidebarDragDebug('sidebar-drag:ghost-landing:start', {
        durationMs: plan.durationMs,
        from: plan.from,
        tabId: currentGhost.tabId,
        to: plan.to,
      })
    }
    try {
      await animation.finished
    } catch {
      return false
    }
    const completed = rendererDragGhostLandingAnimationRef.current === animation
    if (completed && isSidebarDragDebugEnabled()) {
      logSidebarDragDebug('sidebar-drag:ghost-landing:finish', {
        tabId: currentGhost.tabId,
      })
    }
    return completed
  }, [clearSidebarDragGhostLanding])
  const setRendererDragGhostFast = useCallback((action: SetStateAction<SidebarRendererDragGhost | null>) => {
    const previous = rendererDragGhostRef.current
    const next = typeof action === 'function' ? action(previous) : action
    if (!next) {
      clearSidebarDragGhostLanding()
      rendererDragGhostRef.current = null
      setRendererDragGhost(null)
      return
    }

    applyRendererDragGhostFrame(rendererDragGhostElementRef.current, next, previous)
    rendererDragGhostRef.current = next
    if (dragGhostNeedsReactCommit(previous, next)) {
      setRendererDragGhost(next)
    }
  }, [clearSidebarDragGhostLanding])
  const setDraggingGroupVisualFast = useCallback((action: SetStateAction<DraggingGroupVisual | null>) => {
    const previous = draggingGroupVisualRef.current
    const next = typeof action === 'function' ? action(previous) : action
    if (!next) {
      if (previous) {
        clearDraggingGroupVisualFrame(sidebarGroupRowElementRefs.current, previous.groupId)
      }
      draggingGroupVisualRef.current = null
      setDraggingGroupVisual(null)
      return
    }

    applyDraggingGroupVisualFrame(sidebarGroupRowElementRefs.current, next)
    draggingGroupVisualRef.current = next
    if (previous?.groupId !== next.groupId) {
      if (previous && previous.groupId !== next.groupId) {
        clearDraggingGroupVisualFrame(sidebarGroupRowElementRefs.current, previous.groupId)
      }
      setDraggingGroupVisual(next)
    }
  }, [sidebarGroupRowElementRefs])
  // Pin/unpin previews remount the dragged group's rows into the other
  // section. The fresh elements paint pristine (full opacity, translated under
  // the pointer) until the next pointermove frame re-hides them behind the
  // fixed overlay — a one-frame duplicate flash. Re-apply the visual frame in
  // a layout effect so every render commits with the sources already hidden.
  useLayoutEffect(() => {
    const visual = draggingGroupVisualRef.current
    if (!visual) return
    applyDraggingGroupVisualFrame(sidebarGroupRowElementRefs.current, visual)
  })
  useEffect(() => () => {
    invalidateDraggingGroupRowOrderCache()
    clearDraggingGroupOverlay()
  }, [])

  const cancelSidebarRuntimeReorderPreviewSettle = useCallback(() => {
    const scheduled = sidebarRuntimeProjectionSettleRafRef.current
    if (scheduled.first !== null) {
      window.cancelAnimationFrame(scheduled.first)
      scheduled.first = null
    }
    if (scheduled.second !== null) {
      window.cancelAnimationFrame(scheduled.second)
      scheduled.second = null
    }
  }, [])
  const dragGestureGenerationRef = useRef(0)

  const prepareSidebarPinnedGroupRuntimeDragTransaction = useCallback((options: {
    activeDrag?: SidebarDragTransactionActiveDrag
    dragSourceGroupPlaceholder?: SidebarSourceGroupPlaceholder | null
  } = {}) => {
    const draggedTabIds = options.activeDrag?.draggedTabIds ?? []
    const transactionEntries = splitSidebarTabSlotEntriesForPartialDrag(
      appendSidebarEntriesForMissingTabIds(
        pinnedGroupBaseTabSlotEntries,
        tabSlotEntries,
        draggedTabIds,
        (entry) => entry.leaves.map((leaf) => leaf.tabId),
      ),
      draggedTabIds,
      tabById,
    )
    const sourceGroupBelongsToPinnedLayout = Boolean(
      options.dragSourceGroupPlaceholder &&
      statePinnedTabGroups.some((group) =>
        group.id === options.dragSourceGroupPlaceholder?.group.id
      ),
    )
    return prepareSidebarDragTransaction({
      activeDrag: options.activeDrag ?? {},
      baseLayout: pinnedGroupBaseLayout,
      dragSourceGroupPlaceholder: options.dragSourceGroupPlaceholder ?? null,
      entries: transactionEntries,
      getEntryTabIds: (entry) => entry.leaves.map((leaf) => leaf.tabId),
      getTabId: (entry) => entry.tab.tabId,
      hoverInsertionState: null,
      layoutScope: 'pinned-groups',
      normalGroups: statePinnedTabGroups,
      pinningPreviewTabId: null,
      pinningPreviewTabIsGrouped: false,
      projectLayoutSnapshot: (layout) => {
        const separated = separatePinnedGroupLayout({
          layout,
          ordinaryGroupIds: new Set(stateOrdinaryPinnedTabGroups.map((group) => group.id)),
          projectsCollapsed: projectsSectionCollapsed,
          projectsEmpty: stateProjectPinnedTabGroups.length === 0,
        })
        const projectChromeOffsetY =
          sidebarLayoutRowsBottom(separated.projectRows) - pinnedGroupBaseProjectRowsBottom
        return {
          layout: separated.layout,
          supplementalTransforms: new Map([
            [PROJECTS_TABS_BOUNDARY_RUNTIME_ROW_KEY, { y: projectChromeOffsetY }],
            [TABS_HEADER_RUNTIME_ROW_KEY, { y: projectChromeOffsetY }],
          ]),
        }
      },
      sectionByGroupId: pinnedGroupBaseSectionByGroupId,
      shouldUsePinnedPreviewPlaceholder: false,
      sourceGroupBelongsToNormalLayout: sourceGroupBelongsToPinnedLayout,
      tabGroups: sidebarTabGroups,
    })
  }, [
    pinnedGroupBaseLayout,
    pinnedGroupBaseProjectRowsBottom,
    pinnedGroupBaseSectionByGroupId,
    pinnedGroupBaseTabSlotEntries,
    projectsSectionCollapsed,
    sidebarTabGroups,
    stateOrdinaryPinnedTabGroups,
    statePinnedTabGroups,
    stateProjectPinnedTabGroups.length,
    tabById,
    tabSlotEntries,
  ])

  const applyPinnedGroupsRuntimeGeometry = useCallback((heightPx: number | null) => {
    const geometry = applySidebarPinnedGroupRuntimeGeometry({
      boundaryElement: pinnedGroupsBoundaryRef.current,
      model: pinnedGroupsModelGeometryRef.current,
      runtimeHeightPx: heightPx,
      sectionElement: pinnedGroupsSectionRef.current,
    })
    pinnedGroupSectionBoundaryModelStateRef.current = {
      ...pinnedGroupSectionBoundaryModelStateRef.current,
      currentBoundaryTop: geometry.boundaryTop,
    }
  }, [])

  const setPinnedGroupsRuntimeGeometry = useCallback((heightPx: number | null) => {
    pinnedGroupsRuntimeHeightRef.current = heightPx
    applyPinnedGroupsRuntimeGeometry(heightPx)
  }, [applyPinnedGroupsRuntimeGeometry])

  // A structural React commit can remount either geometry element while a
  // transform-only preview still owns an override. Re-apply only the runtime
  // variables; React's model variables remain untouched.
  useLayoutEffect(() => {
    if (pinnedGroupsRuntimeHeightRef.current === null) return
    applyPinnedGroupsRuntimeGeometry(pinnedGroupsRuntimeHeightRef.current)
  })

  const prepareSidebarDragTransactionForGesture = useCallback((options: {
    activeDrag?: SidebarDragTransactionActiveDrag
    dragSourceGroupPlaceholder?: SidebarSourceGroupPlaceholder | null
  } = {}) => {
    dragGestureGenerationRef.current += 1
    clearSidebarDragGhostLanding()
    cancelSidebarRuntimeReorderPreviewSettle()
    cancelSidebarRowElementAnimations(sidebarRowElementRefs.current)
    // A new gesture can interrupt the previous commit-settle RAF. Cancellation
    // must also perform the cleanup that RAF owned, otherwise hit testing reads
    // DOM geometry with stale transforms from the prior drag.
    clearSidebarRuntimeTransformCommandFrame(
      sidebarRowElementRefs.current,
      sidebarRuntimeTransformFrameRef.current,
    )
    const runtimeGroupBackground = setRuntimePreviewGroupBackground(
      sidebarRowElementRefs.current,
      runtimePreviewGroupIdRef.current,
      null,
      runtimeSuppressedGroupIdRef.current,
      null,
      runtimePreviewGroupBackgroundIdsRef.current,
      new Map(),
    )
    runtimePreviewGroupIdRef.current = runtimeGroupBackground.groupId
    runtimePreviewGroupBackgroundIdsRef.current = runtimeGroupBackground.heightGroupIds
    runtimeSuppressedGroupIdRef.current = runtimeGroupBackground.suppressedGroupId
    clearSidebarPinnedRuntimeTransformCommandFrame(
      sidebarItemElementRefs.current,
      sidebarPinnedRuntimeTransformFrameRef.current,
      pinnedSectionElementRef.current,
    )
    setPinnedGroupsRuntimeGeometry(null)
    const placementGeometry = readPreparedSidebarDragGeometrySnapshot()
    sidebarDragSceneRef.current = prepareSidebarDragScene(
      prepareSidebarRuntimeDragTransaction(options),
      placementGeometry,
    )
    sidebarPinnedGroupDragSceneRef.current = prepareSidebarDragScene(
      prepareSidebarPinnedGroupRuntimeDragTransaction(options),
      placementGeometry,
    )
    sidebarRuntimeProjectionSurfaceRef.current = null
  }, [
    cancelSidebarRuntimeReorderPreviewSettle,
    clearSidebarDragGhostLanding,
    prepareSidebarPinnedGroupRuntimeDragTransaction,
    prepareSidebarRuntimeDragTransaction,
    readPreparedSidebarDragGeometrySnapshot,
    setPinnedGroupsRuntimeGeometry,
    sidebarItemElementRefs,
    sidebarRowElementRefs,
  ])
  const clearSidebarDragScene = useCallback(() => {
    sidebarDragSceneRef.current = null
    sidebarPinnedGroupDragSceneRef.current = null
    sidebarRuntimeProjectionSurfaceRef.current = null
    clearSidebarBlockTargetGeometry()
    // Replays the tear-out target-layout publish skipped while the in-strip
    // drag owned the strip (see the suppression in useSidebarDragGeometry).
    flushSuppressedTearOutLayoutPublish()
  }, [clearSidebarBlockTargetGeometry, flushSuppressedTearOutLayoutPublish])
  const suppressNextGroupHeaderClick = useCallback((groupId: string) => {
    suppressedGroupHeaderClickRef.current.add(groupId)
  }, [])
  const consumeGroupHeaderClickSuppression = useCallback((groupId: string) => {
    const suppressed = suppressedGroupHeaderClickRef.current.delete(groupId)
    if (suppressed) logSidebarDragDebug('group-drag:click:suppressed', { groupId })
    return suppressed
  }, [])

  const clearSidebarRuntimeReorderPreview = useCallback(() => {
    cancelSidebarRuntimeReorderPreviewSettle()
    const runtimeGroupBackground = setRuntimePreviewGroupBackground(
      sidebarRowElementRefs.current,
      runtimePreviewGroupIdRef.current,
      null,
      runtimeSuppressedGroupIdRef.current,
      null,
      runtimePreviewGroupBackgroundIdsRef.current,
      new Map(),
    )
    runtimePreviewGroupIdRef.current = runtimeGroupBackground.groupId
    runtimePreviewGroupBackgroundIdsRef.current = runtimeGroupBackground.heightGroupIds
    runtimeSuppressedGroupIdRef.current = runtimeGroupBackground.suppressedGroupId
    clearSidebarRuntimeTransformCommandFrame(
      sidebarRowElementRefs.current,
      sidebarRuntimeTransformFrameRef.current,
    )
    setPinnedGroupsRuntimeGeometry(null)
    sidebarRuntimeProjectionSurfaceRef.current = null
  }, [cancelSidebarRuntimeReorderPreviewSettle, setPinnedGroupsRuntimeGeometry, sidebarRowElementRefs])

  const clearSidebarPinnedRuntimePreview = useCallback(() => {
    cancelSidebarRuntimeReorderPreviewSettle()
    clearSidebarPinnedRuntimeTransformCommandFrame(
      sidebarItemElementRefs.current,
      sidebarPinnedRuntimeTransformFrameRef.current,
      pinnedSectionElementRef.current,
    )
  }, [cancelSidebarRuntimeReorderPreviewSettle, sidebarItemElementRefs])

  const settleSidebarRuntimeReorderPreviewAfterCommit = useCallback(() => {
    cancelSidebarRuntimeReorderPreviewSettle()
    if (isSidebarDragDebugAlwaysEnabled()) {
      logSidebarDragDebugAlways('sidebar-drag:commit-settle:entry', {
        normalTransformCount: sidebarRuntimeTransformFrameRef.current.size,
        pinnedTransformCount: sidebarPinnedRuntimeTransformFrameRef.current.size,
        visualRows: captureSidebarVisualDebugState(),
      })
    }
    cancelSidebarRowElementAnimations(sidebarRowElementRefs.current)
    // The accepted native snapshot has already been folded synchronously.
    // Leaving the FLIP transform alive for even one more frame makes hit
    // testing use a different tab than the canonical DOM order at 100 Hz.
    clearSidebarRuntimeTransformCommandFrame(
      sidebarRowElementRefs.current,
      sidebarRuntimeTransformFrameRef.current,
    )
    const runtimeGroupBackground = setRuntimePreviewGroupBackground(
      sidebarRowElementRefs.current,
      runtimePreviewGroupIdRef.current,
      null,
      runtimeSuppressedGroupIdRef.current,
      null,
      runtimePreviewGroupBackgroundIdsRef.current,
      new Map(),
    )
    runtimePreviewGroupIdRef.current = runtimeGroupBackground.groupId
    runtimePreviewGroupBackgroundIdsRef.current = runtimeGroupBackground.heightGroupIds
    runtimeSuppressedGroupIdRef.current = runtimeGroupBackground.suppressedGroupId
    clearSidebarPinnedRuntimeTransformCommandFrame(
      sidebarItemElementRefs.current,
      sidebarPinnedRuntimeTransformFrameRef.current,
      pinnedSectionElementRef.current,
    )
    setPinnedGroupsRuntimeGeometry(null)
    sidebarRuntimeProjectionSurfaceRef.current = null
    if (isSidebarDragDebugAlwaysEnabled()) {
      logSidebarDragDebugAlways('sidebar-drag:commit-settle:cleared', {
        normalTransformCount: sidebarRuntimeTransformFrameRef.current.size,
        pinnedTransformCount: sidebarPinnedRuntimeTransformFrameRef.current.size,
        visualRows: captureSidebarVisualDebugState(),
      })
    }
  }, [
    cancelSidebarRuntimeReorderPreviewSettle,
    setPinnedGroupsRuntimeGeometry,
    sidebarItemElementRefs,
    sidebarRowElementRefs,
  ])

  const updateSidebarRuntimeDragProjectionPreview = useCallback((projection: SidebarDragProjection | null) => {
    const next = projection?.pendingGroupDrop ?? null
    if (!next) {
      updatePendingGroupDropCommitIntent(null)
      clearSidebarRuntimeReorderPreview()
      recordSidebarDragPerformanceCounter('runtimeProjectionFrames')
      return true
    }

    cancelSidebarRuntimeReorderPreviewSettle()
    const transactionTarget = {
      kind: 'pending-drop' as const,
      pendingGroupDrop: next,
    }
    const runtimeSurface = projection?.placement.kind === 'pinned-group'
      ? 'pinned-group'
      : 'normal'
    const runtimeScene = runtimeSurface === 'pinned-group'
      ? sidebarPinnedGroupDragSceneRef.current
      : sidebarDragSceneRef.current
    const preparedTargetCommand = resolvePreparedSidebarDragSceneTargetCommand(
      runtimeScene,
      transactionTarget,
    )
    const draggedTabIds = next.tabIds ?? [next.tabId]
    const sourceRuntimeSurface = sidebarDragSceneContainsDraggedTabs(
      sidebarDragSceneRef.current,
      draggedTabIds,
    )
      ? 'normal'
      : sidebarDragSceneContainsDraggedTabs(
          sidebarPinnedGroupDragSceneRef.current,
          draggedTabIds,
        )
        ? 'pinned-group'
        : null
    const sourceRuntimeScene = sourceRuntimeSurface === 'pinned-group'
      ? sidebarPinnedGroupDragSceneRef.current
      : sourceRuntimeSurface === 'normal'
        ? sidebarDragSceneRef.current
        : null
    const preparedSourceCommand =
      sourceRuntimeScene && sourceRuntimeSurface !== runtimeSurface
        ? resolvePreparedSidebarDragSceneTargetCommand(sourceRuntimeScene, transactionTarget)
        : null
    const targetCommandMissing = Boolean(runtimeScene && !preparedTargetCommand)
    const sourceCommandMissing = Boolean(
      sourceRuntimeScene && sourceRuntimeSurface !== runtimeSurface && !preparedSourceCommand,
    )
    if (targetCommandMissing || sourceCommandMissing) {
      if (isSidebarDragDebugEnabled()) {
        logSidebarDragDebug('normal-drag:runtime-preview:target-table-miss', {
          next,
          runtimeSurface,
          sourceCommandMissing,
          sourceRuntimeSurface,
          targetCommandMissing,
          targetKind: transactionTarget.kind,
        })
      }
      recordSidebarDragPerformanceCounter('targetTableMisses')
      recordSidebarDragPerformanceCounter('structuralFallbacks')
      clearSidebarRuntimeReorderPreview()
      return false
    }
    const preparedCommands = [
      preparedTargetCommand?.runtimeCommand,
      preparedSourceCommand?.runtimeCommand,
    ].filter((command): command is SidebarRuntimeTransformCommand => Boolean(command))
    if (preparedCommands.length > 0) {
      recordSidebarDragPerformanceCounter('targetTableHits')
    }
    const rawRuntimeCommand =
      preparedCommands.length > 0
        ? mergeSidebarRuntimeTransformCommands(preparedCommands)
        : (() => {
            const projection = computeSidebarRuntimeRowTransformProjection({
              pendingGroupDrop: next,
            })
            return projection ? createSidebarRuntimeTransformCommand(projection) : null
          })()
    if (!rawRuntimeCommand) {
      if (isSidebarDragDebugEnabled()) {
        logSidebarDragDebug('normal-drag:runtime-preview:runtime-command-null', {
          next,
          preparedSourceCommand: Boolean(preparedSourceCommand),
          preparedTargetCommand: Boolean(preparedTargetCommand),
        })
      }
      recordSidebarDragPerformanceCounter('structuralFallbacks')
      clearSidebarRuntimeReorderPreview()
      return false
    }
    const runtimeCommand = omitFooterRuntimeTransform(rawRuntimeCommand, normalTabsScrolledUnderFooter)
    const dragDebugEnabled = isSidebarDragDebugEnabled()

    if (sidebarRuntimeProjectionSurfaceRef.current !== runtimeSurface) {
      sidebarRuntimeProjectionSurfaceRef.current = runtimeSurface
      if (dragDebugEnabled) {
        logSidebarDragDebug('normal-drag:runtime-preview:surface-handoff', {
          runtimeSurface,
          sourceRuntimeSurface,
        })
      }
    }
    const previousPinnedGroupsHeightPx =
      pinnedGroupsRuntimeHeightRef.current ?? pinnedGroupsModelGeometryRef.current.heightPx
    const nextPinnedGroupsHeightPx =
      runtimeCommand.containerHeightPx ?? pinnedGroupsModelGeometryRef.current.heightPx
    const sourceIsProjectGroup = Boolean(
      next.sourceGroupId &&
      stateProjectPinnedTabGroups.some((group) => group.id === next.sourceGroupId),
    )
    // A project-source cross-section handoff changes the section's flow height
    // in the same frame. Animating its projection transforms from the old
    // value leaves the Projects/Tabs chrome and normal rows at stale visual
    // coordinates inside an already-resized container. Apply that one
    // cross-section geometry transition atomically; same-section reorders and
    // Tabs -> Projects entry keep their normal transform easing.
    const animateRuntimeProjection = !(
      sourceIsProjectGroup && previousPinnedGroupsHeightPx !== nextPinnedGroupsHeightPx
    )
    setPinnedGroupsRuntimeGeometry(runtimeCommand.containerHeightPx ?? null)

    if (dragDebugEnabled) {
      logSidebarDragDebug('normal-drag:runtime-preview:apply', {
        containerHeightPx: runtimeCommand.containerHeightPx,
        footerElementFound: sidebarRowElementRefs.current.has(SIDEBAR_FOOTER_RUNTIME_ROW_KEY),
        footerTransformSuppressed:
          normalTabsScrolledUnderFooter && rawRuntimeCommand.transforms.has(SIDEBAR_FOOTER_RUNTIME_ROW_KEY),
        footerTransform: runtimeCommand.transforms.get(SIDEBAR_FOOTER_RUNTIME_ROW_KEY) ?? null,
        next,
        preparedSourceCommand: Boolean(preparedSourceCommand),
        preparedTargetCommand: Boolean(preparedTargetCommand),
        runtimeSurface,
        sourceRuntimeSurface,
        targetLayout: runtimeCommand.targetLayout,
        transformCount: runtimeCommand.transforms.size,
        transformKeys: [...runtimeCommand.transforms.keys()].slice(0, 40),
      })
    }
    updatePendingGroupDropCommitIntent(next)
    recordSidebarDragPerformanceCounter('runtimeProjectionFrames')
    const runtimeGroupBackground = setRuntimePreviewGroupBackground(
      sidebarRowElementRefs.current,
      runtimePreviewGroupIdRef.current,
      sidebarDragProjectionBackgroundGroupId(projection),
      runtimeSuppressedGroupIdRef.current,
      null,
      runtimePreviewGroupBackgroundIdsRef.current,
      runtimeCommand.groupBackgroundHeights,
    )
    runtimePreviewGroupIdRef.current = runtimeGroupBackground.groupId
    runtimePreviewGroupBackgroundIdsRef.current = runtimeGroupBackground.heightGroupIds
    runtimeSuppressedGroupIdRef.current = runtimeGroupBackground.suppressedGroupId
    sidebarRuntimeTransformFrameRef.current = applySidebarRuntimeTransformCommandFrame(
      runtimeCommand,
      sidebarRowElementRefs.current,
      sidebarRuntimeTransformFrameRef.current,
      { animate: animateRuntimeProjection },
    )
    if (dragDebugEnabled && runtimeCommand.transforms.has(SIDEBAR_FOOTER_RUNTIME_ROW_KEY)) {
      window.requestAnimationFrame(() => {
        const footerElement = sidebarRowElementRefs.current.get(SIDEBAR_FOOTER_RUNTIME_ROW_KEY)
        const footerButton = footerElement?.querySelector<HTMLElement>('.tabs-sidebar__footer-item') ?? null
        logSidebarDragDebug('normal-drag:runtime-preview:footer-rect', {
          buttonRect: footerButton ? {
            bottom: Math.round(footerButton.getBoundingClientRect().bottom * 100) / 100,
            top: Math.round(footerButton.getBoundingClientRect().top * 100) / 100,
          } : null,
          footerDataset: footerElement ? {
            projection: footerElement.dataset.sidebarProjectionTransform ?? null,
            runtimeProjection: footerElement.dataset.sidebarRuntimeProjectionTransform ?? null,
          } : null,
          footerRect: footerElement ? {
            bottom: Math.round(footerElement.getBoundingClientRect().bottom * 100) / 100,
            top: Math.round(footerElement.getBoundingClientRect().top * 100) / 100,
          } : null,
          footerStyleTransform: footerElement?.style.transform || null,
          footerTransform: runtimeCommand.transforms.get(SIDEBAR_FOOTER_RUNTIME_ROW_KEY) ?? null,
        })
      })
    }
    return true
  }, [
    cancelSidebarRuntimeReorderPreviewSettle,
    clearSidebarRuntimeReorderPreview,
    computeSidebarRuntimeRowTransformProjection,
    normalTabsScrolledUnderFooter,
    setPinnedGroupsRuntimeGeometry,
    sidebarRowElementRefs,
    stateProjectPinnedTabGroups,
    updatePendingGroupDropCommitIntent,
  ])
  const updateSidebarRuntimeReorderPreview = useCallback((next: SidebarPendingGroupDropProjection | null) => {
    return updateSidebarRuntimeDragProjectionPreview(next
      ? createSidebarPendingDropProjection({
          isPinnedGroupId: (groupId) => sidebarTabGroups.some((group) => group.id === groupId && group.pinned),
          pendingGroupDrop: next,
        })
      : null)
  }, [sidebarTabGroups, updateSidebarRuntimeDragProjectionPreview])
  const updateSidebarRuntimeBlockReorderPreview = useCallback((next: SidebarBlockReorderPreviewState | null) => {
    const dragDebugEnabled = isSidebarDragDebugEnabled()
    if (!next) {
      if (dragDebugEnabled) {
        logSidebarDragDebug('group-drag:runtime-block-preview:clear', {
          activeTransformCount: sidebarRuntimeTransformFrameRef.current.size,
          activeTransformKeys: [...sidebarRuntimeTransformFrameRef.current.keys()].slice(0, 40),
        })
      }
      clearSidebarRuntimeReorderPreview()
      recordSidebarDragPerformanceCounter('runtimeProjectionFrames')
      return true
    }

    cancelSidebarRuntimeReorderPreviewSettle()
    const hasPreparedScene = sidebarDragSceneRef.current !== null
    const transactionTarget = {
      kind: 'block-reorder' as const,
      previewState: next,
    }
    const preparedCommand = resolvePreparedSidebarDragSceneTargetCommand(
      sidebarDragSceneRef.current,
      transactionTarget,
    )
    if (sidebarDragSceneRef.current && !preparedCommand) {
      if (dragDebugEnabled) {
        logSidebarDragDebug('group-drag:runtime-block-preview:target-table-miss', {
          next,
          targetKind: transactionTarget.kind,
        })
      }
      recordSidebarDragPerformanceCounter('targetTableMisses')
      recordSidebarDragPerformanceCounter('structuralFallbacks')
      clearSidebarRuntimeReorderPreview()
      return false
    }
    if (preparedCommand) {
      recordSidebarDragPerformanceCounter('targetTableHits')
    }
    const rawRuntimeCommand =
      preparedCommand?.runtimeCommand ??
      (() => {
        const projection = computeSidebarRuntimeRowTransformProjection({
          blockReorderPreviewState: next,
        })
        return projection ? createSidebarRuntimeTransformCommand(projection) : null
      })()
    if (!rawRuntimeCommand) {
      if (dragDebugEnabled) {
        logSidebarDragDebug('group-drag:runtime-block-preview:runtime-command-null', {
          hasPreparedScene,
          next,
          preparedCommand: Boolean(preparedCommand),
        })
      }
      recordSidebarDragPerformanceCounter('structuralFallbacks')
      clearSidebarRuntimeReorderPreview()
      return false
    }
    const runtimeCommand = omitFooterRuntimeTransform(rawRuntimeCommand, normalTabsScrolledUnderFooter)

    if (dragDebugEnabled) {
      const missingRowKeys = [...runtimeCommand.transforms.keys()]
        .filter((rowKey) => !sidebarRowElementRefs.current.has(rowKey))
        .slice(0, 40)
      logSidebarDragDebug('group-drag:runtime-block-preview:apply', {
        groupBackgroundHeights: [...runtimeCommand.groupBackgroundHeights.entries()].slice(0, 20),
        footerTransformSuppressed:
          normalTabsScrolledUnderFooter && rawRuntimeCommand.transforms.has(SIDEBAR_FOOTER_RUNTIME_ROW_KEY),
        hasPreparedScene,
        missingRowKeys,
        next,
        preparedCommand: Boolean(preparedCommand),
        targetLayout: runtimeCommand.targetLayout,
        transformCount: runtimeCommand.transforms.size,
        transformKeys: [...runtimeCommand.transforms.keys()].slice(0, 40),
      })
    }
    recordSidebarDragPerformanceCounter('runtimeProjectionFrames')
    sidebarRuntimeTransformFrameRef.current = applySidebarRuntimeTransformCommandFrame(
      runtimeCommand,
      sidebarRowElementRefs.current,
      sidebarRuntimeTransformFrameRef.current,
    )
    return true
  }, [
    cancelSidebarRuntimeReorderPreviewSettle,
    clearSidebarRuntimeReorderPreview,
    computeSidebarRuntimeRowTransformProjection,
    normalTabsScrolledUnderFooter,
    sidebarRowElementRefs,
  ])

  useEffect(() => {
    const sidebarItemElements = sidebarItemElementRefs.current
    const pinnedSectionElement = pinnedSectionElementRef.current
    return () => {
      cancelSidebarRuntimeReorderPreviewSettle()
      clearSidebarPinnedRuntimeTransformCommandFrame(
        sidebarItemElements,
        sidebarPinnedRuntimeTransformFrameRef.current,
        pinnedSectionElement,
      )
    }
  }, [cancelSidebarRuntimeReorderPreviewSettle, sidebarItemElementRefs])

  const pinnedSectionRefs = useMemo(() => ({
    setSidebarItemElementRef,
    setSidebarSlotElementRef,
    setTabElementRef,
  }), [
    setSidebarItemElementRef,
    setSidebarSlotElementRef,
    setTabElementRef,
  ])
  const {
    setPinnedSectionElement,
    setPinnedGroupsSectionElement,
    readPinnedDropZoneClientRect,
    readPinnedGroupDropZoneClientRect,
    readPinnedBoundaryClientRect,
    readPinnedDropGeometryClientRects,
    readPinnedPreviewTargetScreenRect,
    readPinnedPreviewLayout,
    readPinnedPreviewTargetTable,
    readPinnedDropInsertionIndex,
  } = useSidebarPinnedSectionLayout({
    pinnedTabSlotEntriesLength: pinnedTabSlotEntries.length,
    shouldCollapseSinglePinnedDragOut,
    pinnedGroupRowsLength: pinnedGroupRows.length,
    stripRef,
  })
  const setPinnedSectionElementWithRuntime = useCallback((element: HTMLDivElement | null) => {
    pinnedSectionElementRef.current = element
    setPinnedSectionElement(element)
  }, [setPinnedSectionElement])
  const updateSidebarPinnedRuntimePreview = useCallback((next: SidebarPinnedRuntimePreviewState | null) => {
    const dragDebugEnabled = isSidebarDragDebugEnabled()
    if (!next) {
      if (dragDebugEnabled) {
        logSidebarDragDebug('pinned-drag:runtime-preview:clear', {
          activeTransformCount: sidebarPinnedRuntimeTransformFrameRef.current.size,
          activeTransformKeys: [...sidebarPinnedRuntimeTransformFrameRef.current.keys()].slice(0, 40),
        })
      }
      clearSidebarPinnedRuntimePreview()
      recordSidebarDragPerformanceCounter('runtimeProjectionFrames')
      return true
    }

    cancelSidebarRuntimeReorderPreviewSettle()
    const currentTable = readPinnedPreviewTargetTable(true)
    const previewTable = readPinnedPreviewTargetTable(next.sourcePinned)
    const runtimeCommand = buildSidebarPinnedRuntimeTransformCommand({
      currentTable,
      entries: pinnedTabSlotEntries,
      preview: next,
      previewTable,
    })
    if (!runtimeCommand) {
      markSidebarDragFrameBenchmarkRuntimeMiss({
        sourcePinned: next.sourcePinned,
        targetIndex: next.targetIndex,
      })
      if (dragDebugEnabled) {
        logSidebarDragDebug('pinned-drag:runtime-preview:miss', {
          currentTable: currentTable
            ? {
                columns: currentTable.columns,
                nextPinnedCount: currentTable.nextPinnedCount,
                rowCount: currentTable.rowCount,
                sourcePinned: currentTable.sourcePinned,
                targets: currentTable.targets.map((target) => target.index),
              }
            : null,
          entryCount: pinnedTabSlotEntries.length,
          next,
          previewTable: previewTable
            ? {
                columns: previewTable.columns,
                nextPinnedCount: previewTable.nextPinnedCount,
                rowCount: previewTable.rowCount,
                sourcePinned: previewTable.sourcePinned,
                targets: previewTable.targets.map((target) => target.index),
              }
            : null,
        })
      }
      recordSidebarDragPerformanceCounter('targetTableMisses')
      recordSidebarDragPerformanceCounter('structuralFallbacks')
      clearSidebarPinnedRuntimePreview()
      return false
    }

    if (dragDebugEnabled) {
      logSidebarDragDebug('pinned-drag:runtime-preview:apply', {
        entryCount: pinnedTabSlotEntries.length,
        next,
        sectionMarginBottomPx: runtimeCommand.sectionMarginBottomPx,
        sectionMinHeightPx: runtimeCommand.sectionMinHeightPx,
        transformCount: runtimeCommand.transforms.size,
        transformKeys: [...runtimeCommand.transforms.keys()].slice(0, 40),
      })
    }
    recordSidebarDragPerformanceCounter('targetTableHits')
    recordSidebarDragPerformanceCounter('runtimeProjectionFrames')
    sidebarPinnedRuntimeTransformFrameRef.current = applySidebarPinnedRuntimeTransformCommandFrame(
      runtimeCommand,
      sidebarItemElementRefs.current,
      sidebarPinnedRuntimeTransformFrameRef.current,
      pinnedSectionElementRef.current,
    )
    markSidebarDragFrameBenchmarkVisualWrite({
      path: 'pinned-runtime',
      targetIndex: next.targetIndex,
    })
    return true
  }, [
    cancelSidebarRuntimeReorderPreviewSettle,
    clearSidebarPinnedRuntimePreview,
    pinnedTabSlotEntries,
    readPinnedPreviewTargetTable,
    sidebarItemElementRefs,
  ])
  const setFooterElement = useCallback((element: HTMLDivElement | null) => {
    footerRef.current = element
    if (element) {
      if (footerMeasuredMotionSuppressedRef.current) {
        element.dataset.sidebarMeasuredMotionSuppressed = 'true'
      } else {
        delete element.dataset.sidebarMeasuredMotionSuppressed
      }
      sidebarRowElementRefs.current.set(SIDEBAR_FOOTER_RUNTIME_ROW_KEY, element)
    } else {
      sidebarRowElementRefs.current.delete(SIDEBAR_FOOTER_RUNTIME_ROW_KEY)
    }
  }, [sidebarRowElementRefs])
  const setProjectsTabsBoundaryElement = useCallback((element: HTMLLIElement | null) => {
    if (element) {
      sidebarRowElementRefs.current.set(PROJECTS_TABS_BOUNDARY_RUNTIME_ROW_KEY, element)
    } else {
      sidebarRowElementRefs.current.delete(PROJECTS_TABS_BOUNDARY_RUNTIME_ROW_KEY)
    }
  }, [sidebarRowElementRefs])
  const setTabsHeaderElement = useCallback((element: HTMLLIElement | null) => {
    if (element) {
      sidebarRowElementRefs.current.set(TABS_HEADER_RUNTIME_ROW_KEY, element)
    } else {
      sidebarRowElementRefs.current.delete(TABS_HEADER_RUNTIME_ROW_KEY)
    }
  }, [sidebarRowElementRefs])
  const previousPinnedGroupsDividerDebugRef = useRef<{
    bottom: number | null
    previewMode: string
    totalHeight: number
  } | null>(null)
  const pinnedGroupsDividerSignature = renderedPinnedGroupRows
    .map((row) => `${row.motionKey}:${row.layout.top}:${row.layout.height}`)
    .join('|')
  const pinnedGroupsPreviewMode =
    pinnedGroupDragPreviewGroupId !== null
      ? 'pin'
      : normalGroupDragPreviewGroupId !== null
        ? 'unpin'
        : pinnedGroupReorderPreview !== null
          ? 'pinned-reorder'
          : 'none'
  const groupDragPreviewFloating =
    pinnedGroupDragPreviewGroupId !== null ||
    normalGroupDragPreviewGroupId !== null
  const shouldRenderPinnedGroupsSection = true
  const pinnedGroupsRowsHeight = renderedPinnedGroupLayout.totalHeight
  const pinnedGroupsSectionHeight = pinnedGroupsRowsHeight
  const pinnedGroupBaseRowsHeight = pinnedGroupBaseLayout.totalHeight
  const pinnedGroupBaseSectionHeight = pinnedGroupBaseRowsHeight
  // Both preview directions take real space immediately: the section reserves
  // the projected target band in normal layout flow, while FLIP/WAAPI animates
  // the displaced rows visually. Animating the flow height itself leaves one
  // paint where the section is still zero-height and normal rows jump upward.
  // Model-derived section boundary positions for drag hit-testing. The base
  // boundary excludes preview rows (stable while a preview toggles); the
  // current boundary is where the divider visually settles right now. Both
  // are computed from layout model heights, never from mid-transition DOM
  // rects, so preview-driven DOM mutations cannot flip drag decisions.
  const runtimePinnedGroupHeight = pinnedGroupsRuntimeHeightRef.current
  pinnedGroupsModelGeometryRef.current = {
    heightPx: pinnedGroupsSectionHeight,
    rowsLength: projectsSectionEmpty || projectsSectionCollapsed
      ? 1
      : pinnedGroupRows.length,
  }
  const resolvedPinnedGroupGeometry = resolveSidebarPinnedGroupGeometry({
    model: pinnedGroupsModelGeometryRef.current,
    runtimeHeightPx: runtimePinnedGroupHeight,
  })
  pinnedGroupSectionBoundaryModelStateRef.current = {
    baseBoundaryTop: resolveSidebarPinnedGroupBoundaryTop({
      pinnedGroupHeight: pinnedGroupBaseSectionHeight,
      pinnedGroupRowsLength: Math.max(1, pinnedGroupBaseLayout.rows.length),
    }),
    currentBoundaryTop: resolvedPinnedGroupGeometry.boundaryTop,
  }
  const readPinnedGroupSectionBoundaryModelClientYs = useCallback(() => {
    const scrollArea = scrollAreaElementRef.current
    if (!scrollArea) return { baseY: null, currentY: null }
    const scrollAreaRect = scrollArea.getBoundingClientRect()
    const contentTop = scrollAreaRect.top - scrollArea.scrollTop
    const boundaryState = pinnedGroupSectionBoundaryModelStateRef.current
    return {
      baseY: contentTop + boundaryState.baseBoundaryTop,
      currentY: contentTop + boundaryState.currentBoundaryTop,
    }
  }, [])
  const pinnedGroupsSectionRefDebugStateRef = useRef({
    pinnedGroupDragPreviewGroupId: null as string | null,
    pinnedGroupLayoutTotalHeight: 0,
    pinnedGroupReorderPreview: null as PinnedGroupReorderPreview | null,
    pinnedGroupRows: [] as SidebarRenderRows,
    pinnedGroupsSectionVisualHeight: 0,
    pinnedGroupsPreviewMode: 'none',
  })
  pinnedGroupsSectionRefDebugStateRef.current = {
    pinnedGroupDragPreviewGroupId,
    pinnedGroupLayoutTotalHeight: renderedPinnedGroupLayout.totalHeight,
    pinnedGroupReorderPreview,
    pinnedGroupRows: renderedPinnedGroupRows,
    pinnedGroupsSectionVisualHeight: pinnedGroupsSectionHeight,
    pinnedGroupsPreviewMode,
  }
  const holdNormalRowsDuringPinnedTabHandoff = useCallback(() => {
    const token = pinnedTabHandoffHoldTokenRef.current + 1
    pinnedTabHandoffHoldTokenRef.current = token
    setHoldNormalRowsForPinnedTabHandoff(true)
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (pinnedTabHandoffHoldTokenRef.current !== token) return
        setHoldNormalRowsForPinnedTabHandoff(false)
      })
    })
  }, [])
  const setPinnedGroupsSectionRefs = useCallback(
    (element: HTMLUListElement | null) => {
      pinnedGroupsSectionRef.current = element
      setPinnedGroupsSectionElement(element)
      if (!isSidebarDragDebugAlwaysEnabled()) return
      const debugState = pinnedGroupsSectionRefDebugStateRef.current
      logSidebarDragDebugAlways('group-drag:pinned-groups-section:ref', {
        mounted: Boolean(element),
        pinnedGroupDragPreviewGroupId: debugState.pinnedGroupDragPreviewGroupId,
        pinnedGroupLayoutTotalHeight: debugState.pinnedGroupLayoutTotalHeight,
        pinnedGroupReorderPreview: debugState.pinnedGroupReorderPreview,
        pinnedGroupsSectionVisualHeight: debugState.pinnedGroupsSectionVisualHeight,
        pinnedGroupsPreviewMode: debugState.pinnedGroupsPreviewMode,
        pinnedGroupRows: summarizeSidebarDebugRows(debugState.pinnedGroupRows),
        rect: sidebarDebugRect(element),
      })
    },
    [setPinnedGroupsSectionElement],
  )

  useLayoutEffect(() => {
    if (!isSidebarDragDebugEnabled()) return
    const previewGroupId = pinnedGroupDragPreviewGroupId ?? normalGroupDragPreviewGroupId
    if (!previewGroupId) return
    const previewKind = pinnedGroupDragPreviewGroupId ? 'pin' : 'unpin'

    const logGroupPinPreviewDom = (phase: 'layout' | 'raf' | 'second-raf') => {
      const groupHeaderElement = sidebarRowElementRefs.current.get(
        `group-header:${previewGroupId}`,
      )
      const groupHeaderRect = sidebarDebugRect(groupHeaderElement)
      const samplePoint = groupHeaderRect
        ? {
            x: Math.round((groupHeaderRect.left + groupHeaderRect.right) / 2),
            y: Math.round((groupHeaderRect.top + groupHeaderRect.bottom) / 2),
          }
        : null
      const stackAtPreviewCenter = samplePoint
        ? document.elementsFromPoint(samplePoint.x, samplePoint.y)
            .slice(0, 8)
            .map((element) => ({
              className: element.className,
              dataset: element instanceof HTMLElement
                ? {
                    dragState: element.dataset.dragState ?? null,
                    dragging: element.dataset.dragging ?? null,
                    groupPinPreview: element.dataset.groupPinPreview ?? null,
                    groupUnpinPreview: element.dataset.groupUnpinPreview ?? null,
                    groupId: element.dataset.groupId ?? null,
                    normalGroupPreview: element.dataset.normalGroupPreview ?? null,
                    rowKind: element.dataset.rowKind ?? null,
                  }
                : null,
              tagName: element.tagName,
            }))
        : []
      logSidebarDragDebug('group-drag:pin-state-preview:dom', {
        groupHeader: sidebarDebugElementSnapshot(groupHeaderElement),
        groupId: previewGroupId,
        phase,
        pinnedGroupRowsLength: renderedPinnedGroupRows.length,
        pinnedGroupTotalHeight: renderedPinnedGroupLayout.totalHeight,
        pinnedGroupsSection: sidebarDebugElementSnapshot(pinnedGroupsSectionRef.current),
        pinnedSection: sidebarDebugElementSnapshot(pinnedSectionElementRef.current),
        previewKind,
        samplePoint,
        scrollArea: sidebarDebugElementSnapshot(scrollAreaElementRef.current),
        sidebar: sidebarDebugElementSnapshot(scrollAreaElementRef.current?.closest('.tabs-sidebar') as HTMLElement | null),
        stackAtPreviewCenter,
      })
    }

    logGroupPinPreviewDom('layout')
    const rafId = window.requestAnimationFrame(() => {
      logGroupPinPreviewDom('raf')
      window.requestAnimationFrame(() => {
        logGroupPinPreviewDom('second-raf')
      })
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [
    normalGroupDragPreviewGroupId,
    pinnedGroupDragPreviewGroupId,
    renderedPinnedGroupLayout.totalHeight,
    renderedPinnedGroupRows.length,
    sidebarRowElementRefs,
  ])

  useLayoutEffect(() => {
    if (!isSidebarDragDebugAlwaysEnabled()) return
    const previous = previousPinnedGroupsDividerDebugRef.current
    if (pinnedGroupsPreviewMode === 'none' && !previous) return

    const pinnedGroupsSection = pinnedGroupsSectionRef.current
    const pinnedGroupsBoundary = pinnedGroupsBoundaryRef.current
    const layoutSectionRect = sidebarDebugRect(pinnedGroupsSection)
    const layoutBoundaryRect = sidebarDebugRect(pinnedGroupsBoundary)
    const layoutBottom = layoutBoundaryRect?.top ?? layoutSectionRect?.bottom ?? null
    const previousBottom = previous?.bottom ?? null
    const pendingDropTargetsPinnedGroup = Boolean(
      renderPendingGroupDrop?.targetGroupId &&
      pinnedTabGroups.some((group) => group.id === renderPendingGroupDrop.targetGroupId),
    )
    const pinnedGroupsBoundaryLogicalTop =
      pinnedGroupRows.length > 0
        ? SIDEBAR_PINNED_GROUP_SECTION_MARGIN_TOP_PX + pinnedGroupsSectionHeight
        : 0

    const logPinnedGroupsDividerGeometry = (phase: 'layout' | 'raf' | 'second-raf') => {
      const currentSectionRect = sidebarDebugRect(pinnedGroupsSection)
      const currentBoundaryRect = sidebarDebugRect(pinnedGroupsBoundary)
      const currentScrollAreaRect = sidebarDebugRect(scrollAreaElementRef.current)
      const currentBottom = currentBoundaryRect?.top ?? currentSectionRect?.bottom ?? null
      const pinnedGroupsBoundaryLogicalClientY =
        currentScrollAreaRect?.top !== undefined
          ? Math.round((currentScrollAreaRect.top + pinnedGroupsBoundaryLogicalTop) * 100) / 100
          : null
      const dividerDeltaY =
        previousBottom !== null && currentBottom !== null
          ? Math.round((currentBottom - previousBottom) * 100) / 100
          : null
      logSidebarDragDebugAlways('group-drag:pinned-divider:geometry', {
        dividerBottom: currentBottom,
        dividerDeltaY,
        normalGroupDragPreviewGroupId,
        normalList: sidebarDebugElementSnapshot(stripRef.current),
        pendingDropTargetsPinnedGroup,
        phase,
        pinnedGroupDragPreviewGroupId,
        pinnedGroupLayoutTotalHeight: renderedPinnedGroupLayout.totalHeight,
        pinnedGroupReorderPreview,
        pinnedGroupsSectionVisualHeight: pinnedGroupsSectionHeight,
        pinnedGroupsBoundaryLogicalClientY,
        pinnedGroupsBoundaryLogicalTop,
        pinnedGroupsBoundary: sidebarDebugElementSnapshot(pinnedGroupsBoundary),
        pinnedGroupsBoundaryLineStyle: sidebarDebugComputedStyleSnapshot(pinnedGroupsBoundary, '::before'),
        pinnedGroupsPreviewMode,
        pinnedGroupsRows: summarizeSidebarDebugRows(renderedPinnedGroupRows),
        pinnedGroupsSection: sidebarDebugElementSnapshot(pinnedGroupsSection),
        pinnedGroupsSectionComputedStyle: sidebarDebugComputedStyleSnapshot(pinnedGroupsSection),
        previousDividerBottom: previousBottom,
        previousPreviewMode: previous?.previewMode ?? null,
        previousTotalHeight: previous?.totalHeight ?? null,
        renderPendingGroupDrop,
        scrollArea: sidebarDebugElementSnapshot(scrollAreaElementRef.current),
      })
    }

    logPinnedGroupsDividerGeometry('layout')
    previousPinnedGroupsDividerDebugRef.current =
      pinnedGroupsPreviewMode === 'none'
        ? null
        : {
            bottom: layoutBottom,
            previewMode: pinnedGroupsPreviewMode,
            totalHeight: pinnedGroupsSectionHeight,
          }

    let secondRafId: number | null = null
    const rafId = window.requestAnimationFrame(() => {
      logPinnedGroupsDividerGeometry('raf')
      secondRafId = window.requestAnimationFrame(() => {
        logPinnedGroupsDividerGeometry('second-raf')
      })
    })
    return () => {
      window.cancelAnimationFrame(rafId)
      if (secondRafId !== null) window.cancelAnimationFrame(secondRafId)
    }
  }, [
    normalGroupDragPreviewGroupId,
    pinnedGroupDragPreviewGroupId,
    pinnedGroupRows.length,
    renderedPinnedGroupLayout.totalHeight,
    pinnedGroupReorderPreview,
    renderedPinnedGroupRows,
    pinnedGroupsDividerSignature,
    pinnedGroupsSectionHeight,
    pinnedGroupsPreviewMode,
    pinnedTabGroups,
    renderPendingGroupDrop,
    stripRef,
  ])

  useEffect(() => {
    if (!isSidebarDragDebugAlwaysEnabled()) return
    // Stay attached when previewMode returns to 'none' so the exit-direction
    // section transitions (height shrinking back) are logged too.
    const element = pinnedGroupsSectionRef.current
    if (!element) return
    const boundary = pinnedGroupsBoundaryRef.current

    const handleTransitionEvent = (event: TransitionEvent) => {
      if (event.target !== element) return
      logSidebarDragDebugAlways('group-drag:pinned-divider:transition', {
        elapsedTime: event.elapsedTime,
        eventType: event.type,
        normalGroupDragPreviewGroupId,
        pinnedGroupDragPreviewGroupId,
        pinnedGroupLayoutTotalHeight: renderedPinnedGroupLayout.totalHeight,
        pinnedGroupReorderPreview,
        pinnedGroupsBoundary: sidebarDebugElementSnapshot(boundary),
        pinnedGroupsBoundaryLineStyle: sidebarDebugComputedStyleSnapshot(boundary, '::before'),
        pinnedGroupsPreviewMode,
        pinnedGroupsSection: sidebarDebugElementSnapshot(element),
        pinnedGroupsSectionComputedStyle: sidebarDebugComputedStyleSnapshot(element),
        propertyName: event.propertyName,
        pseudoElement: event.pseudoElement || null,
      })
    }

    element.addEventListener('transitionrun', handleTransitionEvent)
    element.addEventListener('transitionend', handleTransitionEvent)
    element.addEventListener('transitioncancel', handleTransitionEvent)
    return () => {
      element.removeEventListener('transitionrun', handleTransitionEvent)
      element.removeEventListener('transitionend', handleTransitionEvent)
      element.removeEventListener('transitioncancel', handleTransitionEvent)
    }
  }, [
    normalGroupDragPreviewGroupId,
    pinnedGroupDragPreviewGroupId,
    renderedPinnedGroupLayout.totalHeight,
    pinnedGroupReorderPreview,
    pinnedGroupsDividerSignature,
    pinnedGroupsPreviewMode,
  ])

  useLayoutEffect(() => {
    if (!isSidebarDragDebugAlwaysEnabled()) return
    const shouldLogPinnedRows =
      sidebarDragVisualActive ||
      pinnedGroupsPreviewMode !== 'none' ||
      renderedPinnedGroupRows.length > 0
    if (!shouldLogPinnedRows) return

    const logPinnedRowsDom = (phase: 'layout' | 'raf' | 'second-raf') => {
      const section = pinnedGroupsSectionRef.current
      const boundary = pinnedGroupsBoundaryRef.current
      const directRows = section
        ? Array.from(section.children).filter((child): child is HTMLElement =>
            child instanceof HTMLElement &&
            child.classList.contains('tabs-sidebar__group-row')
          )
        : []
      const overlay = document.querySelector<HTMLElement>('.tabs-sidebar__group-drag-overlay')
      const overlayRows = overlay
        ? Array.from(overlay.querySelectorAll<HTMLElement>('.tabs-sidebar__group-row'))
        : []
      const rowRefSnapshots = renderedPinnedGroupRows
        .map((row) => {
          const element = sidebarRowElementRefs.current.get(row.renderKey)
          return element
            ? {
                renderKey: row.renderKey,
                snapshot: sidebarDebugRowDomSnapshot(element),
              }
            : {
                renderKey: row.renderKey,
                snapshot: null,
              }
        })

      logSidebarDragDebugAlways('group-drag:pinned-rows:dom', {
        draggingGroupVisual,
        normalGroupDragPreviewGroupId,
        phase,
        pinnedGroupDragPreviewGroupId,
        pinnedGroupLayoutTotalHeight: renderedPinnedGroupLayout.totalHeight,
        pinnedGroupReorderPreview,
        pinnedGroupsPreviewMode,
        pinnedGroupsRows: summarizeSidebarDebugRows(renderedPinnedGroupRows),
        rowRefSnapshots,
        rows: directRows.map(sidebarDebugRowDomSnapshot),
        section: sidebarDebugElementSnapshot(section),
        sectionStyle: sidebarDebugComputedStyleSnapshot(section),
        sectionBoundary: sidebarDebugElementSnapshot(boundary),
        sectionBoundaryLineStyle: sidebarDebugComputedStyleSnapshot(boundary, '::before'),
        overlay: sidebarDebugElementSnapshot(overlay),
        overlayRows: overlayRows.map(sidebarDebugRowDomSnapshot),
      })
    }

    logPinnedRowsDom('layout')
    let secondRafId: number | null = null
    const rafId = window.requestAnimationFrame(() => {
      logPinnedRowsDom('raf')
      secondRafId = window.requestAnimationFrame(() => {
        logPinnedRowsDom('second-raf')
      })
    })
    return () => {
      window.cancelAnimationFrame(rafId)
      if (secondRafId !== null) window.cancelAnimationFrame(secondRafId)
    }
  }, [
    draggingGroupVisual,
    normalGroupDragPreviewGroupId,
    pinnedGroupDragPreviewGroupId,
    renderedPinnedGroupLayout.totalHeight,
    pinnedGroupReorderPreview,
    renderedPinnedGroupRows,
    pinnedGroupsDividerSignature,
    pinnedGroupsPreviewMode,
    sidebarDragVisualActive,
    sidebarRowElementRefs,
  ])

  // Mirror of the pinned-rows DOM logger for the normal list: the unpin
  // direction remounts the dragged group's rows here, and the release commit
  // reveals them here, neither of which the pinned-section logger can see.
  useLayoutEffect(() => {
    if (!isSidebarDragDebugAlwaysEnabled()) return
    const shouldLogNormalRows =
      sidebarDragVisualActive ||
      normalGroupDragPreviewGroupId !== null ||
      pinnedGroupDragPreviewGroupId !== null
    if (!shouldLogNormalRows) return

    const logNormalRowsDom = (phase: 'layout' | 'raf' | 'second-raf') => {
      const list = stripRef.current
      const directRows = list
        ? Array.from(list.children)
            .filter((child): child is HTMLElement => child instanceof HTMLElement)
            .slice(0, 10)
        : []
      const overlay = document.querySelector<HTMLElement>('.tabs-sidebar__group-drag-overlay')
      logSidebarDragDebugAlways('group-drag:normal-rows:dom', {
        draggingGroupVisual,
        list: sidebarDebugElementSnapshot(list),
        normalGroupDragPreviewGroupId,
        overlay: sidebarDebugElementSnapshot(overlay),
        phase,
        pinnedGroupDragPreviewGroupId,
        pinnedGroupsPreviewMode,
        rows: directRows.map(sidebarDebugRowDomSnapshot),
        sidebarDragVisualActive,
      })
    }

    logNormalRowsDom('layout')
    let secondRafId: number | null = null
    const rafId = window.requestAnimationFrame(() => {
      logNormalRowsDom('raf')
      secondRafId = window.requestAnimationFrame(() => {
        logNormalRowsDom('second-raf')
      })
    })
    return () => {
      window.cancelAnimationFrame(rafId)
      if (secondRafId !== null) window.cancelAnimationFrame(secondRafId)
    }
  }, [
    draggingGroupVisual,
    normalGroupDragPreviewGroupId,
    pinnedGroupDragPreviewGroupId,
    pinnedGroupsPreviewMode,
    renderRows,
    sidebarDragVisualActive,
    stripRef,
  ])

  useEffect(() => {
    if (!isSidebarDragDebugAlwaysEnabled()) return
    if (!sidebarDragVisualActive && pinnedGroupsPreviewMode === 'none') return
    const section = pinnedGroupsSectionRef.current
    if (!section) return

    const handleRowMotionEvent = (event: TransitionEvent | AnimationEvent) => {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      const row = target.closest<HTMLElement>('.tabs-sidebar__group-row')
      if (!row || !section.contains(row)) return

      logSidebarDragDebugAlways('group-drag:pinned-rows:motion-event', {
        animationName: event instanceof AnimationEvent ? event.animationName : null,
        elapsedTime: event.elapsedTime,
        eventType: event.type,
        normalGroupDragPreviewGroupId,
        pinnedGroupDragPreviewGroupId,
        pinnedGroupLayoutTotalHeight: renderedPinnedGroupLayout.totalHeight,
        pinnedGroupReorderPreview,
        pinnedGroupsPreviewMode,
        propertyName: event instanceof TransitionEvent ? event.propertyName : null,
        pseudoElement: event instanceof TransitionEvent ? event.pseudoElement || null : null,
        row: sidebarDebugRowDomSnapshot(row),
        section: sidebarDebugElementSnapshot(section),
      })
    }

    section.addEventListener('transitionrun', handleRowMotionEvent)
    section.addEventListener('transitionend', handleRowMotionEvent)
    section.addEventListener('transitioncancel', handleRowMotionEvent)
    section.addEventListener('animationstart', handleRowMotionEvent)
    section.addEventListener('animationend', handleRowMotionEvent)
    section.addEventListener('animationcancel', handleRowMotionEvent)
    return () => {
      section.removeEventListener('transitionrun', handleRowMotionEvent)
      section.removeEventListener('transitionend', handleRowMotionEvent)
      section.removeEventListener('transitioncancel', handleRowMotionEvent)
      section.removeEventListener('animationstart', handleRowMotionEvent)
      section.removeEventListener('animationend', handleRowMotionEvent)
      section.removeEventListener('animationcancel', handleRowMotionEvent)
    }
  }, [
    normalGroupDragPreviewGroupId,
    pinnedGroupDragPreviewGroupId,
    renderedPinnedGroupLayout.totalHeight,
    pinnedGroupReorderPreview,
    pinnedGroupsPreviewMode,
    sidebarDragVisualActive,
  ])

  // Late-bound view of the active tab drag session (assigned below, after
  // useSidebarTabDragController creates the ref) so the snapshot renderer can
  // narrow split entries to the dragged leaves of a partial-leaf drag.
  const dragSessionForSnapshotRef = useRef<{
    current: { draggedTabIds: readonly number[]; tabId: number } | null
  } | null>(null)
  const createSidebarDragPreviewSnapshot = useCallback(
    (
      tabId: number,
      shape: SidebarTabPreviewShape,
      rect: { height: number; width: number },
    ): Promise<string | undefined> => {
      recordSidebarDragPerformanceCounter('nativeSnapshotGenerations')
      const entry = tabSlotEntriesRef.current.find((candidate: TabSlotEntry) =>
        candidate.leaves.some((leaf) => leaf.tabId === tabId),
      )
      if (!entry) return Promise.resolve(undefined)
      const session = dragSessionForSnapshotRef.current?.current
      const snapshotEntry = session && session.tabId === tabId
        ? narrowSidebarTabSlotEntryToLeaves(entry, session.draggedTabIds, tabById)
        : entry
      return createSidebarTabPreviewDataUrl(snapshotEntry, tabs, {
        activeCellId,
        activeTabId,
        height: rect.height,
        shape,
        width: rect.width,
      })
    },
    [activeCellId, activeTabId, tabById, tabSlotEntriesRef, tabs],
  )

  const {
    groupDragSessionRef,
    handleGroupHeaderPointerDown,
  } = useSidebarGroupDragController({
    getSidebarDragItems,
    onBeforeDragStart: (options) => {
      dragBoundaryLineCacheRef.current.clear()
      setSidebarBlockReorderPreviewState(null)
      refreshSidebarDragGeometry()
      freezeSidebarBlockTargetGeometry()
      prepareSidebarDragTransactionForGesture(options)
    },
    readGroupClientRect,
  })

  const {
    dragSessionRef,
    handleGroupTabPointerDown,
    handlePinnedTabPointerDown,
    handleUngroupedTabPointerDown,
  } = useSidebarTabDragController({
    createSidebarDragPreviewSnapshot: (tabId, shape, rect) =>
      createSidebarDragPreviewSnapshot(tabId, shape, rect),
    normalTabHeight: SIDEBAR_TAB_GEOMETRY.normalHeight,
    onBeforeDragStart: (options) => {
      dragBoundaryLineCacheRef.current.clear()
      setSidebarBlockReorderPreviewState(null)
      refreshSidebarDragGeometry()
      freezeSidebarBlockTargetGeometry()
      prepareSidebarDragTransactionForGesture(options)
    },
    readNormalSidebarSlotScreenRect,
    setActiveTab,
    tabElementRefs,
    tabHoverCard,
    tabs: unpinnedTabs,
  })
  dragSessionForSnapshotRef.current = dragSessionRef

  const sidebarDebugMarkerStateRef = useRef<Record<string, unknown>>({})
  sidebarDebugMarkerStateRef.current = {
    activeTabId,
    dragSourceGroupPlaceholder,
    draggingGroupVisual,
    draggingTabId,
    groupDragSessionRef,
    normalGroupDragPreviewGroupId,
    pendingGroupDrop,
    pinnedDropPreviewIndex,
    pinnedDropTargetActive,
    pinnedGroupDragPreviewGroupId,
    pinnedGroupReorderPreview,
    rendererDragGhost: rendererDragGhostRef.current,
    reorderingTabId,
    sidebarBlockReorderPreviewState,
    tabDragSessionRef: dragSessionRef,
    tornOutGroupId,
    tornOutTabId,
  }
  const sidebarDebugMarkerSequenceRef = useRef(0)

  useEffect(() => {
    if (!isSidebarDragDebugAlwaysEnabled()) return
    let lastMarkerPerformanceMs = Number.NEGATIVE_INFINITY
    const recordObservedIssue = (source: 'global-shortcut' | 'renderer-keydown', mainEvent?: {
      mainReceivedMonotonicNs: string
      mainReceivedWallUnixMs: number
    }) => {
      const now = performance.now()
      if (now - lastMarkerPerformanceMs < 100) return
      lastMarkerPerformanceMs = now
      const state = sidebarDebugMarkerStateRef.current as {
        groupDragSessionRef?: { current: Record<string, unknown> | null }
        tabDragSessionRef?: { current: Record<string, unknown> | null }
      } & Record<string, unknown>
      const tabSession = state.tabDragSessionRef?.current ?? null
      const groupSession = state.groupDragSessionRef?.current ?? null
      const latestScreenPoint = (
        tabSession?.latestScreenPoint ?? groupSession?.latestScreenPoint ?? null
      ) as { x?: number; y?: number } | null
      const pointer = latestScreenPoint &&
        Number.isFinite(latestScreenPoint.x) && Number.isFinite(latestScreenPoint.y)
        ? {
            clientX: Number(latestScreenPoint.x) - window.screenX,
            clientY: Number(latestScreenPoint.y) - window.screenY,
            screenX: Number(latestScreenPoint.x),
            screenY: Number(latestScreenPoint.y),
          }
        : null
      sidebarDebugMarkerSequenceRef.current += 1
      logSidebarDragDebugAlways('user-marker:command-a', {
        activeElement: document.activeElement instanceof HTMLElement
          ? {
              className: document.activeElement.className,
              tagName: document.activeElement.tagName,
            }
          : null,
        boundaryCache: [...dragBoundaryLineCacheRef.current.entries()].slice(0, 80),
        geometryRevision: sidebarCaptureGeometryRevisionRef.current,
        groupDragSession: groupSession,
        mainEvent: mainEvent ?? null,
        markerId: `sidebar-observation-${sidebarDebugMarkerSequenceRef.current}`,
        pointer,
        pointerHitStack: pointer
          ? captureSidebarPointerHitDebugState(pointer.clientX, pointer.clientY)
          : [],
        pinnedLayout: captureSidebarPinnedLayoutDebugState(),
        source,
        state: {
          ...state,
          groupDragSessionRef: undefined,
          tabDragSessionRef: undefined,
        },
        tabDragSession: tabSession,
        tabGroups: sidebarTabGroups.map((group) => ({
          collapsed: group.collapsed,
          groupId: group.id,
          pinned: group.pinned,
          tabIds: group.tabIds,
        })),
        tabOrder: tabs.map((tab) => ({ pinned: tab.pinned, tabId: tab.tabId })),
        transformKeys: {
          normal: [...sidebarRuntimeTransformFrameRef.current.keys()],
          pinned: [...sidebarPinnedRuntimeTransformFrameRef.current.keys()],
        },
        visual: captureSidebarVisualDebugSnapshot(),
      })
    }
    const unsubscribe = window.browserShell.onSidebarDragDebugMarker((event) => {
      recordObservedIssue(event.source, event)
    })
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.type === 'keydown' &&
        event.metaKey &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.shiftKey &&
        !event.repeat &&
        event.code === 'KeyA'
      ) {
        recordObservedIssue('renderer-keydown')
      }
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => {
      unsubscribe()
      window.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [
    dragBoundaryLineCacheRef,
    sidebarPinnedRuntimeTransformFrameRef,
    sidebarRuntimeTransformFrameRef,
    sidebarTabGroups,
    tabs,
  ])

  const readSidebarDropInsertionIndex = useCallback(
    (
      targetOrderIndex: number,
      targetGroup: TabGroupMembershipTarget,
    ): number | null => {
      const rows = preparedSidebarRenderRows.rowsWithoutPhantom
      if (targetGroup) {
        const groupHeaderIndex = preparedSidebarRenderRows.groupHeaderIndexById.get(targetGroup.groupId) ?? -1
        if (groupHeaderIndex < 0) return null

        const targetGroupTabIndex = Math.max(0, Math.floor(targetGroup.tabIndex ?? 0))
        let insertionIndex = groupHeaderIndex + 1
        for (let rowIndex = groupHeaderIndex + 1; rowIndex < rows.length; rowIndex++) {
          const row = rows[rowIndex]
          if (row.kind !== 'group-tab' || row.group.id !== targetGroup.groupId) break
          if (row.groupTabIndex >= targetGroupTabIndex) {
            return rowIndex
          }
          insertionIndex = rowIndex + 1
        }
        return insertionIndex
      }

      let orderIndex = 0
      for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
        const row = rows[rowIndex]
        if (row.kind === 'group-spacer' || row.kind === 'group-empty' || row.kind === 'section-header') continue
        if (row.kind === 'group-header') {
          if (targetOrderIndex <= orderIndex) return rowIndex
          if (row.group.collapsed) {
            orderIndex += row.group.tabIds.length
            if (targetOrderIndex <= orderIndex) return rowIndex + 1
          }
          continue
        }
        if (row.kind === 'group-tab' || row.kind === 'ungrouped-tab') {
          if (targetOrderIndex <= orderIndex) return rowIndex
          orderIndex += Math.max(1, row.entry.leaves.length)
          if (targetOrderIndex <= orderIndex) return rowIndex + 1
        }
      }
      return rows.length
    },
    [preparedSidebarRenderRows],
  )

  const readSidebarInsertionSlotScreenRect = useCallback(
    (
      insertionIndex: number,
      shape: SidebarTabPreviewShape = 'normal',
    ) => {
      const listRect = readSidebarListClientRect()
      if (!listRect) return null

      const rows = preparedSidebarRenderRows.rowsWithoutPhantom
      const clampedInsertionIndex = Math.max(0, Math.min(insertionIndex, rows.length))
      const localTop =
        preparedSidebarRenderRows.insertionTopByIndex[clampedInsertionIndex] ??
        normalRowsListPaddingTopPx
      const grouped = shape === 'grouped'
      const horizontalGeometry = resolveSidebarTabHorizontalGeometry({
        base: 'section',
        baseWidth: listRect.width,
        baseX: listRect.left,
        shape: grouped ? 'grouped' : 'normal',
      })
      const height = grouped
        ? SIDEBAR_TAB_GEOMETRY.groupedHeight
        : SIDEBAR_TAB_GEOMETRY.normalHeight

      return getScreenRect(new DOMRect(
        horizontalGeometry.x,
        listRect.top + localTop,
        horizontalGeometry.width,
        height,
      ))
    },
    [normalRowsListPaddingTopPx, preparedSidebarRenderRows, readSidebarListClientRect],
  )
  const readSidebarRuntimePendingDropTargetScreenRect = useCallback(
    (
      pendingGroupDrop: SidebarPendingGroupDropProjection,
      shape: SidebarTabPreviewShape,
    ) => {
      const targetsPinnedGroup = Boolean(
        pendingGroupDrop.targetGroupId &&
        sidebarTabGroups.some((group) =>
          group.id === pendingGroupDrop.targetGroupId && group.pinned
        ),
      )
      const scene = targetsPinnedGroup
        ? sidebarPinnedGroupDragSceneRef.current
        : sidebarDragSceneRef.current
      if (!scene) return null

      const preparedCommand = resolvePreparedSidebarDragSceneTargetCommand(scene, {
        kind: 'pending-drop',
        pendingGroupDrop,
      })
      const targetLayout = preparedCommand?.runtimeCommand.targetLayout ?? null
      if (!targetLayout) return null

      const listRect = targetsPinnedGroup
        ? pinnedGroupsSectionRef.current?.getBoundingClientRect() ?? null
        : readSidebarListClientRect()
      if (!listRect) return null

      const grouped = shape === 'grouped'
      const horizontalGeometry = resolveSidebarTabHorizontalGeometry({
        base: 'section',
        baseWidth: listRect.width,
        baseX: listRect.left,
        shape: grouped ? 'grouped' : 'normal',
      })

      return getScreenRect(new DOMRect(
        horizontalGeometry.x,
        listRect.top + (targetsPinnedGroup
          ? targetLayout.top
          : alignSidebarLayoutTopToRenderedList(
              targetLayout.top,
              normalRowsListPaddingTopPx,
            )),
        horizontalGeometry.width,
        targetLayout.height,
      ))
    },
    [normalRowsListPaddingTopPx, readSidebarListClientRect, sidebarTabGroups],
  )

  const {
    allowedCollapsedGroupDropRef,
    collapsedGroupDragOpenRef,
    resetCollapsedGroupDragOpenDwell,
  } = useSidebarCollapsedGroupDwell()
  const clearSidebarBlockReorderPreview = useCallback(() => {
    setSidebarBlockReorderPreviewState(null)
  }, [])
  const updateSidebarBlockReorderPreview = useCallback((next: SidebarBlockReorderPreviewState | null) => {
    setSidebarBlockReorderPreviewState(next)
  }, [])

  useSidebarPointerGestureController({
    allowedCollapsedGroupDropRef,
    beginTabGroupTearOutPreview,
    beginTabTearOutLift,
    beginTabTearOutPreview,
    cancelTabTearOutPreview,
    clearSidebarBlockReorderPreview,
    clearSidebarDragScene,
    clearSidebarDragGhostLanding,
    clearSidebarPinnedRuntimePreview,
    clearSidebarRuntimeReorderPreview,
    clearLocalHoverInsertionState,
    clearPendingGroupDrop,
    collapsedGroupDragOpenRef,
    commitPendingGroupDrop,
    commitTabGroupTearOut,
    commitTabTearOut,
    computeSidebarBlockTargetIndex,
    computePinnedGroupPlacementSlot,
    computePinnedGroupSlotDropTarget,
    computeSidebarPlacementSlot,
    computeSidebarSlotDropTarget,
    createSidebarDragPreviewSnapshot,
    dragBoundaryLineCacheRef,
    dragGestureGenerationRef,
    dragSessionRef,
    findCollapsedGroupTitleAtPointer,
    groupDragSessionRef,
    holdNormalRowsForPinnedTabHandoff: holdNormalRowsDuringPinnedTabHandoff,
    pendingGroupDropRef,
    pinnedTabSlotEntriesLength: pinnedTabSlotEntries.length,
    readPinnedGroupDropZoneClientRect,
    readPinnedBoundaryClientRect,
    readPinnedDropGeometryClientRects,
    readPinnedDropInsertionIndex,
    readPinnedDropZoneClientRect,
    readPinnedGroupSectionBoundaryModelClientYs,
    readPinnedPreviewLayout,
    readPinnedPreviewTargetTable,
    readPinnedPreviewTargetScreenRect,
    readRendererDragGhost,
    readSidebarDropInsertionIndex,
    readSidebarInsertionSlotScreenRect,
    readSidebarListClientRect,
    readSidebarRuntimePendingDropTargetScreenRect,
    readDragPreviewTargetScreenRect,
    readDraggedTabSlotScreenRect,
    readGroupedDropSlotScreenRect,
    readGroupClientRect,
    readStableGroupBottomClientY,
    readStableGroupTopClientY,
    rendererDragGhost,
    reorderPinnedTabGroup,
    reorderTabBlock: reorderUnpinnedTabBlock,
    reorderTabGroup: reorderUnpinnedTabGroup,
    resetCollapsedGroupDragOpenDwell,
    returnTabTearOutToDockedReplica,
    scheduleUpdatePreview,
    settleSidebarDragGhostToTarget,
    settleSidebarRuntimeReorderPreviewAfterCommit,
    setActiveTab,
    setDragSourceGroupPlaceholder,
    setDraggingGroupVisual: setDraggingGroupVisualFast,
    setDraggingTabId,
    setNormalGroupDragPreviewGroupId,
    setPinnedDropPreviewIndex,
    setPinnedDropTargetActive,
    setPinnedGroupDragPreviewGroupId,
    setPinnedGroupReorderPreview,
    setTabGroupPinned,
    setTabPinned,
    setRendererDragGhost: setRendererDragGhostFast,
    setReorderingTabId,
    setTornOutGroupId,
    setTornOutTabId,
    suppressNextGroupHeaderClick,
    splitTabWithTab,
    stripRef,
    tabElementRefs,
    tabGroupIdByTabIdRef,
    tabGroups: sidebarTabGroups,
    tabs: unpinnedTabs,
    tabSlotEntriesRef,
    updatePendingGroupDrop,
    updatePendingGroupDropCommitIntent,
    updateSidebarPinnedRuntimePreview,
    updateSidebarRuntimeBlockReorderPreview,
    updateSidebarRuntimeDragProjectionPreview,
    updateSidebarRuntimeReorderPreview,
    updateSidebarBlockReorderPreview,
    updateTabTearOutPreview,
  })

  const {
    handleNewTab,
    rowActions,
  } = useSidebarRowActions({
    activeTabId,
    addTab,
    addTabToGroup,
    addTabToRight,
    addTabToGroupRight: addTabToGroupRightForSidebar,
    beginTabTearOutPreview,
    cancelEditingTabTitle,
    changeEditingTabTitle,
    closeOtherTabs,
    closeTabsOutsideGroup,
    closeTabsToRight,
    closeTabsToRightOfGroup,
    commitEditingTabTitle,
    consumeGroupHeaderClickSuppression,
    commitTabTearOut,
    createGroupWithTab,
    createWorktreeFromProjectGroup,
    deleteWorktreeFromProjectGroup,
    deleteTabGroup,
    dragSessionRef,
    duplicateTab,
    getWebContentsById,
    removeTab,
    renameTab: beginEditingTabTitle,
    renameTabGroup,
    reorderTabBlock,
    reload,
    restoreLastRecentlyClosedEntry,
    separateTabFromSplit,
    moveSplitTab,
    setActiveTab,
    setEditingTabGroupId,
    setTabGroupPinned,
    setTabMuted,
    setTabPinned,
    setHoveredGroupId,
    splitTabWithNewTab,
    stopTabMediaCapture,
    tabs,
    tabGroups: sidebarTabGroups,
    tabById,
    tabHoverCard,
    tabSlots,
    toggleTabGroupCollapsed,
    ungroupTab,
    ungroupTabGroup,
  })

  // Normal rows displaced by the pin preview (between the divider and the
  // dragged group's source slot) must FLIP-animate instead of being held.
  // Keep the flag up for one render after the preview clears too — that is
  // the commit where the rows shift back, so gating on the current value
  // alone would snap them.
  const previousPinnedGroupDragPreviewGroupIdRef = useRef<string | null>(null)
  const pinnedGroupDragPreviewRecentlyActive =
    pinnedGroupDragPreviewGroupId !== null ||
    previousPinnedGroupDragPreviewGroupIdRef.current !== null
  previousPinnedGroupDragPreviewGroupIdRef.current = pinnedGroupDragPreviewGroupId
  // Symmetric latch for the unpin direction: the render where the unpin
  // preview clears is when the section regrows and the list rows shift back.
  const previousNormalGroupDragPreviewGroupIdRef = useRef<string | null>(null)
  const normalGroupDragPreviewRecentlyActive =
    normalGroupDragPreviewGroupId !== null ||
    previousNormalGroupDragPreviewGroupIdRef.current !== null
  previousNormalGroupDragPreviewGroupIdRef.current = normalGroupDragPreviewGroupId
  const groupDragPreviewRecentlyActive =
    pinnedGroupDragPreviewRecentlyActive || normalGroupDragPreviewRecentlyActive
  const effectiveSidebarMotionContext = useMemo(() => ({
    ...sidebarMotionContext,
    animateRowsDuringGroupDrag:
      Boolean(sidebarMotionContext.animateRowsDuringGroupDrag) ||
      groupDragPreviewRecentlyActive,
    containerOffsetSplitGroupId: groupDragPreviewRecentlyActive
      ? pinnedGroupDragPreviewGroupId ??
        normalGroupDragPreviewGroupId ??
        draggingGroupVisual?.groupId ??
        null
      : null,
    holdRowsForPinnedTabHandoff: holdNormalRowsForPinnedTabHandoff,
    suppressMeasuredContainerOffsetY:
      Boolean(sidebarMotionContext.suppressMeasuredContainerOffsetY) ||
      !groupDragPreviewRecentlyActive,
    // The dragged group's rows leave this layout both when a pin preview
    // begins and when an unpin preview clears; in both cases they remount
    // into the pinned section under the same rowKeys (shared element map),
    // so exit fades would hit the freshly remounted elements.
    holdRemovedGroupId: pinnedGroupDragPreviewGroupId ?? draggingGroupVisual?.groupId ?? null,
  }), [
    draggingGroupVisual,
    groupDragPreviewRecentlyActive,
    holdNormalRowsForPinnedTabHandoff,
    normalGroupDragPreviewGroupId,
    pinnedGroupDragPreviewGroupId,
    sidebarMotionContext,
  ])
  // The enabled gate needs the same one-render latch: the render where the
  // pin preview clears is exactly when the displaced rows shift back, and a
  // disabled controller would snap them instead of planning the return moves.
  const normalSidebarMotionEnabled =
    !sidebarMotionSuppressed ||
    groupDragPreviewRecentlyActive
  const pinnedGroupPendingDropActive =
    pinnedGroupMotionContext.activePreviewGroupId !== null &&
    pinnedGroupMotionContext.activePreviewGroupId !== undefined &&
    pinnedGroupMotionContext.pendingPreviewTabId !== null &&
    pinnedGroupMotionContext.pendingPreviewTabId !== undefined
  // Tab drags use the runtime projection as their sole visual owner. Keeping
  // the generic pinned-group FLIP controller live here lets a native snapshot
  // start a second, 200ms animation before the async commit callback resumes,
  // leaving hit testing behind the accepted order. Whole-group previews still
  // retain their one-render latch because they use the structural controller.
  const pinnedGroupSidebarMotionEnabled =
    (!sidebarMotionSuppressed && !sidebarTabDragVisualActive) ||
    groupDragPreviewRecentlyActive
  const effectivePinnedGroupMotionContext = useMemo(() => ({
    ...pinnedGroupMotionContext,
    animateRowsDuringGroupDrag:
      Boolean(pinnedGroupMotionContext.animateRowsDuringGroupDrag) ||
      groupDragPreviewRecentlyActive,
    suppressMeasuredContainerOffsetY:
      !groupDragPreviewRecentlyActive &&
      !pinnedGroupMotionContext.animateRowsDuringGroupDrag &&
      !pinnedGroupMotionContext.draggingGroupId &&
      !pinnedGroupMotionContext.isDraggingGroupVisual,
  }), [groupDragPreviewRecentlyActive, pinnedGroupMotionContext])
  const normalRowsVirtualizationDisabled =
    sidebarDragVisualActive ||
    sidebarMotionSuppressed ||
    sidebarVirtualizationSettleHold ||
    sidebarBlockReorderPreviewState !== null ||
    hoverInsertionState !== null ||
    renderPendingGroupDrop !== null ||
    pinnedDropTargetActive ||
    pinnedDropPreviewIndex !== null ||
    normalGroupDragPreviewGroupId !== null ||
    pinnedGroupDragPreviewGroupId !== null ||
    pinnedGroupReorderPreview !== null ||
    rendererDragGhost !== null ||
    activeEditingTabTitle !== null
  const normalRowsForRender = useMemo(
    () => benchmarkTime(
      'tabsSidebar.projection.normalRowsForRender',
      () => normalRowsVirtualizationDisabled
        ? { rows: renderRows, spacers: null }
        : sidebarVirtualRows(renderRows, normalRowsVirtualWindow, normalRowsListPaddingTopPx),
      {
        renderedRowCount: renderRows.length,
        virtualizationDisabled: normalRowsVirtualizationDisabled,
      },
    ),
    [normalRowsListPaddingTopPx, normalRowsVirtualWindow, normalRowsVirtualizationDisabled, renderRows],
  )

  useLayoutEffect(() => {
    if (!isSidebarDragDebugAlwaysEnabled()) return
    const dragRelatedStateActive =
      sidebarDragVisualActive ||
      sidebarMotionSuppressed ||
      sidebarBlockReorderPreviewState !== null ||
      pinnedGroupReorderPreview !== null ||
      normalGroupDragPreviewGroupId !== null ||
      pinnedGroupDragPreviewGroupId !== null
    if (dragRelatedStateActive) {
      sidebarLayoutDebugFrameBudgetRef.current = 8
    } else if (sidebarLayoutDebugFrameBudgetRef.current > 0) {
      sidebarLayoutDebugFrameBudgetRef.current -= 1
    } else {
      return
    }

    const rowRefKeys = [...sidebarRowElementRefs.current.keys()]
      .filter((key) => (
        key !== SIDEBAR_FOOTER_RUNTIME_ROW_KEY &&
        key !== PROJECTS_TABS_BOUNDARY_RUNTIME_ROW_KEY &&
        key !== TABS_HEADER_RUNTIME_ROW_KEY
      ))
      .sort()
    const expectedRowKeys = [...renderRows, ...renderedPinnedGroupRows].map((row) => row.renderKey)
    const missingRowRefs = expectedRowKeys
      .filter((rowKey) => !sidebarRowElementRefs.current.has(rowKey))
      .slice(0, 40)
    const extraRowRefs = rowRefKeys
      .filter((rowKey) => !expectedRowKeys.includes(rowKey))
      .slice(0, 40)
    const runtimeTransformKeys = [...sidebarRuntimeTransformFrameRef.current.keys()].sort()
    const pinnedRuntimeTransformKeys = [...sidebarPinnedRuntimeTransformFrameRef.current.keys()].sort()
    const signature = JSON.stringify({
      draggingGroupVisual,
      draggingTabId,
      expectedRowKeys,
      missingRowRefs,
      normalGroupDragPreviewGroupId,
      pinnedGroupDragPreviewGroupId,
      pinnedGroupReorderPreview,
      pinnedGroupPendingDropActive,
      pinnedRuntimeTransformKeys,
      renderPendingGroupDrop,
      reorderingTabId,
      rowRefKeys,
      runtimeTransformKeys,
      sidebarBlockReorderPreviewState,
      sidebarDragVisualActive,
      sidebarMotionSuppressed,
      tornOutGroupId,
      tornOutTabId,
    })
    if (signature === sidebarLayoutDebugSignatureRef.current) return
    sidebarLayoutDebugSignatureRef.current = signature

    logSidebarDragDebugAlways('sidebar:layout-debug-snapshot', {
      activeTabId,
      dragRelatedStateActive,
      draggingGroupVisual,
      draggingTabId,
      extraRowRefs,
      missingRowRefs,
      normalGroupDragPreviewGroupId,
      normalRows: summarizeSidebarDebugRows(renderRows),
      normalSidebarMotionEnabled,
      pinnedGroupSidebarMotionEnabled,
      pinnedGroupDragPreviewGroupId,
      pinnedGroupPendingDropActive,
      pinnedGroupReorderPreview,
      pinnedGroups: summarizeSidebarDebugGroups(visualPinnedTabGroups),
      pinnedRows: summarizeSidebarDebugRows(renderedPinnedGroupRows),
      pinnedRuntimeTransformCount: pinnedRuntimeTransformKeys.length,
      pinnedRuntimeTransformKeys: pinnedRuntimeTransformKeys.slice(0, 40),
      renderPendingGroupDrop,
      reorderingTabId,
      rowRefCount: rowRefKeys.length,
      rowRefKeys: rowRefKeys.slice(0, 80),
      runtimeTransformCount: runtimeTransformKeys.length,
      runtimeTransformKeys: runtimeTransformKeys.slice(0, 40),
      sidebarBlockReorderPreviewState,
      sidebarDragVisualActive,
      sidebarMotionSuppressed,
      tabGroups: summarizeSidebarDebugGroups(sidebarTabGroups),
      tabOrder: tabs.map((tab) => ({
        pinned: tab.pinned,
        tabId: tab.tabId,
      })),
      tornOutGroupId,
      tornOutTabId,
    })
  }, [
    activeTabId,
    draggingGroupVisual,
    draggingTabId,
    normalGroupDragPreviewGroupId,
    normalSidebarMotionEnabled,
    pinnedGroupDragPreviewGroupId,
    pinnedGroupReorderPreview,
    pinnedGroupPendingDropActive,
    renderedPinnedGroupRows,
    pinnedGroupSidebarMotionEnabled,
    renderPendingGroupDrop,
    renderRows,
    reorderingTabId,
    sidebarBlockReorderPreviewState,
    sidebarDragVisualActive,
    sidebarMotionSuppressed,
    sidebarRowElementRefs,
    sidebarTabGroups,
    tabs,
    tornOutGroupId,
    tornOutTabId,
    visualPinnedTabGroups,
  ])

  useSidebarMotionController({
    containerRef: stripRef,
    context: effectiveSidebarMotionContext,
    // Row FLIP animations only have to yield when the rows are actually
    // windowed (spacers present): the controller cannot plan moves across
    // rows that unmount into spacers. Drag/preview states force
    // virtualization off, so `spacers === null` also keeps the controller
    // live through the one-render latch above.
    enabled: normalSidebarMotionEnabled && normalRowsForRender.spacers === null,
    layout: sidebarLayout,
    rowElementsRef: sidebarRowElementRefs,
  })
  useSidebarMotionController({
    containerRef: pinnedGroupsSectionRef,
    context: effectivePinnedGroupMotionContext,
    enabled: pinnedGroupSidebarMotionEnabled,
    layout: renderedPinnedGroupLayout,
    rowElementsRef: sidebarRowElementRefs,
  })
  useSidebarRowTransformProjection({
    projection: sidebarRowTransformProjection,
    rowElementsRef: sidebarRowElementRefs,
  })
  useSidebarMeasuredVerticalMotion({
    elementRef: footerRef,
    enabled: !sidebarMotionSuppressed && !normalTabsScrolledUnderFooter,
    motionKey: SIDEBAR_FOOTER_RUNTIME_ROW_KEY,
    preserveRuntimeProjectionTransform: true,
    resetBaselineWhenDisabled: true,
  })
  // Stable identity across pointer-move frames: the ghost entry reference
  // only changes when the dragged block itself changes.
  const rendererDragGhostEntry = rendererDragGhost?.entry ?? null
  const draggedLeafTabIds = useMemo(
    () => rendererDragGhostEntry
      ? new Set(rendererDragGhostEntry.leaves.map((leaf) => leaf.tabId))
      : null,
    [rendererDragGhostEntry],
  )
  const {
    isTabDragInProgress,
    sidebarRowActions,
    sidebarRowDragHandlers,
    sidebarRowRefs,
    sidebarRowState,
  } = useSidebarRowProps({
    activeCellId,
    activeTabId,
    agentClaimedGroupIds,
    agentClaimedTabIds,
    draggedLeafTabIds,
    draggingGroupVisual,
    draggingTabId,
    editingTabGroupId,
    editingTabTitle: activeEditingTabTitle,
    groupHeaderPointerDown: handleGroupHeaderPointerDown,
    groupTabPointerDown: handleGroupTabPointerDown,
    hoveredGroupId,
    normalGroupDragPreviewGroupId,
    pendingGroupDrop: renderPendingGroupDrop,
    phantomGhostRef,
    phantomSlotRef,
    popoverPreviewTabId,
    reorderingTabId,
    rowActions,
    tabSwitcherHighlightedTabId,
    setSidebarItemElementRef,
    setSidebarRowElementRef,
    setSidebarSlotElementRef,
    setTabElementRef,
    tabById,
    tornOutGroupId,
    tornOutTabId,
    ungroupedTabPointerDown: handleUngroupedTabPointerDown,
  })
  const pinnedGroupRowDragHandlers = useMemo<typeof sidebarRowDragHandlers>(() => ({
    ...sidebarRowDragHandlers,
    groupHeaderPointerDown: (event, group) => {
      event.stopPropagation()
      logSidebarDragDebug('group-drag:pinned-header:pointerdown:forward', {
        groupId: group.id,
        groupPinned: group.pinned ?? false,
        pointer: {
          clientX: event.clientX,
          clientY: event.clientY,
          pointerId: event.pointerId,
        },
        targetClassName: (event.target as HTMLElement | null)?.className ?? null,
        targetTagName: (event.target as HTMLElement | null)?.tagName ?? null,
      })
      sidebarRowDragHandlers.groupHeaderPointerDown(event, group)
    },
  }), [sidebarRowDragHandlers])
  const { onPointerDown: handleSidebarWindowDragPointerDown } = useDragOrClick({
    onClick: () => {
      // Empty-space click on the sidebar is a no-op.
    },
    onDragStart: ({ screenX, screenY }) => {
      void window.browserShell.beginWindowDrag({ screenX, screenY })
    },
  })
  const handleSidebarPointerDown = useCallback((event: PointerEvent<HTMLElement>) => {
    if (!shouldStartSidebarWindowDrag(event)) return
    handleSidebarWindowDragPointerDown(event)
  }, [handleSidebarWindowDragPointerDown])
  const handleSidebarContextMenu = useCallback(async (event: ReactMouseEvent<HTMLElement>) => {
    if (event.defaultPrevented) return
    const target = event.target as HTMLElement | null
    if (target?.closest('button, input, textarea, [contenteditable="true"]')) return
    event.preventDefault()
    event.stopPropagation()
    const point = getScreenPointFromMouse(event)
    const result = await window.browserShell.showTabContextMenu({
      context: 'sidebar-background',
      canReopenClosedEntry: await hasRecentlyClosedEntry(),
      screenX: point.x,
      screenY: point.y,
    })
    if (result.action === 'new-tab') {
      void addTab()
    } else if (result.action === 'reopen-closed-tab') {
      void restoreLastRecentlyClosedEntry()
    } else if (result.action === 'new-group') {
      void addTab().then((tabId) => {
        if (tabId !== null) createGroupWithTab(tabId)
      })
    } else if (result.action === 'enter-focus-mode') {
      onEnterFocusMode?.()
    }
  }, [
    addTab,
    createGroupWithTab,
    hasRecentlyClosedEntry,
    onEnterFocusMode,
    restoreLastRecentlyClosedEntry,
  ])
  const pinnedGroupsSectionStyle = useMemo<SidebarStyle | undefined>(
    () => {
      if (!shouldRenderPinnedGroupsSection) return undefined
      return {
        [SIDEBAR_PINNED_GROUP_MODEL_HEIGHT_PROPERTY]: `${pinnedGroupsSectionHeight}px`,
        '--tabs-sidebar-projects-empty-height': `${PROJECTS_EMPTY_ROW_HEIGHT_PX}px`,
      }
    },
    [
      pinnedGroupsSectionHeight,
      shouldRenderPinnedGroupsSection,
    ],
  )
  const pendingDropTargetsPinnedGroup = Boolean(
    renderPendingGroupDrop?.targetGroupId &&
    pinnedTabGroups.some((group) => group.id === renderPendingGroupDrop.targetGroupId),
  )
  const sidebarSections = useMemo(() => buildSidebarSectionsModel({
    groupDragPreviewActive: groupDragPreviewFloating,
    normalRowsLength: renderRows.length,
    pendingDropTargetsPinnedGroup,
    pinnedGroupEmptyStateVisible:
      projectsSectionEmpty || (projectsSectionCollapsed && pinnedGroupRows.length === 0),
    pinnedGroupHeight: pinnedGroupsRowsHeight,
    pinnedGroupCollapsed: false,
    pinnedGroupRowsLength: pinnedGroupRows.length,
    pinnedGroupSectionMounted: shouldRenderPinnedGroupsSection,
  }), [
    groupDragPreviewFloating,
    pendingDropTargetsPinnedGroup,
    pinnedGroupRows.length,
    pinnedGroupsRowsHeight,
    projectsSectionCollapsed,
    projectsSectionEmpty,
    renderRows.length,
    shouldRenderPinnedGroupsSection,
  ])
  useSidebarLogicalVerticalMotion({
    elementRef: pinnedGroupsBoundaryRef,
    motionKey: sidebarSections.pinnedGroupBoundary.motionKey,
    top: sidebarSections.pinnedGroupBoundary.top,
  })
  const scrollAreaStyle = useMemo<CSSProperties | undefined>(
    () => groupDragPreviewFloating
      ? {
          overflow: 'visible',
          position: 'relative',
          zIndex: 20,
        }
      : undefined,
    [groupDragPreviewFloating],
  )
  const handleAddProject = useCallback(() => {
    if (addingProject) return
    setAddingProject(true)
    void window.browserShell.pickAgentProjectDirectory()
      .then(async (result) => {
        if (!result.success || !result.path) return
        const normalizedPath = result.path.replace(/[\\/]+$/, '')
        const projectLabel = normalizedPath.split(/[\\/]/).pop() || result.path
        const tabId = await addTab(NEWTAB_URL)
        if (tabId === null) return
        attachProjectToBrowserTabAndGroup(tabId, result.path, projectLabel, {
          workspaceKind: 'project',
        })
      })
      .catch((error: unknown) => {
        console.warn('[browser-shell] failed to add sidebar project:', error)
      })
      .finally(() => {
        setAddingProject(false)
      })
  }, [addTab, addingProject, attachProjectToBrowserTabAndGroup])

  return (
    <TabsSidebarVisibility
        sidebarRef={sidebarCaptureElementRef}
        className="tabs-sidebar"
        data-capture-target="tab-sidebar"
        data-group-pin-preview={pinnedGroupDragPreviewGroupId !== null ? 'true' : 'false'}
        data-group-preview-flow-immediate={groupDragPreviewRecentlyActive ? 'true' : 'false'}
        data-group-unpin-preview={normalGroupDragPreviewGroupId !== null ? 'true' : 'false'}
        data-normal-rows-virtualized={normalRowsForRender.spacers ? 'true' : 'false'}
        data-normal-tabs-scrolled={normalTabsScrolledUnderPinned ? 'true' : 'false'}
        data-normal-tabs-scrolled-under-footer={normalTabsScrolledUnderFooter ? 'true' : 'false'}
        data-resizing={isResizingSidebar ? 'true' : 'false'}
        data-tab-ghost-landing={sidebarDragGhostLandingActive ? 'true' : 'false'}
      data-tab-dragging={sidebarMotionSuppressed ? 'true' : 'false'}
      onContextMenu={handleSidebarContextMenu}
      onPointerDown={handleSidebarPointerDown}
      style={{
        '--tabs-sidebar-expanded-width': `${sidebarWidth}px`,
        '--tabs-sidebar-width': `${sidebarWidth}px`,
      } as SidebarStyle}
    >
      <TabsSidebarHeader
        activeTabId={activeTabId}
        onAddTab={addTab}
        onPopoverPreviewTab={setPopoverPreviewTabId}
        onRestoreRecentlyClosedEntry={restoreRecentlyClosedEntry}
        onSelectTab={setActiveTab}
        sidebarWidth={sidebarWidth}
        tabs={tabs}
      />

      <TabsSidebarPinnedSection
        activeCellId={activeCellId}
        activeTabId={activeTabId}
        actions={sidebarRowActions}
        collapseSingleDraggedOut={shouldCollapseSinglePinnedDragOut}
        draggedOutTabId={draggedOutPinnedTabId}
        draggingTabId={draggingTabId}
        isDropTargetActive={pinnedDropTargetActive}
        isTabDragInProgress={isTabDragInProgress}
        onPinnedDragSettledLayout={clearSidebarPinnedRuntimePreview}
        onPinnedTabPointerDown={handlePinnedTabPointerDown}
        pinnedEntries={pinnedTabSlotEntries}
        agentClaimedTabIds={agentClaimedTabIds}
        popoverPreviewTabId={popoverPreviewTabId}
        previewInsertionIndex={pinnedDropPreviewIndex}
        refs={pinnedSectionRefs}
        reorderingTabId={reorderingTabId}
        sectionRef={setPinnedSectionElementWithRuntime}
        tabSwitcherHighlightedTabId={tabSwitcherHighlightedTabId}
        tabById={tabById}
        tornOutTabId={tornOutTabId}
      />

      <TabsSidebarProjectsHeader
        addingProject={addingProject}
        collapsed={projectsSectionCollapsed}
        onAddProject={handleAddProject}
        onToggleCollapsed={toggleProjectsSectionCollapsed}
      />

      <div
        ref={setScrollAreaElement}
        className="tabs-sidebar__scroll-area"
        onScroll={handleSidebarScroll}
        style={scrollAreaStyle}
      >
        {shouldRenderPinnedGroupsSection ? (
          <ul
            ref={setPinnedGroupsSectionRefs}
            aria-label={sidebarSections.pinnedTabGroups.title ?? undefined}
            className="tabs-sidebar__pinned-groups-section"
            data-collapsed={sidebarSections.pinnedTabGroups.collapsed ? 'true' : 'false'}
            data-empty={sidebarSections.pinnedTabGroups.empty ? 'true' : 'false'}
            data-section-id={sidebarSections.pinnedTabGroups.id}
            data-title-visible={sidebarSections.pinnedTabGroups.titleVisible ? 'true' : 'false'}
            style={pinnedGroupsSectionStyle}
          >
            {projectsSectionCollapsed ? null : projectsSectionEmpty ? (
              <li className="tabs-sidebar__projects-empty-row">
                <button
                  type="button"
                  className="tabs-sidebar__projects-empty-add"
                  aria-label="Add a project"
                  aria-busy={addingProject ? true : undefined}
                  disabled={addingProject}
                  onClick={handleAddProject}
                >
                  <img className="tabs-sidebar__projects-empty-icon" src={projectFolderIconDataUri()} width={28} height={28} alt="" draggable={false} />
                  <span className="tabs-sidebar__projects-empty-title">Add a project</span>
                </button>
              </li>
            ) : (
              <TabsSidebarRows
                actions={sidebarRowActions}
                dragHandlers={pinnedGroupRowDragHandlers}
                hoverInsertionState={null}
                hoverPhantomSlotHeight={hoverPhantomSlotHeight}
                onCreateWorktreeInSection={createWorktreeFromProjectSection}
                onShowSectionMenu={showProjectSectionMenu}
                onToggleSectionCollapsed={toggleSidebarSectionCollapsed}
                refs={sidebarRowRefs}
                renderRows={renderedProjectPinnedGroupRows}
                state={sidebarRowState}
              />
            )}
            <li
              ref={setProjectsTabsBoundaryElement}
              className="tabs-sidebar__projects-pinned-groups-boundary"
              data-projects-collapsed={projectsSectionCollapsed ? 'true' : 'false'}
              aria-hidden="true"
            />
            <TabsSidebarTabsHeader
              clearDisabled={clearingTabs || clearableTabsSectionTabIds.length === 0}
              clearingTabs={clearingTabs}
              headerRef={setTabsHeaderElement}
              onClear={handleClearTabs}
            />
            <TabsSidebarRows
              actions={sidebarRowActions}
              dragHandlers={pinnedGroupRowDragHandlers}
              hoverInsertionState={null}
              hoverPhantomSlotHeight={hoverPhantomSlotHeight}
              onCreateWorktreeInSection={createWorktreeFromProjectSection}
              onShowSectionMenu={showProjectSectionMenu}
              onToggleSectionCollapsed={toggleSidebarSectionCollapsed}
              refs={sidebarRowRefs}
              renderRows={renderedOrdinaryPinnedGroupRows}
              state={sidebarRowState}
            />
          </ul>
        ) : null}

        <TabsSidebarSectionBoundary
          boundary={sidebarSections.pinnedGroupBoundary}
          boundaryRef={pinnedGroupsBoundaryRef}
          lineVisible={renderedOrdinaryPinnedGroupRows.length > 0}
        />

        <ul ref={stripRef} className="tabs-sidebar__list">
          <TabsSidebarRows
            actions={sidebarRowActions}
            dragHandlers={sidebarRowDragHandlers}
            hoverInsertionState={hoverInsertionState}
            hoverPhantomSlotHeight={hoverPhantomSlotHeight}
            onCreateWorktreeInSection={createWorktreeFromProjectSection}
            onShowSectionMenu={showProjectSectionMenu}
            onToggleSectionCollapsed={toggleSidebarSectionCollapsed}
            refs={sidebarRowRefs}
            renderRows={normalRowsForRender.rows}
            state={sidebarRowState}
            virtualSpacers={normalRowsForRender.spacers}
          />
        </ul>

        {normalTabsScrolledUnderFooter ? null : (
          <TabsSidebarFooter footerRef={setFooterElement} onNewTab={handleNewTab} />
        )}
      </div>

      {normalTabsScrolledUnderFooter ? (
        <TabsSidebarFooter footerRef={setFooterElement} onNewTab={handleNewTab} />
      ) : null}

      <TabsSidebarDragGhost
        activeCellId={activeCellId}
        activeTabId={activeTabId}
        dragGhostElementRef={rendererDragGhostElementRef}
        dragGhost={rendererDragGhost}
        tabById={tabById}
      />

      <TabsSidebarResizeHandle
        onResizePointerDown={handleResizePointerDown}
        onResetWidth={setSidebarWidth}
        sidebarMinimumWidth={sidebarMinimumWidth}
        sidebarWidth={sidebarWidth}
      />
    </TabsSidebarVisibility>
  )
}

const MemoizedTabsSidebar = memo(TabsSidebarComponent)

export function TabsSidebar({ collapsed = false, onEnterFocusMode, sidebarOnRight }: TabsSidebarProps = {}) {
  return (
    <TabsSidebarVisibilityContext.Provider value={collapsed}>
      <MemoizedTabsSidebar sidebarOnRight={sidebarOnRight} onEnterFocusMode={onEnterFocusMode} />
    </TabsSidebarVisibilityContext.Provider>
  )
}
