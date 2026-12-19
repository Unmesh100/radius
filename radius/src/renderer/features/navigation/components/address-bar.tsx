import React, { useState, useRef, useCallback, useMemo, useEffect, useEffectEvent, useLayoutEffect } from 'react'
import { AnimatePresence, LazyMotion, domAnimation, m } from 'framer-motion'
import { Columns2, Info, Search } from 'lucide-react'
import {
  isBlankUrl,
  parseUrlSegments,
} from '@renderer/features/navigation/lib/url'
import { useCurrentProfile } from '@renderer/features/profiles/hooks/use-current-profile'
import {
  StaticUrlDisplay,
} from '@renderer/features/navigation/components/address-bar-overlays'
import type { PendingPermissionPrompt } from '@renderer/features/permissions/use-permission-prompts'
import BookmarkButton from '@renderer/features/bookmarks/components/bookmark-button'
import Tooltip from '@renderer/components/native-tooltip'
import { useShortcutDisplay } from '@renderer/lib/shortcuts/use-shortcut-display'
import type { UseBookmarkStateResult } from '@renderer/features/bookmarks/hooks/use-bookmark-state'
import type { SiteMenuAction } from '@shared/site-menu/contracts'
import type { PageZoomIndicatorState } from '@shared/page-zoom'
import type { BrowserTab } from '@renderer/features/tabs/runtime/browser-tab-model'
import type { WebContentsHandle } from '@renderer/features/tabs/runtime/tab-manager'
import {
  applySplitWithTabMenuResponse,
  buildSplitWithTabMenuCommands,
  buildSplitWithTabMenuEntries,
} from '@renderer/features/tabs/lib/tab-hover-card-actions'
import {
  ensureFaviconDataUri,
  getCachedFaviconDataUri,
} from '@renderer/shared/lib/favicon-cache'
import { useDragOrClick } from '@renderer/shared/hooks/use-drag-or-click'
import { useUnmountCallback } from '@renderer/shared/hooks/use-unmount-callback'
import { HatGlasses } from '@renderer/shared/icons/hat-glasses'
import { recordBenchmarkEvent } from '@renderer/features/tabs/lib/benchmark-diagnostics'
import type { OmniboxCapableWebContents } from '@renderer/features/navigation/services/renderer-omnibox-chromium-session-service'
import {
  getWindowRendererOmniboxWindowController,
} from '@renderer/features/navigation/services/renderer-omnibox-window-controller'

const OPEN_ACTIVE_SPLIT_MENU_EVENT = 'browser-shell:open-active-split-menu'
const OPEN_ACTIVE_SITE_MENU_EVENT = 'browser-shell:open-active-site-menu'
const ADDRESS_BAR_INACTIVE_HOVER_STYLE = {
  '--address-bar-hover-bg': 'var(--browser-chrome-hover-bg)',
  borderColor: 'transparent',
} as React.CSSProperties
const EMPTY_BROWSER_TABS: BrowserTab[] = []
const LOADING_BAR_START_PROGRESS = 0.06
const LOADING_BAR_MAX_LOADING_PROGRESS = 0.94
const LOADING_BAR_COMPLETE_HIDE_DELAY_MS = 180
const PAGE_ZOOM_INDICATOR_VISIBLE_MS = 650
const ADDRESS_BAR_ROLL_OFFSET_Y_PX = 24
const NATIVE_OMNIBAR_TOP_OVERLAP_PX = 14


function clampLoadingBarProgress(progress: number): number {
  if (!Number.isFinite(progress)) return LOADING_BAR_START_PROGRESS
  return Math.min(1, Math.max(0, progress))
}

type LoadingBarState = {
  visible: boolean
  progress: number
  completing: boolean
  runId: number
  lastIsLoading: boolean
  lastClampedLoadProgress: number
  lastNormalizedLoadProgress: number
}

function initialLoadingBarState(): LoadingBarState {
  return {
    visible: false,
    progress: 0,
    completing: false,
    runId: 0,
    lastIsLoading: false,
    lastClampedLoadProgress: 0,
    lastNormalizedLoadProgress: LOADING_BAR_START_PROGRESS,
  }
}

function copyAddressBarUrl(event: React.ClipboardEvent<HTMLInputElement>, value: string): void {
  const trimmed = value.trim()
  if (!trimmed || trimmed === 'about:blank') return
  event.clipboardData.setData('text/plain', trimmed)
  event.preventDefault()
}

// Native omnibox browser orchestration lives in renderer-window services. The
// supported native single-pane host is registered by the native application
// controller; this component contributes only explicit split/page-popup/legacy
// focus ports and optional Objective-C++ fallback geometry. Integrated Swift
// geometry is AppKit-owned.
type SecurityCapableWebContents = WebContentsHandle & {
  security?: {
    getThreatProtectionState?: () => Promise<{
      enabled?: boolean
      rules?: unknown[]
      allowRules?: unknown[]
      lookalikeTargets?: unknown[]
      visitedLookalikeTargets?: unknown[]
    }>
    pruneExpiredThreatRules?: () => Promise<number>
    pruneExpiredThreatAllowRules?: () => Promise<number>
  }
}

// Single icon button that doubles as:
//   1. The site-info / site-settings menu trigger (renderer-side React popover).
//   2. The anchor for the native macOS NSPopover used by `cv.permissions`.
//
// Both surfaces should originate from the same icon so the user never sees the
// permission popover anchored to a different chrome element than the site
// menu. Reports its rect via `registerPermissionAnchor` whenever a permission
// is pending and re-measures on layout / resize / hover state changes.
function SiteSettingsIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 256 256"
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <path d="M40,88H73a32,32,0,0,0,62,0h81a8,8,0,0,0,0-16H135a32,32,0,0,0-62,0H40a8,8,0,0,0,0,16Zm64-24A16,16,0,1,1,88,80,16,16,0,0,1,104,64ZM216,168H199a32,32,0,0,0-62,0H40a8,8,0,0,0,0,16h97a32,32,0,0,0,62,0h17a8,8,0,0,0,0-16Zm-48,24a16,16,0,1,1,16-16A16,16,0,0,1,168,192Z" />
    </svg>
  )
}

interface SiteMenuTriggerButtonProps {
  variant?: 'browser' | 'page-popup'
  pendingPermission: PendingPermissionPrompt | null
  privateBrowsing?: boolean
  registerPermissionAnchor?: (rect: DOMRect | null) => void
  siteMenuOpen: boolean
  onClick: () => void
}
const SiteMenuTriggerButton = React.forwardRef<HTMLButtonElement, SiteMenuTriggerButtonProps>(
  function SiteMenuTriggerButton(
    {
      variant = 'browser',
      pendingPermission,
      privateBrowsing = false,
      registerPermissionAnchor,
      siteMenuOpen,
      onClick,
    },
    ref,
  ) {
    const localRef = useRef<HTMLButtonElement | null>(null)
    const setRefs = useCallback(
      (node: HTMLButtonElement | null) => {
        localRef.current = node
        if (typeof ref === 'function') ref(node)
        else if (ref) ref.current = node
      },
      [ref],
    )

    useLayoutEffect(() => {
      if (!pendingPermission || !registerPermissionAnchor) return
      const node = localRef.current
      if (!node) {
        registerPermissionAnchor(null)
        return
      }
      registerPermissionAnchor(node.getBoundingClientRect())
      return () => registerPermissionAnchor(null)
    }, [pendingPermission, registerPermissionAnchor])

    const baseAriaLabel = pendingPermission
      ? `${pendingPermission.kind} permission requested for ${pendingPermission.host}`
      : 'Site settings'
    const ariaLabel = privateBrowsing ? `${baseAriaLabel} (private browsing)` : baseAriaLabel

    return (
      <Tooltip title={ariaLabel}>
        <button
          ref={setRefs}
          type="button"
          aria-label={ariaLabel}
          aria-haspopup="menu"
          aria-expanded={siteMenuOpen}
          className={`relative flex h-6 w-6 items-center justify-center rounded-md border border-transparent bg-transparent text-[var(--theme-fg-muted)] transition-colors hover:bg-[var(--browser-chrome-hover-bg)] hover:text-[var(--theme-fg-primary)] ${
            siteMenuOpen ? 'bg-[var(--browser-chrome-hover-bg)] text-[var(--theme-fg-primary)]' : ''
          }`}
          onMouseDown={(event) => {
            event.preventDefault()
            event.stopPropagation()
          }}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            onClick()
          }}
        >
          {variant === 'page-popup' ? (
            <Info className="size-[16px]" strokeWidth={2.1} />
          ) : (
            <SiteSettingsIcon className="size-[16px]" />
          )}
          {privateBrowsing ? (
            <span className="browser-private-site-badge" aria-hidden="true">
              <HatGlasses size={9} strokeWidth={2.1} />
            </span>
          ) : null}
        </button>
      </Tooltip>
    )
  },
)

interface AddressBarProps {
  url: string
  displayTitle?: string | null
  displaySubtitle?: string | null
  displayPathLabel?: string | null
  displayPathLabelTrailingSlash?: boolean
  isLoading: boolean
  loadProgress?: number
  pageZoomIndicator?: PageZoomIndicatorState | null
  onSubmit: (value: string) => void
  webContents?: WebContentsHandle | null
  /**
   * Active permission prompt, if any. When set the address bar renders a
   * small indicator icon at the right of the URL field; the native
   * NSPopover anchors to that icon via `registerPermissionAnchor`.
   */
  pendingPermission?: PendingPermissionPrompt | null
  registerPermissionAnchor?: (rect: DOMRect | null) => void
  // Site-menu wiring. Optional so address-bar consumers without a contentview
  // (rare, but possible during tear-out adoption) keep working.
  onCopyLink?: () => Promise<void> | void
  onShare?: () => Promise<void> | void
  onClearCache?: () => Promise<void> | void
  onClearCookies?: () => Promise<void> | void
  onOpenAdvancedSettings?: () => void
  getAdsBlocked?: () => Promise<boolean>
  setAdsBlocked?: (blocked: boolean) => Promise<void>
  getAutoPipEnabled?: () => Promise<boolean>
  setAutoPipEnabled?: (enabled: boolean) => Promise<void>
  bookmark?: UseBookmarkStateResult
  tabs?: BrowserTab[]
  getTabs?: () => readonly BrowserTab[]
  activeTabId?: number | null
  splitMenuSourceTabId?: number | null
  splitMenuExcludedTabIds?: readonly number[]
  onPopoverPreviewTab?: (tabId: number | null) => void
  onSplitWithTab?: (tabId: number) => Promise<void> | void
  onSplitWithNewTab?: () => Promise<void> | void
  onMoveSplitLeft?: (tabId?: number | null) => Promise<void> | void
  onMoveSplitRight?: (tabId?: number | null) => Promise<void> | void
  onAddLeftSplit?: (tabId?: number | null) => Promise<void> | void
  onAddRightSplit?: (tabId?: number | null) => Promise<void> | void
  onSeparateSplitTab?: (tabId?: number | null) => Promise<void> | void
  chromeVariant?: 'browser' | 'page-popup'
  alwaysShowSiteInfo?: boolean
  showBookmarkAction?: boolean
  showSplitAction?: boolean
  shortcutsEnabled?: boolean
}

type AddressBarRenderCauseInputs = Record<string, unknown>

function useAddressBarRenderCauseDiagnostics(inputs: AddressBarRenderCauseInputs): void {
  const previousInputsRef = useRef<AddressBarRenderCauseInputs | null>(null)
  if (window.browserShell?.isTestBridgeEnabled !== true) {
    previousInputsRef.current = inputs
    return
  }
  const previousInputs = previousInputsRef.current

  if (previousInputs === null) {
    recordBenchmarkEvent('addressBar.render.cause.initial')
  } else {
    let changed = false
    for (const [key, value] of Object.entries(inputs)) {
      if (previousInputs[key] === value) continue
      changed = true
      recordBenchmarkEvent(`addressBar.render.cause.${key}`)
    }
    if (!changed) {
      recordBenchmarkEvent('addressBar.render.cause.noTrackedInput')
    }
  }

  previousInputsRef.current = inputs
}

function AddressBar({
  url,
  displayTitle = null,
  displaySubtitle = null,
  displayPathLabel = null,
  displayPathLabelTrailingSlash = false,
  isLoading,
  loadProgress = isLoading ? LOADING_BAR_START_PROGRESS : 1,
  pageZoomIndicator = null,
  onSubmit,
  webContents,
  pendingPermission = null,
  registerPermissionAnchor,
  onCopyLink,
  onShare,
  onClearCache,
  onClearCookies,
  onOpenAdvancedSettings,
  getAdsBlocked,
  setAdsBlocked,
  getAutoPipEnabled,
  setAutoPipEnabled,
  bookmark,
  tabs = EMPTY_BROWSER_TABS,
  getTabs,
  activeTabId = null,
  splitMenuSourceTabId,
  splitMenuExcludedTabIds,
  onPopoverPreviewTab,
  onSplitWithTab,
  onSplitWithNewTab,
  onMoveSplitLeft,
  onMoveSplitRight,
  onAddLeftSplit,
  onAddRightSplit,
  onSeparateSplitTab,
  chromeVariant = 'browser',
  alwaysShowSiteInfo = false,
  showBookmarkAction = true,
  showSplitAction = true,
  shortcutsEnabled = true,
}: AddressBarProps) {
  const isPagePopupChrome = chromeVariant === 'page-popup'
  const [isHovered, setIsHovered] = useState(false)
  const [loadingBarState, setLoadingBarState] = useState<LoadingBarState>(initialLoadingBarState)
  const [visibleZoomIndicator, setVisibleZoomIndicator] = useState<PageZoomIndicatorState | null>(null)
  const [siteMenuOpen, setSiteMenuOpen] = useState(false)
  const [splitMenuOpen, setSplitMenuOpen] = useState(false)
  const [bookmarkPopoverActive, setBookmarkPopoverActive] = useState(false)
  const siteMenuButtonRef = useRef<HTMLButtonElement>(null)
  const splitMenuButtonRef = useRef<HTMLButtonElement>(null)
  const bookmarkAvailable = showBookmarkAction && Boolean(bookmark)
  const splitActionAvailable = showSplitAction
  const siteMenuAvailable = Boolean(
    onCopyLink
      && onShare
      && onClearCache
      && onClearCookies
      && onOpenAdvancedSettings
      && getAdsBlocked
      && setAdsBlocked
      && getAutoPipEnabled
      && setAutoPipEnabled,
  )

  const inputRef = useRef<HTMLInputElement>(null)
  const currentProfile = useCurrentProfile()
  const privateBrowsing = currentProfile?.offTheRecord === true
  const rightPaddingClass = pendingPermission
    ? isPagePopupChrome
      ? 'pl-3.5 pr-3'
      : 'pl-3.5 pr-41'
    : isPagePopupChrome
      ? 'pl-3.5 pr-3'
      : bookmarkAvailable || splitActionAvailable
        ? 'pl-3.5 pr-28'
        : alwaysShowSiteInfo
          ? 'pl-3.5 pr-10'
          : 'pl-3.5 pr-28'
  const addressBarRootRef = useRef<HTMLDivElement>(null)
  const nativeOmniboxSurfaceOwnerRef = useRef<object | null>(null)
  if (!nativeOmniboxSurfaceOwnerRef.current) nativeOmniboxSurfaceOwnerRef.current = {}
  const nativeOmniboxSurfaceOwner = nativeOmniboxSurfaceOwnerRef.current
  const nativeOmniboxWindowController = getWindowRendererOmniboxWindowController()
  const clampedLoadProgress = clampLoadingBarProgress(loadProgress)
  const normalizedLoadProgress = Math.min(
    LOADING_BAR_MAX_LOADING_PROGRESS,
    Math.max(LOADING_BAR_START_PROGRESS, clampedLoadProgress),
  )

  if (
    loadingBarState.lastIsLoading !== isLoading ||
    loadingBarState.lastClampedLoadProgress !== clampedLoadProgress ||
    loadingBarState.lastNormalizedLoadProgress !== normalizedLoadProgress
  ) {
    const nextLoadingBarState: LoadingBarState = {
      ...loadingBarState,
      lastIsLoading: isLoading,
      lastClampedLoadProgress: clampedLoadProgress,
      lastNormalizedLoadProgress: normalizedLoadProgress,
    }
    if (isLoading) {
      const shouldStartNewRun = !loadingBarState.visible || loadingBarState.completing
      nextLoadingBarState.visible = true
      nextLoadingBarState.runId = shouldStartNewRun
        ? loadingBarState.runId + 1
        : loadingBarState.runId
      nextLoadingBarState.progress = shouldStartNewRun
        ? normalizedLoadProgress
        : Math.max(loadingBarState.progress, normalizedLoadProgress)
      nextLoadingBarState.completing = false
    } else {
      const shouldComplete = loadingBarState.progress > 0 && clampedLoadProgress > 0
      nextLoadingBarState.visible = shouldComplete
      nextLoadingBarState.progress = shouldComplete ? 1 : loadingBarState.progress
      nextLoadingBarState.completing = shouldComplete
    }
    setLoadingBarState(nextLoadingBarState)
  }

  useEffect(() => {
    if (isLoading || !loadingBarState.visible || !loadingBarState.completing) return undefined
    const hideTimer = window.setTimeout(() => {
      setLoadingBarState((current) => {
        if (!current.completing) return current
        return {
          ...current,
          visible: false,
          completing: false,
        }
      })
    }, LOADING_BAR_COMPLETE_HIDE_DELAY_MS)

    return () => window.clearTimeout(hideTimer)
  }, [isLoading, loadingBarState.completing, loadingBarState.visible])

  useEffect(() => {
    if (!pageZoomIndicator) return undefined
    setVisibleZoomIndicator(pageZoomIndicator)
    const hideTimer = window.setTimeout(() => {
      setVisibleZoomIndicator((current) => {
        if (current?.sequence !== pageZoomIndicator.sequence) return current
        return null
      })
    }, PAGE_ZOOM_INDICATOR_VISIBLE_MS)

    return () => window.clearTimeout(hideTimer)
  }, [pageZoomIndicator])

  const readTabs = useCallback(
    () => getTabs?.() ?? tabs,
    [getTabs, tabs],
  )


  const segments = useMemo(() => parseUrlSegments(url), [url])
  const dispatchSiteMenuAction = useCallback(
    async (action: SiteMenuAction | null) => {
      if (!action) return
      switch (action) {
        case 'share':
          await onShare?.()
          return
        case 'copy-link':
          await onCopyLink?.()
          return
        case 'toggle-ads': {
          if (!getAdsBlocked || !setAdsBlocked) return
          const current = await getAdsBlocked()
          await setAdsBlocked(!current)
          return
        }
        case 'toggle-auto-pip': {
          if (!getAutoPipEnabled || !setAutoPipEnabled) return
          const current = await getAutoPipEnabled()
          await setAutoPipEnabled(!current)
          return
        }
        case 'clear-cache':
          await onClearCache?.()
          return
        case 'clear-cookies':
          await onClearCookies?.()
          return
        case 'open-advanced-settings':
          onOpenAdvancedSettings?.()
          return
        case 'open-threat-protection-settings':
          onSubmit('radius://settings/security')
          return
        case 'prune-expired-threat-rules': {
          const security = (webContents as SecurityCapableWebContents | null)?.security
          if (!security) return
          try {
            await security.pruneExpiredThreatRules?.()
            await security.pruneExpiredThreatAllowRules?.()
          } catch (error) {
            console.error('[address-bar] prune expired threat rules failed', error)
          }
          return
        }
        case 'show-certificate': {
          try {
            const result = await window.browserShell.showSiteCertificatePanel({ url })
            if (!result.shown) {
              console.warn('[address-bar] certificate panel not shown', result.reason)
            }
          } catch (error) {
            console.error('[address-bar] certificate panel failed', error)
          }
          return
        }
      }
    },
    [
      getAdsBlocked,
      getAutoPipEnabled,
      onClearCache,
      onClearCookies,
      onCopyLink,
      onOpenAdvancedSettings,
      onSubmit,
      onShare,
      setAdsBlocked,
      setAutoPipEnabled,
      url,
      webContents,
    ],
  )

  const handleOpenSplitMenu = useCallback(async () => {
    if (splitMenuOpen) return
    const node = splitMenuButtonRef.current ?? addressBarRootRef.current
    if (!node) return

    const currentTabs = readTabs()
    const sourceTabId = splitMenuSourceTabId ?? activeTabId
    if (sourceTabId === null) return
    const tabIdsToExclude =
      splitMenuExcludedTabIds && splitMenuExcludedTabIds.length > 0
        ? splitMenuExcludedTabIds
        : [sourceTabId]
    const excludedTabIds = new Set(tabIdsToExclude)
    const faviconPromises: Promise<string | null>[] = []
    for (const tab of currentTabs) {
      if (excludedTabIds.has(tab.tabId)) continue
      faviconPromises.push(ensureFaviconDataUri(tab.favicons[0]))
    }
    await Promise.all(faviconPromises)

    const rect = node.getBoundingClientRect()
    const promptId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `split-with-tab:${crypto.randomUUID()}`
        : `split-with-tab:${Math.random().toString(36).slice(2)}-${Date.now()}`
    const unsubscribePreview = onPopoverPreviewTab
      ? window.browserShell.onTabSearchHoverPreview((payload) => {
          if (payload.promptId !== promptId) return
          onPopoverPreviewTab(payload.tabId)
        })
      : null

    setSplitMenuOpen(true)
    try {
      const response = await window.browserShell.showSplitWithTabMenu({
        promptId,
        anchorRect: {
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height,
        },
        tabs: buildSplitWithTabMenuEntries(
          sourceTabId,
          currentTabs,
          getCachedFaviconDataUri,
          excludedTabIds,
        ),
        commands: buildSplitWithTabMenuCommands(sourceTabId, splitMenuExcludedTabIds),
      })
      await applySplitWithTabMenuResponse(response, sourceTabId, {
        splitSourceWithExistingTab: async (_sourceTabId, selectedTabId) => {
          await onSplitWithTab?.(selectedTabId)
        },
        splitSourceWithNewTab: async () => {
          await onSplitWithNewTab?.()
        },
        addSplit: async (tabId, direction) => {
          if (direction === 'left') await onAddLeftSplit?.(tabId)
          else await onAddRightSplit?.(tabId)
        },
        moveSplit: async (tabId, direction) => {
          if (direction === 'left') await onMoveSplitLeft?.(tabId)
          else await onMoveSplitRight?.(tabId)
        },
        separateSplit: async (tabId) => {
          await onSeparateSplitTab?.(tabId)
        },
      })
    } catch (error) {
      console.error('[address-bar] split-with-tab menu failed', error)
    } finally {
      unsubscribePreview?.()
      onPopoverPreviewTab?.(null)
      setSplitMenuOpen(false)
    }
  }, [
    activeTabId,
    onPopoverPreviewTab,
    onAddLeftSplit,
    onAddRightSplit,
    onMoveSplitLeft,
    onMoveSplitRight,
    onSeparateSplitTab,
    onSplitWithNewTab,
    onSplitWithTab,
    readTabs,
    splitMenuExcludedTabIds,
    splitMenuOpen,
    splitMenuSourceTabId,
  ])

  useEffect(() => {
    const handleOpenActiveSplitMenu = () => {
      if (!shortcutsEnabled) return
      void handleOpenSplitMenu()
    }
    window.addEventListener(OPEN_ACTIVE_SPLIT_MENU_EVENT, handleOpenActiveSplitMenu)
    return () => {
      window.removeEventListener(OPEN_ACTIVE_SPLIT_MENU_EVENT, handleOpenActiveSplitMenu)
    }
  }, [handleOpenSplitMenu, shortcutsEnabled])

  const handleOpenSiteMenu = useCallback(async () => {
    if (!siteMenuAvailable) return
    const node = siteMenuButtonRef.current
    if (!node) return
    const rect = node.getBoundingClientRect()
    const screenX = Math.round(window.screenX + rect.left)
    const screenY = Math.round(window.screenY + rect.bottom + 4)

    let host = ''
    let secure = false
    try {
      const parsed = new URL(url)
      host = parsed.hostname
      secure = parsed.protocol === 'https:' || parsed.protocol === 'wss:'
    } catch {
      // Leave defaults for unparseable URLs (e.g. about:blank).
    }

    let adsBlocked = false
    try {
      adsBlocked = (await getAdsBlocked?.()) ?? false
    } catch {
      adsBlocked = false
    }

    let autoPip = false
    try {
      autoPip = (await getAutoPipEnabled?.()) ?? false
    } catch {
      autoPip = false
    }

    let threatProtection:
      | {
          enabled: boolean
          threatRuleCount: number
          allowRuleCount: number
          lookalikeTargetCount: number
          visitedLookalikeTargetCount: number
        }
      | undefined
    try {
      const state = await (webContents as SecurityCapableWebContents | null)
        ?.security
        ?.getThreatProtectionState?.()
      if (state) {
        threatProtection = {
          enabled: Boolean(state.enabled),
          threatRuleCount: Array.isArray(state.rules) ? state.rules.length : 0,
          allowRuleCount: Array.isArray(state.allowRules) ? state.allowRules.length : 0,
          lookalikeTargetCount: Array.isArray(state.lookalikeTargets) ? state.lookalikeTargets.length : 0,
          visitedLookalikeTargetCount: Array.isArray(state.visitedLookalikeTargets)
            ? state.visitedLookalikeTargets.length
            : 0,
        }
      }
    } catch {
      threatProtection = undefined
    }

    setSiteMenuOpen(true)
    try {
      const result = await window.browserShell.showSiteMenu({
        url,
        host,
        secure,
        adsBlocked,
        autoPip,
        threatProtection,
        screenX,
        screenY,
      })
      await dispatchSiteMenuAction(result?.action ?? null)
    } catch (error) {
      console.error('[address-bar] site menu failed', error)
    } finally {
      setSiteMenuOpen(false)
    }
  }, [dispatchSiteMenuAction, getAdsBlocked, getAutoPipEnabled, siteMenuAvailable, url, webContents])

  const handleOpenActiveSiteMenu = useEffectEvent(() => {
    if (shortcutsEnabled && !siteMenuOpen) void handleOpenSiteMenu()
  })
  useEffect(() => {
    window.addEventListener(OPEN_ACTIVE_SITE_MENU_EVENT, handleOpenActiveSiteMenu)
    return () => window.removeEventListener(OPEN_ACTIVE_SITE_MENU_EVENT, handleOpenActiveSiteMenu)
  }, [])

  useLayoutEffect(() => {
    nativeOmniboxWindowController.update(nativeOmniboxSurfaceOwner, {
      acceptsFocusRequests: shortcutsEnabled,
      activeTabId,
      blurAddressInput: () => inputRef.current?.blur(),
      currentUrl: url,
      displaySubtitle,
      displayTitle,
      enabled: !isPagePopupChrome,
      focusFallback: () => {
        const input = inputRef.current
        if (!input) return false
        input.focus({ preventScroll: true })
        input.select()
        return document.activeElement === input
      },
      measureLegacyFallbackPresentation: () => {
        const node = addressBarRootRef.current
        if (!node || !window.browserShell?.showOmnibarOverlay) return null
        const rect = node.getBoundingClientRect()
        const rootStyles = getComputedStyle(document.documentElement)
        const frameStyles = getComputedStyle(node)
        return {
          accentColor:
            frameStyles.getPropertyValue('--profile-loader-color').trim() ||
            frameStyles.getPropertyValue('--profile-color').trim() ||
            rootStyles.getPropertyValue('--theme-accent').trim() ||
            undefined,
          anchorRect: {
            x: rect.left - 32,
            y: Math.max(0, rect.top - NATIVE_OMNIBAR_TOP_OVERLAP_PX),
            width: rect.width + 32,
            height: 456,
          },
        }
      },
      webContents: webContents as OmniboxCapableWebContents | null,
    })
  }, [
    activeTabId,
    displaySubtitle,
    displayTitle,
    isPagePopupChrome,
    nativeOmniboxSurfaceOwner,
    nativeOmniboxWindowController,
    shortcutsEnabled,
    url,
    webContents,
  ])

  useUnmountCallback(() => {
    nativeOmniboxWindowController.release(nativeOmniboxSurfaceOwner, 'unmount')
  })
  // Click vs drag classifier on the URL bar surface. A short press
  // opens the omnibar (same as the existing focus path); a press that
  // moves past the threshold hands off to AppKit's native window drag
  // so the user can reposition the window. We deliberately drive the
  // omnibar from this `onClick` rather than the input's `onFocus` so a
  // drag never accidentally pops the overlay before the gesture is
  // classified. Keyboard focus uses the same window-level host.
  const { onPointerDown: handleSurfacePointerDown } = useDragOrClick({
    onClick: () => {
      void nativeOmniboxWindowController.activateSurface(nativeOmniboxSurfaceOwner)
    },
    onDragStart: ({ screenX, screenY }) => {
      void window.browserShell.beginWindowDrag({ screenX, screenY })
    },
  })

  const addressBarVisuallyHovered = isHovered || bookmarkPopoverActive
  const addressBarBackgroundClass = addressBarVisuallyHovered
    ? 'bg-[var(--address-bar-hover-bg)]'
    : 'bg-transparent group-hover:bg-[var(--address-bar-hover-bg)]'

  const addressBarSurfaceStyle = useMemo<React.CSSProperties>(
    () => ADDRESS_BAR_INACTIVE_HOVER_STYLE,
    [],
  )
  const showActionIcons =
    !isPagePopupChrome
    && (alwaysShowSiteInfo ||
      addressBarVisuallyHovered ||
      siteMenuOpen ||
      splitMenuOpen ||
      Boolean(pendingPermission))
  const addressBarFocusShortcut = useShortcutDisplay('address-bar.focus') ?? '⌘L'
  const showAddressBarFocusHint =
    !showActionIcons &&
    !isPagePopupChrome &&
    shortcutsEnabled &&
    !visibleZoomIndicator

  useAddressBarRenderCauseDiagnostics({
    url,
    displayTitle,
    displaySubtitle,
    displayPathLabel,
    displayPathLabelTrailingSlash,
    isLoading,
    pageZoomIndicator,
    onSubmit,
    webContents,
    pendingPermission,
    registerPermissionAnchor,
    onCopyLink,
    onShare,
    onClearCache,
    onClearCookies,
    onOpenAdvancedSettings,
    getAdsBlocked,
    setAdsBlocked,
    getAutoPipEnabled,
    setAutoPipEnabled,
    bookmark,
    tabs,
    getTabs,
    activeTabId,
    splitMenuSourceTabId,
    splitMenuExcludedTabIds,
    onPopoverPreviewTab,
    onSplitWithTab,
    onSplitWithNewTab,
    chromeVariant,
    shortcutsEnabled,
    isHovered,
    bookmarkPopoverActive,
    addressBarVisuallyHovered,
    siteMenuOpen,
    splitMenuOpen,
    segments,
    addressBarSurfaceStyle,
  })

  const addressBarSurface = (
    <>
      <div
        className={`relative z-20 flex select-none items-center overflow-hidden border transition-colors ${
          isPagePopupChrome
            ? 'h-[33px] rounded-none border-transparent bg-transparent'
            : `h-[31px] rounded-[9px] ${addressBarBackgroundClass}`
        }`}
        style={addressBarSurfaceStyle}
        onPointerDown={handleSurfacePointerDown}
        // Marker so the parent BrowserTopBar gesture's tree walk
        // skips when the press starts on us — this surface owns its
        // own click-vs-drag classifier (above) and we don't want both
        // gestures racing the same `pointerdown`.
        data-no-window-drag
      >
        <LazyMotion features={domAnimation}>
          <AnimatePresence initial={false}>
            {loadingBarState.visible && (
              <m.div
                key={`loading-${loadingBarState.runId}`}
                className="pointer-events-none absolute inset-0 z-0"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, transition: { duration: 0.16, ease: 'easeOut' } }}
                transition={{ opacity: { duration: 0.12, ease: 'easeOut' } }}
              >
                <m.div
                  className="absolute inset-y-0 left-0 w-full"
                  initial={{ scaleX: 0 }}
                  animate={{ scaleX: loadingBarState.progress }}
                  transition={{ scaleX: { duration: 0.28, ease: [0.2, 0, 0, 1] } }}
                  style={{
                    transformOrigin: 'left center',
                    background:
                      'linear-gradient(90deg, color-mix(in srgb, var(--profile-loader-color, var(--profile-color)) 18%, transparent) 0%, color-mix(in srgb, var(--profile-loader-color, var(--profile-color)) 24%, transparent) 72%, transparent 100%)',
                    boxShadow:
                      'inset 0 -1.5px 0 color-mix(in srgb, var(--profile-loader-color, var(--profile-color)) 36%, transparent)',
                    maskImage: 'linear-gradient(90deg, #000 0%, #000 calc(100% - 72px), transparent 100%)',
                    WebkitMaskImage:
                      'linear-gradient(90deg, #000 0%, #000 calc(100% - 72px), transparent 100%)',
                  }}
                />
              </m.div>
            )}
          </AnimatePresence>
        </LazyMotion>

        <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
          <LazyMotion features={domAnimation}>
            <AnimatePresence initial={false}>
              {visibleZoomIndicator ? (
                <m.div
                  key={`zoom-${visibleZoomIndicator.sequence}`}
                  className="absolute inset-0 flex items-center gap-1.5 pl-3.5 pr-28 text-[13px] font-medium leading-none text-(--theme-fg-primary)"
                  initial={{ y: ADDRESS_BAR_ROLL_OFFSET_Y_PX }}
                  animate={{ y: 0 }}
                  exit={{
                    y: -ADDRESS_BAR_ROLL_OFFSET_Y_PX,
                    transition: { duration: 0.16, ease: [0.2, 0, 0, 1] },
                  }}
                  transition={{
                    y: { duration: 0.16, ease: [0.2, 0, 0, 1] },
                  }}
                >
                  <span
                    className="flex size-[15px] items-center justify-center text-(--theme-fg-muted)"
                  >
                    <Search className="size-[15px]" strokeWidth={2.2} aria-hidden="true" />
                  </span>
                  <span>{visibleZoomIndicator.zoomPercent}%</span>
                </m.div>
              ) : (
                <m.div
                  key="address"
                  className="absolute inset-0"
                  initial={{ y: ADDRESS_BAR_ROLL_OFFSET_Y_PX }}
                  animate={{ y: 0 }}
                  exit={{
                    y: -ADDRESS_BAR_ROLL_OFFSET_Y_PX,
                    transition: { duration: 0.16, ease: [0.2, 0, 0, 1] },
                  }}
                  transition={{
                    y: { duration: 0.16, ease: [0.2, 0, 0, 1] },
                  }}
                >
                  <StaticUrlDisplay
                    displayTitle={displayTitle}
                    displaySubtitle={displaySubtitle}
                    displayPathLabel={displayPathLabel}
                    displayPathLabelTrailingSlash={displayPathLabelTrailingSlash}
                    url={url}
                    segments={segments}
                    isHovered={addressBarVisuallyHovered}
                    variant={chromeVariant}
                  />
                </m.div>
              )}
            </AnimatePresence>
          </LazyMotion>
        </div>

        <input
          ref={inputRef}
          aria-label="Address bar"
          // `select-none` + `selection:bg-transparent` suppress the
          // browser's text-selection highlight that would otherwise
          // streak across the bar while the user press-and-drags it
          // to reposition the window. The input renders transparent
          // text anyway (StaticUrlDisplay shows the visible URL on a
          // sibling layer); copying the address goes through the site
          // menu's "Copy Link" action.
          className={`absolute inset-0 z-0 h-full w-full select-none bg-transparent text-[13px] text-transparent outline-none placeholder:text-(--theme-fg-disabled) selection:bg-transparent transition-[padding] duration-100 ease-out ${rightPaddingClass}`}
          value={url}
          onCopy={(event) => copyAddressBarUrl(event, url)}
          placeholder={isBlankUrl(url) ? 'Search or enter URL' : ''}
          readOnly
          tabIndex={isPagePopupChrome ? -1 : undefined}
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="none"
        />

        <div
          aria-hidden="true"
          className={`pointer-events-none absolute right-3 top-1/2 z-20 -translate-y-1/2 select-none whitespace-nowrap text-[11px] leading-4 text-(--theme-fg-disabled) transition-opacity duration-100 ease-out ${
            showAddressBarFocusHint ? 'opacity-100' : 'opacity-0'
          }`}
        >
          {addressBarFocusShortcut} to focus
        </div>

        <div
          className={`absolute right-1.5 top-1/2 z-20 flex -translate-y-1/2 items-center gap-0.5 transition-opacity duration-100 ease-out ${
            showActionIcons ? 'opacity-100' : 'pointer-events-none opacity-0'
          }`}
          aria-hidden={!showActionIcons}
        >
          {showBookmarkAction && bookmark ? (
            <BookmarkButton
              {...bookmark}
              anchorActive={shortcutsEnabled}
              onPopoverActiveChange={setBookmarkPopoverActive}
            />
          ) : null}
          {showSplitAction ? (
            <Tooltip title="Split with tab" shortcutId="tabs.split">
              <button
                ref={splitMenuButtonRef}
                type="button"
                aria-label="Split with tab"
                aria-haspopup="menu"
                aria-expanded={splitMenuOpen}
                className={`flex h-6 w-6 items-center justify-center rounded-md border border-transparent bg-transparent text-(--theme-fg-muted) transition-colors hover:bg-(--browser-chrome-hover-bg) hover:text-(--theme-fg-primary) ${
                  splitMenuOpen ? 'bg-(--browser-chrome-hover-bg) text-(--theme-fg-primary)' : ''
                }`}
                onMouseDown={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                }}
                onClick={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  void handleOpenSplitMenu()
                }}
              >
                <Columns2 className="h-[16px] w-[20px]" strokeWidth={1} />
              </button>
            </Tooltip>
          ) : null}
          {!isPagePopupChrome && siteMenuAvailable && (
            <SiteMenuTriggerButton
              ref={siteMenuButtonRef}
              variant={chromeVariant}
              pendingPermission={pendingPermission}
              privateBrowsing={privateBrowsing}
              registerPermissionAnchor={registerPermissionAnchor}
              siteMenuOpen={siteMenuOpen}
              onClick={() => {
                void handleOpenSiteMenu()
              }}
            />
          )}
        </div>

      </div>

    </>
  )

  return (
    <div
      ref={addressBarRootRef}
      className="relative group w-full"
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      <div className="group w-full">
        {addressBarSurface}
      </div>
    </div>
  )
}

export default React.memo(AddressBar)
