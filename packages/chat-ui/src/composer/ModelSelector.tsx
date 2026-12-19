'use client'

import * as React from 'react'
import { createPortal } from 'react-dom'
import { Brain, Check, ChevronDown, ChevronRight, Star, Zap } from 'lucide-react'
import * as modelPickerResolver from '@inspector/chat-core/model-picker'
import { isMacKeyboard } from '@inspector/chat-core/composer-keybindings'

import type {
  ChatInputIntelligenceOption,
  ChatInputModelGroup,
  ChatInputModelOption,
  ChatInputModelPresentationPolicy,
  ChatInputModelSelection,
  ChatInputSpeedOption,
} from './composerTypes'

type ModelSelectorProps = {
  value: string
  options: ReadonlyArray<ChatInputModelOption>
  groups?: ReadonlyArray<ChatInputModelGroup>
  presentationPolicy?: ChatInputModelPresentationPolicy
  defaultModel?: string
  disabled?: boolean
  onChange?: (model: string, selection?: ChatInputModelSelection) => void
  onDefaultModelChange?: (model: string, selection?: ChatInputModelSelection) => void
  onModelSelected?: () => void
  openDirection?: 'up' | 'down'
  menuBoundarySelector?: string
  onActivate?: () => void
  enableShortcut?: boolean
  compact?: boolean
  onOpenSettings?: () => void
  settingsLabel?: string
  intelligence?: {
    value: string
    options: ReadonlyArray<ChatInputIntelligenceOption>
    onChange?: (level: string) => void
  }
  speed?: {
    value: string
    options: ReadonlyArray<ChatInputSpeedOption>
    onChange?: (speed: string) => void
  }
}

type RuntimeSettingsSubmenu = 'model' | 'speed' | null
type ModelMenuCatalog = Pick<ModelSelectorProps, 'options' | 'groups' | 'presentationPolicy'>

function modelMenuCatalogStillAvailable(snapshot: ModelMenuCatalog, current: ModelMenuCatalog): boolean {
  const containsOptions = (previous: readonly ChatInputModelOption[], next: readonly ChatInputModelOption[]) => {
    const byId = new Map(next.map((option) => [option.id, option]))
    return previous.every((option) => {
      const latest = byId.get(option.id)
      return latest && Boolean(latest.hidden) === Boolean(option.hidden)
        && (latest.available === false) === (option.available === false)
        && Boolean(latest.disabled) === Boolean(option.disabled)
        && latest.credentialSource === option.credentialSource
        && latest.provider === option.provider
    })
  }
  const groupsById = new Map(current.groups?.map((group) => [group.id, group]))
  return containsOptions(snapshot.options, current.options) && (snapshot.groups ?? []).every((group) => {
    const latest = groupsById.get(group.id)
    return latest && Boolean(latest.disabled) === Boolean(group.disabled)
      && containsOptions(group.options, latest.options)
  })
}

type GroupedModelEntry = {
  group: ChatInputModelGroup
  option: ChatInputModelOption
  index: number
}
type GroupedModelMenuModelRow = {
  kind: 'model'
  group: ChatInputModelGroup
  option: ChatInputModelOption
  index: number
}
type GroupedModelMenuMoreRow = {
  kind: 'more'
  group: ChatInputModelGroup
  entries: GroupedModelEntry[]
  index: number
}
type GroupedModelMenuRow = GroupedModelMenuModelRow | GroupedModelMenuMoreRow
type ActiveGroupedMoreMenu = {
  rowIndex: number
  entryIndex: number | null
}
type ModelSelectorHorizontalBounds = {
  minLeft: number
  maxLeft: number
}
type ModelSelectorNavigationKeyboardEvent = {
  key: string
  isComposing?: boolean
  nativeEvent?: { isComposing?: boolean }
  defaultPrevented?: boolean
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  preventDefault: () => void
  stopPropagation: () => void
}

const MODEL_SELECTOR_DROPDOWN_Z_INDEX = 50
const MODEL_SELECTOR_SUBMENU_Z_INDEX = 51
const MODEL_SELECTOR_TOOLTIP_Z_INDEX = 52
const MODEL_SELECTOR_TOOLTIP_WIDTH = 180
const MODEL_SELECTOR_TOOLTIP_GAP = 8
const MODEL_SELECTOR_VIEWPORT_PADDING = 12
const MODEL_SELECTOR_STANDARD_DROPDOWN_WIDTH = 200
const MODEL_SELECTOR_GROUPED_DROPDOWN_WIDTH = 288
const MODEL_SELECTOR_GROUPED_MORE_SUBMENU_WIDTH = 264
const MODEL_SELECTOR_GROUPED_MORE_SUBMENU_MAX_HEIGHT = 320
const RUNTIME_MENU_WIDTH = 220
const RUNTIME_SPEED_SUBMENU_WIDTH = 248
const RUNTIME_SUBMENU_GAP = 4
const RUNTIME_SUBMENU_VERTICAL_OFFSET = 4
const RUNTIME_MODEL_SUBMENU_MAX_HEIGHT = 320
const RUNTIME_MODEL_ROW_HEIGHT = 28
const RUNTIME_MODEL_MENU_CHROME_HEIGHT = 32
const RUNTIME_MODEL_SEARCH_HEIGHT = 28
const RUNTIME_MODEL_OTHER_ROW_GAP = 4
const MODEL_SELECTOR_MAC_KEYBOARD = isMacKeyboard()
const MODEL_SELECTOR_SHORTCUT = MODEL_SELECTOR_MAC_KEYBOARD ? '⌘P' : 'Ctrl+P'
const MODEL_SELECTOR_SHORTCUT_ARIA = MODEL_SELECTOR_MAC_KEYBOARD ? 'Meta+P' : 'Control+P'

function compactModelLabel(label: string): string {
  return label.replace(/^GPT[-\s]*/i, '')
}

function isModelSelectorShortcut(event: KeyboardEvent): boolean {
  return !event.defaultPrevented
    && !event.isComposing
    // Same platform choice as the hint: ⌘P on Mac keyboards, Ctrl+P elsewhere.
    && event.metaKey === MODEL_SELECTOR_MAC_KEYBOARD
    && event.ctrlKey === !MODEL_SELECTOR_MAC_KEYBOARD
    && !event.altKey
    && !event.shiftKey
    && (event.code === 'KeyP' || event.key.toLowerCase() === 'p')
}

function getGroupedModelShortcutIndex(event: ModelSelectorNavigationKeyboardEvent): number | null {
  if (
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    !/^[1-9]$/.test(event.key)
  ) {
    return null
  }

  return Number(event.key) - 1
}

function focusWithoutScrolling(element: HTMLElement | null): void {
  element?.focus({ preventScroll: true })
}

function rectLikeFromElement(element: Element | null): Pick<DOMRect, 'left' | 'right'> | null {
  if (!element) return null
  const rect = element.getBoundingClientRect()
  if (!Number.isFinite(rect.left) || !Number.isFinite(rect.right) || rect.right <= rect.left) return null
  return rect
}

function flattenModelGroups(groups: ReadonlyArray<ChatInputModelGroup>): GroupedModelEntry[] {
  const entries: GroupedModelEntry[] = []
  for (const group of groups) {
    for (const option of group.options) {
      if (option.hidden === true || option.available === false) continue
      entries.push({
        group,
        option: {
          ...option,
          provider: option.provider ?? group.id,
          icon: option.icon ?? group.icon,
        },
        index: entries.length,
      })
    }
  }
  return entries
}

function buildGroupedModelMenuRows(
  groups: ReadonlyArray<ChatInputModelGroup>,
  entries: ReadonlyArray<GroupedModelEntry>,
): GroupedModelMenuRow[] {
  const rows: GroupedModelMenuRow[] = []
  for (const group of groups) {
    const groupEntries = entries.filter((entry) => entry.group.id === group.id)
    if (groupEntries.length === 0) continue

    const entriesById = new Map(groupEntries.map((entry) => [entry.option.id, entry]))
    const resolution = modelPickerResolver.resolveModelPicker({
      models: groupEntries.map((entry) => entry.option),
      presentationPolicy: group.presentationPolicy,
      defaultModelId: group.defaultModelId,
    })
    const primaryEntries = resolution.primaryModels.flatMap((model) => {
      const entry = entriesById.get(model.id)
      return entry ? [entry] : []
    })

    for (const entry of primaryEntries) {
      rows.push({
        kind: 'model',
        group,
        option: entry.option,
        index: rows.length,
      })
    }

    const moreEntries = resolution.overflowModels.flatMap((model) => {
      const entry = entriesById.get(model.id)
      return entry ? [entry] : []
    })
    if (moreEntries.length > 0) {
      rows.push({
        kind: 'more',
        group,
        entries: moreEntries,
        index: rows.length,
      })
    }
  }
  return rows
}

function clampToRange(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

function estimateGroupedMoreSubmenuHeight(visibleModelCount: number): number {
  const rowHeight = Math.max(1, Math.min(visibleModelCount, 8)) * 36
  return Math.min(MODEL_SELECTOR_GROUPED_MORE_SUBMENU_MAX_HEIGHT, 40 + rowHeight)
}

function estimateRuntimeModelSubmenuHeight({
  hasOtherModelsRow,
  isOtherModelsView,
  visibleModelCount,
}: {
  hasOtherModelsRow: boolean
  isOtherModelsView: boolean
  visibleModelCount: number
}): number {
  const rowCount = visibleModelCount + (!isOtherModelsView && hasOtherModelsRow ? 1 : 0)
  const rowHeight = Math.max(1, Math.min(rowCount, 8)) * RUNTIME_MODEL_ROW_HEIGHT
  const searchHeight = isOtherModelsView ? RUNTIME_MODEL_SEARCH_HEIGHT : 0
  const otherModelsRowGap = !isOtherModelsView && hasOtherModelsRow ? RUNTIME_MODEL_OTHER_ROW_GAP : 0
  return Math.min(
    RUNTIME_MODEL_SUBMENU_MAX_HEIGHT,
    RUNTIME_MODEL_MENU_CHROME_HEIGHT + searchHeight + rowHeight + otherModelsRowGap,
  )
}

function ModelSelectorButtonTooltip({ id }: { id: string }) {
  return (
    <div
      id={id}
      role="tooltip"
      className="chat-input-runtime-tooltip pointer-events-none absolute bottom-full left-1/2 z-[1000] mb-1.5 inline-flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-md border border-white/10 bg-black/90 px-2 py-1 text-[11px] font-medium leading-[14px] text-white opacity-0 shadow-[0_8px_24px_rgba(0,0,0,0.22)] backdrop-blur-sm group-focus-within:opacity-100 group-hover:opacity-100"
    >
      <span>Select model</span>
      <span className="chat-input-runtime-tooltip-shortcut text-white/60">{MODEL_SELECTOR_SHORTCUT}</span>
    </div>
  )
}

function ModelSelectionIndicator({ selected }: { selected: boolean }) {
  return (
    <span
      aria-hidden="true"
      data-model-selection-indicator=""
      className="flex size-3.5 shrink-0 items-center justify-center"
    >
      {selected ? (
        <Check className="size-3.5 text-neutral-600 dark:text-neutral-300" />
      ) : null}
    </span>
  )
}

function ModelDefaultStar({
  label,
  isDefault,
  forceVisible,
  onClick,
}: {
  label: string
  isDefault: boolean
  forceVisible?: boolean
  onClick: React.MouseEventHandler<HTMLButtonElement>
}) {
  return (
    <button
      type="button"
      aria-label={isDefault ? `${label} is the default model` : `Set ${label} as default model`}
      aria-pressed={isDefault}
      tabIndex={isDefault || forceVisible ? 0 : -1}
      title={isDefault ? 'Default model' : 'Set as default model'}
      onClick={onClick}
      className={`flex size-6 shrink-0 items-center justify-center rounded-md text-neutral-400 transition hover:bg-black/5 hover:text-neutral-600 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-neutral-300 dark:text-neutral-500 dark:hover:bg-white/10 dark:hover:text-neutral-300 dark:focus-visible:ring-neutral-600 ${
        isDefault || forceVisible
          ? 'opacity-100'
          : 'pointer-events-none opacity-0 group-hover/model-row:pointer-events-auto group-hover/model-row:opacity-100 group-focus-within/model-row:pointer-events-auto group-focus-within/model-row:opacity-100'
      }`}
    >
      <Star
        className={`size-3.5 ${isDefault ? 'fill-current text-neutral-500 dark:text-neutral-400' : ''}`}
        strokeWidth={1.9}
      />
    </button>
  )
}

export function ModelSelector({
  value,
  options: latestOptions,
  groups: latestGroups,
  presentationPolicy: latestPresentationPolicy,
  defaultModel,
  disabled,
  onChange,
  onDefaultModelChange,
  onModelSelected,
  openDirection = 'up',
  menuBoundarySelector,
  onActivate,
  enableShortcut = true,
  compact = false,
  onOpenSettings,
  settingsLabel = 'Add Models',
  intelligence,
  speed,
}: ModelSelectorProps) {
  const [open, setOpen] = React.useState(false)
  const [menuCatalog, setMenuCatalog] = React.useState<ModelMenuCatalog | null>(null)
  const latestCatalog = React.useMemo(() => ({
    options: latestOptions, groups: latestGroups, presentationPolicy: latestPresentationPolicy,
  }), [latestOptions, latestGroups, latestPresentationPolicy])
  // Catalog discovery continues in the background. Keep additions/reordering
  // out of the open menu, but apply removals and credential changes immediately.
  const { options, groups, presentationPolicy } = open && menuCatalog
    && modelMenuCatalogStillAvailable(menuCatalog, latestCatalog)
    ? menuCatalog : latestCatalog
  const openModelMenu = React.useCallback(() => {
    if (!open) setMenuCatalog(latestCatalog)
    setOpen(true)
  }, [latestCatalog, open])
  const [searchQuery, setSearchQuery] = React.useState('')
  const [highlight, setHighlight] = React.useState<{
    index: number
    source: 'pointer' | 'keyboard'
  }>({ index: -1, source: 'pointer' })
  const highlightedIndex = highlight.index
  const setHighlightedIndex = React.useCallback((
    nextIndex: React.SetStateAction<number>, source: 'pointer' | 'keyboard' = 'pointer',
  ) => {
    setHighlight((previous) => {
      const index = typeof nextIndex === 'function' ? nextIndex(previous.index) : nextIndex
      return previous.index === index && previous.source === source ? previous : { index, source }
    })
  }, [])
  const [dropdownPos, setDropdownPos] = React.useState<{ top: number; left: number; openUp: boolean } | null>(null)
  const [activeSubmenu, setActiveSubmenu] = React.useState<RuntimeSettingsSubmenu>(null)
  const [showOtherModels, setShowOtherModels] = React.useState(false)
  const [activeGroupedMoreMenu, setActiveGroupedMoreMenu] = React.useState<ActiveGroupedMoreMenu | null>(null)
  const [optimisticDefaultModel, setOptimisticDefaultModel] = React.useState<string | null>(null)
  const tooltipId = React.useId()
  const ref = React.useRef<HTMLDivElement | null>(null)
  const buttonRef = React.useRef<HTMLButtonElement | null>(null)
  const searchInputRef = React.useRef<HTMLInputElement | null>(null)
  const itemRefs = React.useRef<(HTMLElement | null)[]>([])
  const modelMenuItemRef = React.useRef<HTMLButtonElement | null>(null)
  const speedMenuItemRef = React.useRef<HTMLButtonElement | null>(null)
  const getMenuBoundaryRect = React.useCallback(() => {
    if (!menuBoundarySelector) return null
    return rectLikeFromElement(buttonRef.current?.closest(menuBoundarySelector) ?? null)
  }, [menuBoundarySelector])
  const getHorizontalBounds = React.useCallback((width: number, viewportPadding: number): ModelSelectorHorizontalBounds => {
    const boundaryRect = getMenuBoundaryRect()
    const minLeft = (boundaryRect?.left ?? 0) + viewportPadding
    const maxRight = (boundaryRect?.right ?? window.innerWidth) - viewportPadding
    return {
      minLeft,
      maxLeft: Math.max(minLeft, maxRight - width),
    }
  }, [getMenuBoundaryRect])
  const modelGroups = React.useMemo(
    () => (groups ?? []).filter((group) => group.options.length > 0 && !group.disabled),
    [groups],
  )
  const groupedModelEntries = React.useMemo(
    () => flattenModelGroups(modelGroups),
    [modelGroups],
  )
  const groupedModelOptions = React.useMemo(
    () => groupedModelEntries.map((entry) => entry.option),
    [groupedModelEntries],
  )
  const groupedModelMenuRows = React.useMemo(
    () => buildGroupedModelMenuRows(modelGroups, groupedModelEntries),
    [groupedModelEntries, modelGroups],
  )
  const useGroupedHarnessMenu = groupedModelMenuRows.length > 0
  const hasGroupedMoreModels = React.useMemo(
    () => groupedModelMenuRows.some((row) => row.kind === 'more'),
    [groupedModelMenuRows],
  )
  const activeGroupedMoreRowIndex = activeGroupedMoreMenu?.rowIndex ?? null
  const activeGroupedMoreEntryIndex = activeGroupedMoreMenu?.entryIndex ?? null
  const activeGroupedMoreRow = React.useMemo(() => {
    if (activeGroupedMoreRowIndex === null) return null
    return groupedModelMenuRows.find(
      (row): row is GroupedModelMenuMoreRow => row.kind === 'more' && row.index === activeGroupedMoreRowIndex,
    ) ?? null
  }, [activeGroupedMoreRowIndex, groupedModelMenuRows])
  const activeGroupedMoreEntry = activeGroupedMoreRow && activeGroupedMoreEntryIndex !== null
    ? activeGroupedMoreRow.entries[activeGroupedMoreEntryIndex] ?? null
    : null
  const selectableOptions = useGroupedHarnessMenu
    ? groupedModelOptions
    : options.filter((option) => option.hidden !== true && option.available !== false)
  const effectiveDefaultModel = optimisticDefaultModel ?? defaultModel

  const flatModelResolution = React.useMemo(() => modelPickerResolver.resolveModelPicker({
    models: options,
    presentationPolicy,
    selectedModelId: value,
    defaultModelId: defaultModel,
  }), [defaultModel, options, presentationPolicy, value])

  const selected = React.useMemo(() => {
    const selectedId = useGroupedHarnessMenu ? value : flatModelResolution.selectedModelId
    return selectableOptions.find((option) => option.id === selectedId)
  }, [flatModelResolution.selectedModelId, selectableOptions, useGroupedHarnessMenu, value])

  React.useEffect(() => {
    setOptimisticDefaultModel(null)
  }, [defaultModel])

  const selectedIntelligence = React.useMemo(
    () => intelligence?.options.find((option) => option.id === intelligence.value) ?? intelligence?.options[0],
    [intelligence],
  )
  const selectedModelLabel = compactModelLabel(selected?.label ?? value)
  const combinedSettingsMenu = Boolean(intelligence || speed) && !useGroupedHarnessMenu
  const selectedModelSupportsFastMode = selected?.supportsPrioritySpeed === true
  const fastSpeedEnabled = speed?.value === 'fast' && selectedModelSupportsFastMode
  const primaryModelOptions = flatModelResolution.primaryModels
  const otherModelOptions = flatModelResolution.overflowModels

  const filteredOptions = React.useMemo(() => {
    if (!searchQuery.trim()) return selectableOptions

    const query = searchQuery.toLowerCase()
    return selectableOptions.filter((option) => {
      return (
        option.label.toLowerCase().includes(query) ||
        option.description?.toLowerCase().includes(query)
      )
    })
  }, [searchQuery, selectableOptions])

  const filteredOtherModelOptions = React.useMemo(() => {
    if (!searchQuery.trim()) return otherModelOptions

    const query = searchQuery.toLowerCase()
    return otherModelOptions.filter((option) => (
      option.label.toLowerCase().includes(query) ||
      option.description?.toLowerCase().includes(query)
    ))
  }, [otherModelOptions, searchQuery])

  const searchResultOptions = showOtherModels ? filteredOtherModelOptions : filteredOptions
  const visibleRuntimeModelOptions = showOtherModels ? filteredOtherModelOptions : primaryModelOptions
  const runtimeModelSubmenuEstimatedHeight = React.useMemo(() => (
    estimateRuntimeModelSubmenuHeight({
      hasOtherModelsRow: otherModelOptions.length > 0,
      isOtherModelsView: showOtherModels,
      visibleModelCount: showOtherModels
        ? filteredOtherModelOptions.length
        : primaryModelOptions.length,
    })
  ), [
    filteredOtherModelOptions.length,
    otherModelOptions.length,
    primaryModelOptions.length,
    showOtherModels,
  ])
  const runtimeModelListMaxHeight = React.useMemo(() => {
    const chromeHeight = RUNTIME_MODEL_MENU_CHROME_HEIGHT
      + (showOtherModels ? RUNTIME_MODEL_SEARCH_HEIGHT : 0)
    return Math.max(
      RUNTIME_MODEL_ROW_HEIGHT * 2,
      runtimeModelSubmenuEstimatedHeight - chromeHeight,
    )
  }, [runtimeModelSubmenuEstimatedHeight, showOtherModels])
  const hasModelDetails = React.useMemo(
    () => selectableOptions.some((option) => option.description || option.thinking || option.rank),
    [selectableOptions],
  )

  const highlightedOption = React.useMemo(() => {
    if (highlightedIndex < 0) return null
    if (useGroupedHarnessMenu) {
      const highlightedRow = groupedModelMenuRows[highlightedIndex]
      return highlightedRow?.kind === 'model' ? highlightedRow.option : null
    }
    return combinedSettingsMenu
      ? visibleRuntimeModelOptions[highlightedIndex] ?? null
      : searchResultOptions[highlightedIndex] ?? null
  }, [
    combinedSettingsMenu,
    groupedModelMenuRows,
    highlightedIndex,
    searchResultOptions,
    useGroupedHarnessMenu,
    visibleRuntimeModelOptions,
  ])

  const tooltipPos = React.useMemo(() => {
    if (highlightedIndex < 0 || !dropdownPos || !itemRefs.current[highlightedIndex]) return null
    const rect = itemRefs.current[highlightedIndex]?.getBoundingClientRect()
    if (!rect) return null

    const estimatedTooltipHeight = 140
    let top = rect.top

    const maxTop = window.innerHeight - estimatedTooltipHeight - MODEL_SELECTOR_VIEWPORT_PADDING
    if (top > maxTop) top = maxTop
    if (top < MODEL_SELECTOR_VIEWPORT_PADDING) top = MODEL_SELECTOR_VIEWPORT_PADDING

    const preferredLeft = rect.right + MODEL_SELECTOR_TOOLTIP_GAP
    const fallbackLeft = rect.left - MODEL_SELECTOR_TOOLTIP_WIDTH - MODEL_SELECTOR_TOOLTIP_GAP
    const bounds = getHorizontalBounds(MODEL_SELECTOR_TOOLTIP_WIDTH, MODEL_SELECTOR_VIEWPORT_PADDING)
    const rightFits = preferredLeft <= bounds.maxLeft
    const leftFits = fallbackLeft >= bounds.minLeft
    const boundaryRect = getMenuBoundaryRect()
    if (boundaryRect && !rightFits && !leftFits) {
      return {
        top: clampToRange(
          rect.top - estimatedTooltipHeight - MODEL_SELECTOR_TOOLTIP_GAP,
          MODEL_SELECTOR_VIEWPORT_PADDING,
          maxTop,
        ),
        left: clampToRange(rect.left, bounds.minLeft, bounds.maxLeft),
      }
    }

    const left = boundaryRect
      ? (rightFits ? preferredLeft : bounds.maxLeft)
      : (rightFits || !leftFits ? preferredLeft : fallbackLeft)

    return {
      top,
      left: clampToRange(
        left,
        bounds.minLeft,
        bounds.maxLeft,
      ),
    }
  }, [dropdownPos, getHorizontalBounds, getMenuBoundaryRect, highlightedIndex])

  const updateDropdownPosition = React.useCallback(() => {
    if (!buttonRef.current) return
    const rect = buttonRef.current.getBoundingClientRect()
    const spaceBelow = window.innerHeight - rect.bottom
    const dropdownHeight = 360
    const dropdownWidth = useGroupedHarnessMenu
      ? MODEL_SELECTOR_GROUPED_DROPDOWN_WIDTH
      : combinedSettingsMenu
        ? RUNTIME_MENU_WIDTH
        : MODEL_SELECTOR_STANDARD_DROPDOWN_WIDTH
    const detailFlyoutReserve = hasModelDetails
      ? (combinedSettingsMenu
        ? RUNTIME_MENU_WIDTH + RUNTIME_SUBMENU_GAP + MODEL_SELECTOR_TOOLTIP_GAP + MODEL_SELECTOR_TOOLTIP_WIDTH
        : MODEL_SELECTOR_TOOLTIP_GAP + MODEL_SELECTOR_TOOLTIP_WIDTH)
      : 0
    const groupedMoreFlyoutReserve = useGroupedHarnessMenu && hasGroupedMoreModels
      ? MODEL_SELECTOR_GROUPED_MORE_SUBMENU_WIDTH + RUNTIME_SUBMENU_GAP
      : 0
    const boundaryRect = getMenuBoundaryRect()
    const bounds = getHorizontalBounds(dropdownWidth, MODEL_SELECTOR_VIEWPORT_PADDING)
    const flyoutReserve = boundaryRect
      ? 0
      : Math.max(detailFlyoutReserve, groupedMoreFlyoutReserve)
    const maxLeft = (boundaryRect?.right ?? window.innerWidth)
      - dropdownWidth
      - flyoutReserve
      - MODEL_SELECTOR_VIEWPORT_PADDING

    const openUp =
      openDirection === 'up' ||
      (openDirection !== 'down' && (spaceBelow < dropdownHeight || rect.top > window.innerHeight / 2))

    setDropdownPos({
      top: openUp ? rect.top : rect.bottom + 4,
      left: clampToRange(rect.left, bounds.minLeft, Math.max(bounds.minLeft, maxLeft)),
      openUp,
    })
  }, [
    combinedSettingsMenu,
    getHorizontalBounds,
    getMenuBoundaryRect,
    hasGroupedMoreModels,
    hasModelDetails,
    openDirection,
    useGroupedHarnessMenu,
  ])

  const getRuntimeSubmenuStyle = (
    submenu: Exclude<RuntimeSettingsSubmenu, null>,
    width: number,
    estimatedHeight: number,
  ): React.CSSProperties => {
    const viewportPadding = 8
    const anchor = submenu === 'speed' ? speedMenuItemRef.current : modelMenuItemRef.current

    if (!anchor) {
      const fallbackTop = Math.max(viewportPadding, dropdownPos?.top ?? viewportPadding)
      const bounds = getHorizontalBounds(width, viewportPadding)
      const fallbackLeft = clampToRange(
        (dropdownPos?.left ?? viewportPadding) + RUNTIME_MENU_WIDTH + RUNTIME_SUBMENU_GAP,
        bounds.minLeft,
        bounds.maxLeft,
      )
      return {
        top: fallbackTop,
        left: fallbackLeft,
        width,
        zIndex: MODEL_SELECTOR_SUBMENU_Z_INDEX,
      }
    }

    const rect = anchor.getBoundingClientRect()
    const top = Math.max(
      viewportPadding,
      Math.min(
        rect.top - RUNTIME_SUBMENU_VERTICAL_OFFSET,
        window.innerHeight - estimatedHeight - viewportPadding,
      ),
    )
    const preferredLeft = rect.right + RUNTIME_SUBMENU_GAP
    const bounds = getHorizontalBounds(width, viewportPadding)
    const boundaryRect = getMenuBoundaryRect()
    const rightFits = preferredLeft <= bounds.maxLeft
    const left = boundaryRect
      ? (rightFits ? preferredLeft : bounds.maxLeft)
      : preferredLeft

    return {
      top,
      left: clampToRange(left, bounds.minLeft, bounds.maxLeft),
      width,
      zIndex: MODEL_SELECTOR_SUBMENU_Z_INDEX,
    }
  }

  const getGroupedMoreSubmenuStyle = (
    rowIndex: number,
    width: number,
    estimatedHeight: number,
  ): React.CSSProperties => {
    const viewportPadding = 8
    const anchor = itemRefs.current[rowIndex]

    if (!anchor) {
      const fallbackTop = Math.max(viewportPadding, dropdownPos?.top ?? viewportPadding)
      const bounds = getHorizontalBounds(width, viewportPadding)
      const fallbackLeft = clampToRange(
        (dropdownPos?.left ?? viewportPadding) + MODEL_SELECTOR_GROUPED_DROPDOWN_WIDTH + RUNTIME_SUBMENU_GAP,
        bounds.minLeft,
        bounds.maxLeft,
      )
      return {
        top: fallbackTop,
        left: fallbackLeft,
        width,
        zIndex: MODEL_SELECTOR_SUBMENU_Z_INDEX,
      }
    }

    const rect = anchor.getBoundingClientRect()
    const top = Math.max(
      viewportPadding,
      Math.min(
        rect.top - RUNTIME_SUBMENU_VERTICAL_OFFSET,
        window.innerHeight - estimatedHeight - viewportPadding,
      ),
    )
    const preferredLeft = rect.right + RUNTIME_SUBMENU_GAP
    const fallbackLeft = rect.left - width - RUNTIME_SUBMENU_GAP
    const bounds = getHorizontalBounds(width, viewportPadding)
    const rightFits = preferredLeft <= bounds.maxLeft
    const leftFits = fallbackLeft >= bounds.minLeft
    const left = getMenuBoundaryRect()
      ? (rightFits ? preferredLeft : bounds.maxLeft)
      : (rightFits || !leftFits ? preferredLeft : fallbackLeft)

    return {
      top,
      left: clampToRange(left, bounds.minLeft, bounds.maxLeft),
      width,
      zIndex: MODEL_SELECTOR_SUBMENU_Z_INDEX,
    }
  }

  React.useEffect(() => {
    if (open) {
      updateDropdownPosition()
    } else {
      setDropdownPos(null)
      setActiveSubmenu(null)
      setShowOtherModels(false)
    }
  }, [open, updateDropdownPosition])

  React.useEffect(() => {
    if (open && searchQuery) {
      setHighlightedIndex(0)
    }
  }, [searchQuery, open])

  React.useEffect(() => {
    if (!open) return undefined

    const focusTimer = window.setTimeout(() => {
      focusWithoutScrolling(searchInputRef.current ?? buttonRef.current)
    }, 0)
    setHighlightedIndex(-1)
    return () => window.clearTimeout(focusTimer)
  }, [open])

  React.useEffect(() => {
    // Pointer hover may highlight a clipped row without moving it under the cursor.
    if (open && highlight.source === 'keyboard' && highlight.index >= 0) {
      itemRefs.current[highlight.index]?.scrollIntoView({ block: 'nearest' })
    }
  }, [open, highlight])

  React.useEffect(() => {
    if (!open || !showOtherModels) return undefined
    const focusTimer = window.setTimeout(() => {
      focusWithoutScrolling(searchInputRef.current)
    }, 0)
    return () => window.clearTimeout(focusTimer)
  }, [open, showOtherModels])

  const showGroupedHarnessesRow = useGroupedHarnessMenu && Boolean(onOpenSettings)
  const showAddModels = !useGroupedHarnessMenu && !showOtherModels && Boolean(onOpenSettings) && !searchQuery.trim()
  const totalItems = useGroupedHarnessMenu
    ? groupedModelMenuRows.length + (showGroupedHarnessesRow ? 1 : 0)
    : searchResultOptions.length + (showAddModels ? 1 : 0)
  const addModelsIndex = useGroupedHarnessMenu ? groupedModelMenuRows.length : searchResultOptions.length
  const activeGroupedMoreSubmenuEstimatedHeight = activeGroupedMoreRow
    ? estimateGroupedMoreSubmenuHeight(activeGroupedMoreRow.entries.length)
    : 0
  const activeGroupedMoreModelListMaxHeight = activeGroupedMoreRow
    ? Math.max(72, activeGroupedMoreSubmenuEstimatedHeight - 40)
    : 0

  React.useEffect(() => {
    setHighlightedIndex(-1)
    itemRefs.current = []
  }, [activeSubmenu, combinedSettingsMenu, showOtherModels, useGroupedHarnessMenu])

  const openGroupedMoreRow = React.useCallback((row: GroupedModelMenuMoreRow, entryIndex = 0) => {
    setActiveGroupedMoreMenu({
      rowIndex: row.index,
      entryIndex: clampToRange(entryIndex, 0, row.entries.length - 1),
    })
  }, [])

  const closeGroupedMoreRow = React.useCallback(() => {
    setActiveGroupedMoreMenu(null)
  }, [])

  const selectModelOption = React.useCallback(
    (option: ChatInputModelOption, selection?: Omit<ChatInputModelSelection, 'model'>) => {
      if (option.disabled) return
      onActivate?.()
      onChange?.(option.id, {
        model: option.id,
        provider: option.provider ?? selection?.provider,
        credentialSource: option.credentialSource ?? selection?.credentialSource,
        groupId: selection?.groupId,
      })
      setOpen(false)
      setSearchQuery('')
      closeGroupedMoreRow()
      setTimeout(() => {
        onModelSelected?.()
      }, 0)
    },
    [closeGroupedMoreRow, onActivate, onChange, onModelSelected],
  )

  const setDefaultModelOption = React.useCallback(
    (
      event: React.MouseEvent<HTMLButtonElement>,
      option: ChatInputModelOption,
      selection?: Omit<ChatInputModelSelection, 'model'>,
    ) => {
      event.preventDefault()
      event.stopPropagation()
      if (option.disabled || !onDefaultModelChange) return
      onActivate?.()
      setOptimisticDefaultModel(option.id)
      onDefaultModelChange(option.id, {
        model: option.id,
        provider: option.provider ?? selection?.provider,
        credentialSource: option.credentialSource ?? selection?.credentialSource,
        groupId: selection?.groupId,
      })
    },
    [onActivate, onDefaultModelChange],
  )

  const selectGroupedModelShortcut = React.useCallback((shortcutIndex: number): boolean => {
    const modelRows = groupedModelMenuRows.filter(
      (row): row is GroupedModelMenuModelRow => row.kind === 'model',
    )
    const row = modelRows[shortcutIndex]
    if (!row) return false

    setHighlightedIndex(row.index)
    closeGroupedMoreRow()
    selectModelOption(row.option, {
      provider: row.option.provider ?? row.group.id,
      credentialSource: row.option.credentialSource,
      groupId: row.group.id,
    })
    return true
  }, [closeGroupedMoreRow, groupedModelMenuRows, selectModelOption])

  const activateHighlightedMenuItem = React.useCallback(() => {
    if (activeGroupedMoreRow) {
      const entry = activeGroupedMoreEntry ?? activeGroupedMoreRow.entries[0]
      if (!entry || entry.option.disabled) return
      selectModelOption(entry.option, {
        provider: entry.option.provider ?? activeGroupedMoreRow.group.id,
        credentialSource: entry.option.credentialSource,
        groupId: activeGroupedMoreRow.group.id,
      })
      return
    }

    if (highlightedIndex < 0) return
    if ((showAddModels || showGroupedHarnessesRow) && highlightedIndex === addModelsIndex) {
      onOpenSettings?.()
      return
    }

    const groupedRow = useGroupedHarnessMenu ? groupedModelMenuRows[highlightedIndex] : null
    if (groupedRow?.kind === 'more') {
      openGroupedMoreRow(groupedRow)
      return
    }

    const selectedOption = groupedRow?.kind === 'model'
      ? groupedRow.option
      : searchResultOptions[highlightedIndex]
    if (!selectedOption || selectedOption.disabled) return

    selectModelOption(selectedOption, groupedRow?.kind === 'model' ? {
      provider: groupedRow.option.provider ?? groupedRow.group.id,
      credentialSource: groupedRow.option.credentialSource,
      groupId: groupedRow.group.id,
    } : undefined)
  }, [
    activeGroupedMoreEntry,
    activeGroupedMoreRow,
    addModelsIndex,
    groupedModelMenuRows,
    highlightedIndex,
    onOpenSettings,
    openGroupedMoreRow,
    searchResultOptions,
    selectModelOption,
    showAddModels,
    showGroupedHarnessesRow,
    useGroupedHarnessMenu,
  ])

  const handleMenuNavigationKeyDown = React.useCallback((event: ModelSelectorNavigationKeyboardEvent): boolean => {
    if (event.isComposing || event.nativeEvent?.isComposing || totalItems === 0) return false

    if (useGroupedHarnessMenu) {
      const groupedShortcutIndex = getGroupedModelShortcutIndex(event)
      if (groupedShortcutIndex !== null && selectGroupedModelShortcut(groupedShortcutIndex)) {
        event.preventDefault()
        event.stopPropagation()
        return true
      }
    }

    if (activeGroupedMoreRow) {
      const groupedMoreEntryCount = activeGroupedMoreRow.entries.length

      if (event.key === 'ArrowDown') {
        event.preventDefault()
        event.stopPropagation()
        setActiveGroupedMoreMenu((previousMenu) => {
          if (!previousMenu) return previousMenu
          const previousIndex = previousMenu.entryIndex
          return {
            ...previousMenu,
            entryIndex: previousIndex === null ? 0 : (previousIndex + 1) % groupedMoreEntryCount,
          }
        })
        return true
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        event.stopPropagation()
        setActiveGroupedMoreMenu((previousMenu) => {
          if (!previousMenu) return previousMenu
          const previousIndex = previousMenu.entryIndex
          return {
            ...previousMenu,
            entryIndex: previousIndex === null
              ? groupedMoreEntryCount - 1
              : (previousIndex - 1 + groupedMoreEntryCount) % groupedMoreEntryCount,
          }
        })
        return true
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        event.stopPropagation()
        setHighlightedIndex(activeGroupedMoreRow.index, 'keyboard')
        closeGroupedMoreRow()
        return true
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        event.stopPropagation()
        return true
      } else if (event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        activateHighlightedMenuItem()
        return true
      }
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault()
      event.stopPropagation()
      setHighlightedIndex((previousIndex) => {
        if (previousIndex < 0) return 0
        return (previousIndex + 1) % totalItems
      }, 'keyboard')
      return true
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      setHighlightedIndex((previousIndex) => {
        if (previousIndex < 0) return totalItems - 1
        return (previousIndex - 1 + totalItems) % totalItems
      }, 'keyboard')
      return true
    } else if (event.key === 'ArrowRight') {
      const groupedRow = useGroupedHarnessMenu ? groupedModelMenuRows[highlightedIndex] : null
      if (groupedRow?.kind !== 'more') return false
      event.preventDefault()
      event.stopPropagation()
      openGroupedMoreRow(groupedRow)
      return true
    } else if (event.key === 'ArrowLeft') {
      if (activeGroupedMoreRowIndex === null) return false
      event.preventDefault()
      event.stopPropagation()
      closeGroupedMoreRow()
      return true
    } else if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      activateHighlightedMenuItem()
      return true
    }
    return false
  }, [
    activateHighlightedMenuItem,
    activeGroupedMoreRowIndex,
    activeGroupedMoreRow,
    closeGroupedMoreRow,
    groupedModelMenuRows,
    highlightedIndex,
    openGroupedMoreRow,
    selectGroupedModelShortcut,
    totalItems,
    useGroupedHarnessMenu,
  ])

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    handleMenuNavigationKeyDown(event)
  }

  const handleOpenMenuNavigationKeyDown = React.useEffectEvent((event: KeyboardEvent) => {
    if (!combinedSettingsMenu) {
      handleMenuNavigationKeyDown(event)
    }
  })

  React.useEffect(() => {
    if (!enableShortcut || disabled) return undefined

    const handleKeyDown = (event: KeyboardEvent) => {
      if (isModelSelectorShortcut(event)) {
        event.preventDefault()
        event.stopPropagation()
        onActivate?.()
        setActiveGroupedMoreMenu(null)
        focusWithoutScrolling(buttonRef.current)
        openModelMenu()
      }
    }

    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [enableShortcut, disabled, onActivate, openModelMenu])

  React.useEffect(() => {
    if (!open) return

    const onDocClick = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        const dropdown = document.getElementById('model-selector-dropdown')
        const tooltip = document.getElementById('model-selector-tooltip')
        const submenu = document.getElementById('model-settings-submenu')
        if (dropdown && dropdown.contains(event.target as Node)) return
        if (tooltip && tooltip.contains(event.target as Node)) return
        if (submenu && submenu.contains(event.target as Node)) return
        setOpen(false)
        setSearchQuery('')
        setActiveGroupedMoreMenu(null)
      }
    }

    const onMenuKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        setSearchQuery('')
        setActiveGroupedMoreMenu(null)
        setTimeout(() => {
          onModelSelected?.()
        }, 0)
        return
      }

      handleOpenMenuNavigationKeyDown(event)
    }

    const onScroll = () => updateDropdownPosition()
    document.addEventListener('mousedown', onDocClick)
    document.addEventListener('keydown', onMenuKeyDown, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', updateDropdownPosition)

    return () => {
      document.removeEventListener('mousedown', onDocClick)
      document.removeEventListener('keydown', onMenuKeyDown, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', updateDropdownPosition)
    }
  }, [open, updateDropdownPosition, onModelSelected])

  return (
    <div ref={ref} className="group relative min-w-0">
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        onClick={() => {
          onActivate?.()
          closeGroupedMoreRow()
          focusWithoutScrolling(buttonRef.current)
          if (open) setOpen(false)
          else openModelMenu()
        }}
        onFocus={() => onActivate?.()}
        className={`chat-input-model-toggle inline-flex h-8 max-w-full min-w-0 items-center gap-1.5 rounded-full px-2 text-[13px] font-normal leading-[18px] transition-colors focus-visible:outline-none ${
          open
            ? 'bg-[var(--chat-surface-muted)] dark:bg-neutral-800'
            : 'hover:bg-[var(--chat-surface-muted)] dark:hover:bg-neutral-800'
        }`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Select model"
        aria-describedby={tooltipId}
        aria-keyshortcuts={MODEL_SELECTOR_SHORTCUT_ARIA}
      >
        {combinedSettingsMenu ? (
          <>
            {fastSpeedEnabled && !compact ? (
              <Zap className="size-3.5 flex-shrink-0 fill-current text-neutral-400 dark:text-neutral-500" />
            ) : null}
            <span className="flex min-w-0 items-baseline gap-1 truncate">
              <span className="selected-model-label truncate text-neutral-800 dark:text-neutral-100">
                {selectedModelLabel}
              </span>
              {selectedIntelligence && !compact ? (
                <span className="selected-intelligence-label shrink-0 text-neutral-500 dark:text-neutral-400">
                  {selectedIntelligence.label}
                </span>
              ) : null}
            </span>
          </>
        ) : (
          <span className="truncate text-neutral-800 dark:text-neutral-100">
            {compact ? selectedModelLabel : selected?.label ?? value}
          </span>
        )}
        <ChevronDown className="size-3 flex-shrink-0 text-neutral-400 dark:text-neutral-500" />
      </button>
      <ModelSelectorButtonTooltip id={tooltipId} />

      {open && dropdownPos
        ? createPortal(
            <>
              {combinedSettingsMenu ? (
                <>
                  <div
                    id="model-selector-dropdown"
                    role="menu"
                    tabIndex={-1}
                    className="fixed rounded-[18px] border border-neutral-200/80 bg-white shadow-lg dark:border-neutral-700/80 dark:bg-neutral-900"
                    style={{
                      top: dropdownPos.openUp ? 'auto' : dropdownPos.top,
                      bottom: dropdownPos.openUp ? window.innerHeight - dropdownPos.top + 4 : 'auto',
                      left: dropdownPos.left,
                      width: RUNTIME_MENU_WIDTH,
                      zIndex: MODEL_SELECTOR_DROPDOWN_Z_INDEX,
                    }}
                  >
                    <div className="px-1.5 py-1.5">
                      {intelligence ? (
                        <>
                          <div className="px-3 pb-1 text-[12px] leading-4 text-neutral-400 dark:text-neutral-500">
                            Intelligence
                          </div>
                          {intelligence.options.map((option) => (
                            <button
                              key={option.id}
                              type="button"
                              disabled={option.disabled}
                              onClick={() => {
                                if (option.disabled) return
                                intelligence.onChange?.(option.id)
                                setOpen(false)
                                setSearchQuery('')
                                setTimeout(() => {
                                  onModelSelected?.()
                                }, 0)
                              }}
                              className={`flex w-full items-center justify-between rounded-[9px] px-3 py-[5px] text-[13px] leading-[18px] ${
                                option.disabled
                                  ? 'cursor-not-allowed text-neutral-400 dark:text-neutral-500'
                                  : 'text-neutral-800 hover:bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] dark:text-neutral-100 dark:hover:bg-neutral-800'
                              }`}
                            >
                              <span>{option.label}</span>
                              {option.id === intelligence.value ? (
                                <Check className="size-3.5 text-neutral-500 dark:text-neutral-400" />
                              ) : null}
                            </button>
                          ))}
                        </>
                      ) : null}

                      {intelligence ? (
                        <div className="mx-3 my-1 h-px bg-neutral-200/70 dark:bg-white/10" />
                      ) : null}

                      <button
                        ref={modelMenuItemRef}
                        type="button"
                        onMouseEnter={() => {
                          setActiveSubmenu('model')
                          setShowOtherModels(false)
                          setSearchQuery('')
                        }}
                        onClick={() => {
                          setActiveSubmenu('model')
                          setShowOtherModels(false)
                          setSearchQuery('')
                        }}
                        className={`flex w-full items-center justify-between rounded-[9px] px-3 py-[5px] text-[13px] leading-[18px] text-neutral-800 dark:text-neutral-100 ${
                          activeSubmenu === 'model' ? 'bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] dark:bg-neutral-800' : 'hover:bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] dark:hover:bg-neutral-800'
                        }`}
                      >
                        <span className="inline-flex min-w-0 items-center gap-2">
                          {fastSpeedEnabled ? (
                            <Zap className="size-3.5 shrink-0 fill-current" />
                          ) : null}
                          <span className="truncate">{selected?.label ?? value}</span>
                        </span>
                        <ChevronRight className="size-3.5 shrink-0 text-neutral-400" />
                      </button>

                      {speed ? (
                        <button
                          ref={speedMenuItemRef}
                          type="button"
                          onMouseEnter={() => {
                            setActiveSubmenu('speed')
                            setShowOtherModels(false)
                            setSearchQuery('')
                          }}
                          onClick={() => {
                            setActiveSubmenu('speed')
                            setShowOtherModels(false)
                            setSearchQuery('')
                          }}
                          className={`mt-1 flex w-full items-center justify-between rounded-[9px] px-3 py-[5px] text-[13px] leading-[18px] text-neutral-800 dark:text-neutral-100 ${
                            activeSubmenu === 'speed' ? 'bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] dark:bg-neutral-800' : 'hover:bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] dark:hover:bg-neutral-800'
                          }`}
                        >
                          <span>Speed</span>
                          <ChevronRight className="size-3.5 shrink-0 text-neutral-400" />
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {activeSubmenu === 'model' ? (
                    <div
                      id="model-settings-submenu"
                      role="menu"
                      tabIndex={-1}
                      className="fixed rounded-[18px] border border-neutral-200/80 bg-white shadow-lg dark:border-neutral-700/80 dark:bg-neutral-900"
                      style={{
                        ...getRuntimeSubmenuStyle('model', RUNTIME_MENU_WIDTH, runtimeModelSubmenuEstimatedHeight),
                        maxHeight: runtimeModelSubmenuEstimatedHeight,
                        overflow: 'hidden',
                      }}
                    >
                      <div className="px-1.5 py-1.5">
                        <div className="px-3 pb-1 text-[12px] leading-4 text-neutral-400 dark:text-neutral-500">
                          {showOtherModels ? 'Other models' : 'Model'}
                        </div>
                        {showOtherModels ? (
                          <div className="px-3 pb-1.5">
                            <input
                              ref={searchInputRef}
                              type="text"
                              placeholder="Search models"
                              value={searchQuery}
                              onChange={(event) => setSearchQuery(event.target.value)}
                              onKeyDown={handleSearchKeyDown}
                              className="w-full bg-transparent text-[12px] text-neutral-800 placeholder:text-neutral-500 focus:outline-none dark:text-neutral-100 dark:placeholder:text-neutral-500"
                            />
                          </div>
                        ) : null}
                        <div
                          className="scrollbar-transparent overflow-y-auto"
                          onMouseLeave={() => setHighlightedIndex(-1)}
                          style={{ maxHeight: runtimeModelListMaxHeight }}
                        >
                          {visibleRuntimeModelOptions.map((option, index) => {
                            const showFastIcon = fastSpeedEnabled && option.supportsPrioritySpeed === true
                            const selectedModel = option.id === value
                            const defaultModelSelected = option.id === effectiveDefaultModel
                            const showDefaultControl = Boolean(onDefaultModelChange) && !option.disabled

                            return (
                              <div
                                key={option.id}
                                ref={(element) => {
                                  itemRefs.current[index] = element
                                }}
                                onMouseEnter={() => setHighlightedIndex(index)}
                                className={`group/model-row flex w-full items-center rounded-[9px] text-[13px] leading-[18px] ${
                                  option.disabled
                                    ? 'cursor-not-allowed text-neutral-400 dark:text-neutral-500'
                                    : `text-neutral-800 hover:bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] dark:text-neutral-100 dark:hover:bg-neutral-800 ${
                                        highlightedIndex === index ? 'bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] dark:bg-neutral-800' : ''
                                      }`
                                }`}
                              >
                                <button
                                  type="button"
                                  disabled={option.disabled}
                                  onClick={() => selectModelOption(option)}
                                  className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-[9px] py-[5px] pl-3 pr-1 text-left disabled:cursor-not-allowed"
                                >
                                  <span className="inline-flex min-w-0 items-center gap-2">
                                    <ModelSelectionIndicator selected={selectedModel} />
                                    <span className="truncate">{option.label}</span>
                                    {showFastIcon ? (
                                      <Zap className="size-3.5 shrink-0 fill-current" />
                                    ) : null}
                                  </span>
                                </button>
                                {showDefaultControl ? (
                                  <ModelDefaultStar
                                    label={option.label}
                                    isDefault={defaultModelSelected}
                                    forceVisible={highlightedIndex === index}
                                    onClick={(event) => setDefaultModelOption(event, option)}
                                  />
                                ) : null}
                              </div>
                            )
                          })}
                        </div>
                        {!showOtherModels && otherModelOptions.length > 0 ? (
                          <button
                            type="button"
                            onClick={() => {
                              setShowOtherModels(true)
                              setSearchQuery('')
                              setHighlightedIndex(-1)
                            }}
                            className="mt-1 flex w-full items-center justify-between rounded-[9px] px-3 py-[5px] text-[13px] leading-[18px] text-neutral-800 hover:bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] dark:text-neutral-100 dark:hover:bg-neutral-800"
                          >
                            <span>Other models</span>
                            <ChevronRight className="size-3.5 shrink-0 text-neutral-400" />
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {activeSubmenu === 'speed' && speed ? (
                    <div
                      id="model-settings-submenu"
                      role="menu"
                      tabIndex={-1}
                      className="fixed rounded-[18px] border border-neutral-200/80 bg-white shadow-lg dark:border-neutral-700/80 dark:bg-neutral-900"
                      style={getRuntimeSubmenuStyle('speed', RUNTIME_SPEED_SUBMENU_WIDTH, 132)}
                    >
                      <div className="px-1.5 py-1.5">
                        <div className="px-3 pb-1 text-[12px] leading-4 text-neutral-400 dark:text-neutral-500">
                          Speed
                        </div>
                        {speed.options.map((option) => (
                          <button
                            key={option.id}
                            type="button"
                            disabled={option.disabled}
                            onClick={() => {
                              if (option.disabled) return
                              speed.onChange?.(option.id)
                              setOpen(false)
                              setSearchQuery('')
                              setTimeout(() => {
                                onModelSelected?.()
                              }, 0)
                            }}
                            className={`flex w-full items-start justify-between gap-3 rounded-[9px] px-3 py-[5px] text-left ${
                              option.disabled
                                ? 'cursor-not-allowed text-neutral-400 dark:text-neutral-500'
                                : 'text-neutral-800 hover:bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] dark:text-neutral-100 dark:hover:bg-neutral-800'
                            }`}
                          >
                            <span className="min-w-0 flex-1">
                              <span className="block text-[13px] leading-[18px]">{option.label}</span>
                              {option.description ? (
                                <span className="mt-0.5 block whitespace-nowrap text-[12px] leading-snug text-neutral-400 dark:text-neutral-500">
                                  {option.description}
                                </span>
                              ) : null}
                            </span>
                            {option.id === speed.value ? (
                              <Check className="mt-1 size-3.5 shrink-0 text-neutral-500 dark:text-neutral-400" />
                            ) : null}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {highlightedOption && tooltipPos && (highlightedOption.description || highlightedOption.thinking || highlightedOption.rank) ? (
                    <div
                      id="model-selector-tooltip"
                      className="fixed rounded-lg border border-neutral-200/50 bg-white p-2 shadow-lg dark:border-neutral-700/50 dark:bg-neutral-900"
                      style={{
                        top: tooltipPos.top,
                        left: tooltipPos.left,
                        width: MODEL_SELECTOR_TOOLTIP_WIDTH,
                        zIndex: MODEL_SELECTOR_TOOLTIP_Z_INDEX,
                      }}
                    >
                      <div className="text-[13px] font-medium text-neutral-800 dark:text-neutral-100">
                        {highlightedOption.label}
                      </div>
                      {highlightedOption.rank ? (
                        <div className="text-[11px] font-medium text-blue-600 dark:text-blue-400">
                          {highlightedOption.rank}
                        </div>
                      ) : null}
                      {highlightedOption.description ? (
                        <div className="mt-0.5 text-[12px] leading-relaxed text-neutral-500 dark:text-neutral-400">
                          {highlightedOption.description}
                        </div>
                      ) : null}
                      {highlightedOption.thinking && !highlightedOption.description ? (
                        <div className="mt-0.5 text-[12px] text-neutral-500 dark:text-neutral-400">
                          Extended thinking model
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </>
              ) : useGroupedHarnessMenu ? (
                <>
                  <div
                    id="model-selector-dropdown"
                    role="menu"
                    tabIndex={-1}
                    className="fixed w-[288px] max-w-[calc(100vw-24px)] overflow-hidden rounded-[20px] border border-neutral-200/80 bg-white shadow-lg dark:border-neutral-700/80 dark:bg-neutral-900"
                    style={{
                      top: dropdownPos.openUp ? 'auto' : dropdownPos.top,
                      bottom: dropdownPos.openUp ? window.innerHeight - dropdownPos.top + 4 : 'auto',
                      left: dropdownPos.left,
                      zIndex: MODEL_SELECTOR_DROPDOWN_Z_INDEX,
                    }}
                    onMouseLeave={() => setHighlightedIndex(-1)}
                  >
                    <div className="scrollbar-transparent max-h-[344px] overflow-y-auto px-1.5 py-1.5">
                      {modelGroups.map((group, groupIndex) => {
                        const groupRows = groupedModelMenuRows.filter((row) => row.group.id === group.id)
                        if (groupRows.length === 0) return null
                        const groupFullyDisabled = group.options.length > 0 &&
                          group.options.every((option) => option.disabled)

                        return (
                          <div key={group.id}>
                            {groupIndex > 0 ? (
                              <div className="mx-2 my-1 h-px bg-neutral-200/70 dark:bg-white/10" />
                            ) : null}
                            <div className="flex items-center gap-1.5 px-2.5 pb-1 pt-1.5 text-[12px] leading-4 text-neutral-400 dark:text-neutral-500">
                              {group.icon ? (
                                <span className={`flex size-3.5 items-center justify-center text-neutral-400 dark:text-neutral-500 ${groupFullyDisabled ? 'opacity-40' : ''}`}>
                                  {group.icon}
                                </span>
                              ) : null}
                              <span className="truncate">{group.label}</span>
                            </div>
                            <div className="space-y-0.5">
                              {groupRows.map((row) => {
                                if (row.kind === 'more') {
                                  const activeMoreRow = activeGroupedMoreRowIndex === row.index

                                  return (
                                    <button
                                      key={`${group.id}:more-models`}
                                      ref={(element) => {
                                        itemRefs.current[row.index] = element
                                      }}
                                      type="button"
                                      onClick={() => {
                                        setHighlightedIndex(row.index)
                                        openGroupedMoreRow(row)
                                      }}
                                      onMouseEnter={() => {
                                        setHighlightedIndex(row.index)
                                        openGroupedMoreRow(row)
                                      }}
                                      className={`flex h-9 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-[13px] leading-[18px] text-neutral-800 hover:bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] dark:text-neutral-100 dark:hover:bg-neutral-800 ${
                                        highlightedIndex === row.index || activeMoreRow
                                          ? 'bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] dark:bg-neutral-800'
                                          : ''
                                      }`}
                                    >
                                      <span className="truncate text-left">More Models</span>
                                      <ChevronRight className="size-3.5 shrink-0 text-neutral-400" />
                                    </button>
                                  )
                                }

                                const selectedModel = row.option.id === value
                                const defaultModelSelected = row.option.id === effectiveDefaultModel
                                const showDefaultControl = Boolean(onDefaultModelChange) && !row.option.disabled
                                const shortcutIndex = groupedModelMenuRows
                                  .slice(0, row.index + 1)
                                  .filter((candidate) => candidate.kind === 'model')
                                  .length

                                return (
                                  <div
                                    key={row.option.id}
                                    ref={(element) => {
                                      itemRefs.current[row.index] = element
                                    }}
                                    // aria-disabled instead of the native attribute: a disabled
                                    // button swallows mouse events, so hovering it would never
                                    // fire the onMouseEnter that collapses the More Models flyout.
                                    aria-disabled={row.option.disabled || undefined}
                                    onMouseEnter={() => {
                                      // Disabled rows never take the highlight, but must clear a
                                      // stale one so the previously hovered row doesn't stay dark.
                                      setHighlightedIndex(row.option.disabled ? -1 : row.index)
                                      closeGroupedMoreRow()
                                    }}
                                    className={`group/model-row flex h-9 w-full items-center rounded-lg text-[13px] leading-[18px] ${
                                      row.option.disabled
                                        ? 'cursor-not-allowed text-neutral-400 dark:text-neutral-500'
                                        : `text-neutral-800 hover:bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] dark:text-neutral-100 dark:hover:bg-neutral-800 ${
                                            highlightedIndex === row.index
                                              ? 'bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] dark:bg-neutral-800'
                                              : ''
                                          }`
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      disabled={row.option.disabled}
                                      onClick={() => {
                                        if (row.option.disabled) return
                                        selectModelOption(row.option, {
                                          provider: row.option.provider ?? group.id,
                                          credentialSource: row.option.credentialSource,
                                          groupId: group.id,
                                        })
                                      }}
                                      className="flex h-full min-w-0 flex-1 items-center justify-between gap-2 rounded-lg py-0 pl-2.5 pr-1 text-left disabled:cursor-not-allowed"
                                    >
                                      <span className="flex min-w-0 flex-1 items-center gap-2">
                                        <ModelSelectionIndicator selected={selectedModel} />
                                        <span className="truncate text-left">{row.option.label}</span>
                                      </span>
                                    </button>
                                    {showDefaultControl ? (
                                      <ModelDefaultStar
                                        label={row.option.label}
                                        isDefault={defaultModelSelected}
                                        forceVisible={highlightedIndex === row.index}
                                        onClick={(event) => setDefaultModelOption(event, row.option, {
                                          provider: row.option.provider ?? group.id,
                                          credentialSource: row.option.credentialSource,
                                          groupId: group.id,
                                        })}
                                      />
                                    ) : null}
                                    {shortcutIndex <= 9 ? (
                                      <span className="mr-2.5 w-3 shrink-0 text-right text-[12px] leading-4 text-neutral-400 dark:text-neutral-500">
                                        {shortcutIndex}
                                      </span>
                                    ) : null}
                                  </div>
                                )
                              })}
                            </div>
                          </div>
                        )
                      })}
                    </div>

                    {showGroupedHarnessesRow ? (
                      <>
                        <div className="mx-3 h-px bg-neutral-200/70 dark:bg-white/10" />
                        <div className="px-1.5 pb-1.5 pt-1">
                          <button
                            ref={(element) => {
                              itemRefs.current[addModelsIndex] = element
                            }}
                            type="button"
                            onClick={() => {
                              onOpenSettings?.()
                              setOpen(false)
                              closeGroupedMoreRow()
                            }}
                            onMouseEnter={() => {
                              setHighlightedIndex(addModelsIndex)
                              closeGroupedMoreRow()
                            }}
                            className={`flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-[13px] leading-[18px] text-neutral-500 hover:bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] hover:text-neutral-700 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200 ${
                              highlightedIndex === addModelsIndex
                                ? 'bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200'
                                : ''
                            }`}
                          >
                            <span>{settingsLabel}</span>
                            <ChevronRight className="size-3.5 shrink-0" />
                          </button>
                        </div>
                      </>
                    ) : null}
                  </div>

                  {activeGroupedMoreRow ? (
                    <div
                      id="model-settings-submenu"
                      role="menu"
                      tabIndex={-1}
                      className="fixed rounded-[18px] border border-neutral-200/80 bg-white shadow-lg dark:border-neutral-700/80 dark:bg-neutral-900"
                      style={{
                        ...getGroupedMoreSubmenuStyle(
                          activeGroupedMoreRow.index,
                          MODEL_SELECTOR_GROUPED_MORE_SUBMENU_WIDTH,
                          activeGroupedMoreSubmenuEstimatedHeight,
                        ),
                        maxHeight: activeGroupedMoreSubmenuEstimatedHeight,
                        overflow: 'hidden',
                      }}
                      onMouseLeave={closeGroupedMoreRow}
                    >
                      <div className="px-1.5 py-1.5">
                        <div
                          className="scrollbar-transparent overflow-y-auto"
                          style={{ maxHeight: activeGroupedMoreModelListMaxHeight }}
                        >
                          {activeGroupedMoreRow.entries.map((entry, entryIndex) => {
                            const selectedModel = entry.option.id === value
                            const defaultModelSelected = entry.option.id === effectiveDefaultModel
                            const activeMoreModel = activeGroupedMoreEntryIndex === entryIndex
                            const showDefaultControl = Boolean(onDefaultModelChange) && !entry.option.disabled

                            return (
                              <div
                                key={entry.option.id}
                                onMouseEnter={() => {
                                  setActiveGroupedMoreMenu({
                                    rowIndex: activeGroupedMoreRow.index,
                                    entryIndex,
                                  })
                                }}
                                className={`group/model-row flex h-9 w-full items-center rounded-lg text-[13px] leading-[18px] ${
                                  entry.option.disabled
                                    ? 'cursor-not-allowed text-neutral-400 dark:text-neutral-500'
                                    : `text-neutral-800 hover:bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] dark:text-neutral-100 dark:hover:bg-neutral-800 ${
                                        activeMoreModel ? 'bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] dark:bg-neutral-800' : ''
                                      }`
                                }`}
                              >
                                <button
                                  type="button"
                                  disabled={entry.option.disabled}
                                  onClick={() => selectModelOption(entry.option, {
                                    provider: entry.option.provider ?? activeGroupedMoreRow.group.id,
                                    credentialSource: entry.option.credentialSource,
                                    groupId: activeGroupedMoreRow.group.id,
                                  })}
                                  className="flex h-full min-w-0 flex-1 items-center justify-between gap-2 rounded-lg py-0 pl-2.5 pr-1 text-left disabled:cursor-not-allowed"
                                >
                                  <span className="flex min-w-0 flex-1 items-center gap-2">
                                    <ModelSelectionIndicator selected={selectedModel} />
                                    <span className="truncate text-left">{entry.option.label}</span>
                                  </span>
                                </button>
                                {showDefaultControl ? (
                                  <ModelDefaultStar
                                    label={entry.option.label}
                                    isDefault={defaultModelSelected}
                                    forceVisible={activeMoreModel}
                                    onClick={(event) => setDefaultModelOption(event, entry.option, {
                                      provider: entry.option.provider ?? activeGroupedMoreRow.group.id,
                                      credentialSource: entry.option.credentialSource,
                                      groupId: activeGroupedMoreRow.group.id,
                                    })}
                                  />
                                ) : null}
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    </div>
                  ) : null}

                  {highlightedOption && tooltipPos && (highlightedOption.description || highlightedOption.thinking || highlightedOption.rank) ? (
                    <div
                      id="model-selector-tooltip"
                      className="fixed rounded-lg border border-neutral-200/50 bg-white p-2 shadow-lg dark:border-neutral-700/50 dark:bg-neutral-900"
                      style={{
                        top: tooltipPos.top,
                        left: tooltipPos.left,
                        width: MODEL_SELECTOR_TOOLTIP_WIDTH,
                        zIndex: MODEL_SELECTOR_TOOLTIP_Z_INDEX,
                      }}
                    >
                      <div className="text-[13px] font-medium text-neutral-800 dark:text-neutral-100">
                        {highlightedOption.label}
                      </div>
                      {highlightedOption.rank ? (
                        <div className="text-[11px] font-medium text-blue-600 dark:text-blue-400">
                          {highlightedOption.rank}
                        </div>
                      ) : null}
                      {highlightedOption.description ? (
                        <div className="mt-0.5 text-[12px] leading-relaxed text-neutral-500 dark:text-neutral-400">
                          {highlightedOption.description}
                        </div>
                      ) : null}
                      {highlightedOption.thinking && !highlightedOption.description ? (
                        <div className="mt-0.5 text-[12px] text-neutral-500 dark:text-neutral-400">
                          Extended thinking model
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </>
              ) : (
                <>
                  <div
                    id="model-selector-dropdown"
                    role="menu"
                    tabIndex={-1}
                    className="fixed w-[200px] rounded-[20px] border border-neutral-200/80 bg-white shadow-lg dark:border-neutral-700/80 dark:bg-neutral-900"
                    style={{
                      top: dropdownPos.openUp ? 'auto' : dropdownPos.top,
                      bottom: dropdownPos.openUp ? window.innerHeight - dropdownPos.top + 4 : 'auto',
                      left: dropdownPos.left,
                      zIndex: MODEL_SELECTOR_DROPDOWN_Z_INDEX,
                    }}
                    onMouseLeave={() => setHighlightedIndex(-1)}
                  >
                    <div className="px-2.5 pt-1.5 pb-1">
                      <input
                        ref={searchInputRef}
                        type="text"
                        placeholder="Search models"
                        value={searchQuery}
                        onChange={(event) => setSearchQuery(event.target.value)}
                        onKeyDown={handleSearchKeyDown}
                        className="w-full bg-transparent text-[12px] text-neutral-800 placeholder:text-neutral-500 focus:outline-none dark:text-neutral-100 dark:placeholder:text-neutral-500"
                      />
                    </div>

                    <div className="scrollbar-transparent max-h-[280px] overflow-y-auto px-1 pb-1">
                      {filteredOptions.map((option, index) => {
                        const selectedModel = option.id === value
                        const defaultModelSelected = option.id === effectiveDefaultModel
                        const showDefaultControl = Boolean(onDefaultModelChange) && !option.disabled

                        return (
                          <div
                            key={option.id}
                            ref={(element) => {
                              itemRefs.current[index] = element
                            }}
                            onMouseEnter={() => setHighlightedIndex(index)}
                            className={`group/model-row flex w-full items-center rounded text-[13px] ${
                              option.disabled
                                ? 'cursor-not-allowed text-neutral-400 dark:text-neutral-500'
                                : `text-neutral-700 dark:text-neutral-200 ${
                                    highlightedIndex === index ? 'bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] dark:bg-neutral-800' : ''
                                  }`
                            }`}
                          >
                            <button
                              type="button"
                              disabled={option.disabled}
                              onClick={() => selectModelOption(option)}
                              className="flex min-w-0 flex-1 items-center justify-between gap-1.5 rounded py-[5px] pl-2 pr-1 text-left disabled:cursor-not-allowed"
                            >
                              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                                <ModelSelectionIndicator selected={selectedModel} />
                                <span className="truncate text-left">{option.label}</span>
                                {option.thinking ? (
                                  <Brain className="size-3 flex-shrink-0 text-neutral-400 dark:text-neutral-500" />
                                ) : null}
                              </span>
                            </button>
                            {showDefaultControl ? (
                              <ModelDefaultStar
                                label={option.label}
                                isDefault={defaultModelSelected}
                                forceVisible={highlightedIndex === index}
                                onClick={(event) => setDefaultModelOption(event, option)}
                              />
                            ) : null}
                          </div>
                        )
                      })}
                    </div>

                    {showAddModels ? (
                      <>
                        <div className="mx-2 h-px bg-neutral-200/60 dark:bg-white/10" />
                        <div className="px-1 pb-1 pt-1">
                          <button
                            ref={(element) => {
                              itemRefs.current[addModelsIndex] = element
                            }}
                            type="button"
                            onClick={onOpenSettings}
                            onMouseEnter={() => setHighlightedIndex(addModelsIndex)}
                            className={`flex w-full items-center justify-between rounded px-2 py-[5px] text-[13px] text-neutral-500 dark:text-neutral-400 ${
                              highlightedIndex === addModelsIndex
                                ? 'bg-[#ECEDEF] text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200'
                                : ''
                            }`}
                          >
                            <span>{settingsLabel}</span>
                            <ChevronRight className="size-3 flex-shrink-0" />
                          </button>
                        </div>
                      </>
                    ) : null}
                  </div>

                  {highlightedOption && tooltipPos && (highlightedOption.description || highlightedOption.thinking || highlightedOption.rank) ? (
                    <div
                      id="model-selector-tooltip"
                      className="fixed rounded-lg border border-neutral-200/50 bg-white p-2 shadow-lg dark:border-neutral-700/50 dark:bg-neutral-900"
                      style={{
                        top: tooltipPos.top,
                        left: tooltipPos.left,
                        width: MODEL_SELECTOR_TOOLTIP_WIDTH,
                        zIndex: MODEL_SELECTOR_TOOLTIP_Z_INDEX,
                      }}
                    >
                      <div className="text-[13px] font-medium text-neutral-800 dark:text-neutral-100">
                        {highlightedOption.label}
                      </div>
                      {highlightedOption.rank ? (
                        <div className="text-[11px] font-medium text-blue-600 dark:text-blue-400">
                          {highlightedOption.rank}
                        </div>
                      ) : null}
                      {highlightedOption.description ? (
                        <div className="mt-0.5 text-[12px] leading-relaxed text-neutral-500 dark:text-neutral-400">
                          {highlightedOption.description}
                        </div>
                      ) : null}
                      {highlightedOption.thinking && !highlightedOption.description ? (
                        <div className="mt-0.5 text-[12px] text-neutral-500 dark:text-neutral-400">
                          Extended thinking model
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </>
              )}
            </>,
            document.body,
          )
        : null}
    </div>
  )
}
