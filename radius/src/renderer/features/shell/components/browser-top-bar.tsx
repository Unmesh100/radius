import React from 'react'
import { RotateCw, SquareTerminal, X } from 'lucide-react'
import AddressBar from '@renderer/features/navigation/components/address-bar'
import BookmarksBar, { type BookmarkBarItem } from '@renderer/features/bookmarks/components/bookmarks-bar'
import { ExtensionActionToolbar } from '@renderer/features/browser-extensions/components/extension-action-toolbar'
import type { PendingPermissionPrompt } from '@renderer/features/permissions/use-permission-prompts'
import type { UseBookmarkStateResult } from '@renderer/features/bookmarks/hooks/use-bookmark-state'
import Tooltip from '@renderer/components/native-tooltip'
import { useBrowserShortcut } from '@renderer/lib/shortcuts/use-browser-shortcut'
import { useDragOrClick } from '@renderer/shared/hooks/use-drag-or-click'
import type { BrowserTab } from '@renderer/features/tabs/hooks/use-contentview-runtime'
import type { WebContentsHandle } from '@renderer/features/tabs/lib/tab-manager'
import type { PageZoomIndicatorState } from '@shared/page-zoom'
import type { BrowserShellExtensionActionMetadata } from '@shared/browser-extensions/action-contracts'
import type { BookmarkBarVisibilityPreference } from '@shared/settings/contracts'
import {
  buildNavigationHistoryMenuEntries,
  goToNavigationHistoryIndex,
} from '@renderer/features/navigation/lib/navigation-history-menu'
import type { NavigationHistoryDirection } from '@shared/navigation/contracts'
import { BrowserFrameBenchmarkProfiler } from '@renderer/features/shell/components/browser-frame-benchmark-profiler'
import { CHROME_HISTORY_URL } from '@shared/internal-pages/urls'

const iconButtonClass = (disabled: boolean) =>
  `flex size-7 items-center justify-center rounded-md transition-colors ${
    disabled
      ? 'text-[var(--browser-chrome-icon-disabled)] cursor-default'
      : 'text-[var(--browser-chrome-icon)] hover:bg-[var(--browser-chrome-hover-bg)] hover:text-[var(--browser-chrome-icon-hover)] cursor-pointer'
  }`

function DiffViewerIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" />
      <path d="M9 10h6" />
      <path d="M12 13V7" />
      <path d="M9 17h6" />
    </svg>
  )
}

function extensionActionLabel(action: BrowserShellExtensionActionMetadata): string {
  return action.extensionName || action.title || action.extensionId
}

interface BrowserTopBarProps {
  variant?: 'browser' | 'page-popup'
  displayTitle?: string | null
  displaySubtitle?: string | null
  displayPathLabel?: string | null
  displayPathLabelTrailingSlash?: boolean
  url: string
  pageThemeColor?: string | null
  isLoading: boolean
  loadProgress?: number
  pageZoomIndicator?: PageZoomIndicatorState | null
  canGoBack: boolean
  canGoForward: boolean
  onSubmit: (value: string) => void
  webContents?: WebContentsHandle | null
  onReload: (options?: { bypassCache?: boolean }) => void
  goBack: () => void
  goForward: () => void
  onToggleDevTools: () => void
  pendingPermission?: PendingPermissionPrompt | null
  registerPermissionAnchor?: (rect: DOMRect | null) => void
  onCopyLink: () => Promise<void> | void
  onShare: () => Promise<void> | void
  onClearCache: () => Promise<void> | void
  onClearCookies: () => Promise<void> | void
  onOpenAdvancedSettings: () => void
  getAdsBlocked: () => Promise<boolean>
  setAdsBlocked: (blocked: boolean) => Promise<void>
  getAutoPipEnabled: () => Promise<boolean>
  setAutoPipEnabled: (enabled: boolean) => Promise<void>
  bookmark: UseBookmarkStateResult
  tabs?: BrowserTab[]
  getTabs?: () => readonly BrowserTab[]
  activeTabId?: number | null
  splitMenuSourceTabId?: number | null
  splitMenuExcludedTabIds?: readonly number[]
  extensionActionTab?: BrowserTab | null
  onPopoverPreviewTab?: (tabId: number | null) => void
  onSplitWithTab?: (tabId: number) => Promise<void> | void
  onSplitWithNewTab?: () => Promise<void> | void
  onMoveSplitLeft?: (tabId?: number | null) => Promise<void> | void
  onMoveSplitRight?: (tabId?: number | null) => Promise<void> | void
  onAddLeftSplit?: (tabId?: number | null) => Promise<void> | void
  onAddRightSplit?: (tabId?: number | null) => Promise<void> | void
  onSeparateSplitTab?: (tabId?: number | null) => Promise<void> | void
  onToggleDiffPanel?: () => void
  onToggleTerminal?: () => void
  showTerminalToggleButton?: boolean
  terminalToggleDisabled?: boolean
  sidebarOnRight?: boolean
  showSidebarToggle?: boolean
  sidebarCollapsed?: boolean
  onToggleSidebar?: () => void
  showSplitClose?: boolean
  onCloseSplit?: () => void
  shortcutsEnabled?: boolean
  bookmarkBarItems?: readonly BookmarkBarItem[]
  bookmarkBarVisibility: BookmarkBarVisibilityPreference
}

function SidebarToggleIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 256 256"
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <path d="M216,40H40A16,16,0,0,0,24,56V200a16,16,0,0,0,16,16H216a16,16,0,0,0,16-16V56A16,16,0,0,0,216,40ZM40,152H56a8,8,0,0,0,0-16H40V120H56a8,8,0,0,0,0-16H40V88H56a8,8,0,0,0,0-16H40V56H80V200H40Zm176,48H96V56H216V200Z" />
    </svg>
  )
}

export default function BrowserTopBar({
  variant = 'browser',
  displayTitle = null,
  displaySubtitle = null,
  displayPathLabel = null,
  displayPathLabelTrailingSlash = false,
  url,
  isLoading,
  loadProgress,
  pageZoomIndicator = null,
  canGoBack,
  canGoForward,
  onSubmit,
  webContents,
  onReload,
  goBack,
  goForward,
  onToggleDevTools,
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
  tabs,
  getTabs,
  activeTabId,
  splitMenuSourceTabId,
  splitMenuExcludedTabIds,
  extensionActionTab,
  onPopoverPreviewTab,
  onSplitWithTab,
  onSplitWithNewTab,
  onMoveSplitLeft,
  onMoveSplitRight,
  onAddLeftSplit,
  onAddRightSplit,
  onSeparateSplitTab,
  onToggleDiffPanel,
  onToggleTerminal,
  showTerminalToggleButton = false,
  terminalToggleDisabled = false,
  sidebarOnRight = false,
  showSidebarToggle = false,
  sidebarCollapsed = false,
  onToggleSidebar,
  showSplitClose = false,
  onCloseSplit,
  shortcutsEnabled = true,
  bookmarkBarItems,
  bookmarkBarVisibility,
}: BrowserTopBarProps) {
  const isPagePopupChrome = variant === 'page-popup'
  const bookmarksBarItems = bookmarkBarItems ?? []
  const showBookmarksBar = !isPagePopupChrome && bookmarksBarItems.length > 0
  const reloadAddressBar = React.useCallback(() => {
    onReload()
  }, [onReload])

  // Opt+Cmd+I toggles devtools from anywhere in the window
  // (including when a contentview has focus). Routed through the
  // central registry so the menu accelerator and the keyboard
  // shortcut share one code path.
  useBrowserShortcut('dev-tools.toggle', () => {
    if (!shortcutsEnabled) return
    onToggleDevTools()
  })

  // Press-and-drag on the empty space between the chevrons / reload /
  // address bar / chat button hands off to AppKit's native window
  // drag. Buttons (and any descendant carrying `data-no-window-drag`)
  // automatically short-circuit the gesture so their click handlers
  // stay untouched. A short press in empty space is a no-op.
  const { onPointerDown: handleTopBarPointerDown } = useDragOrClick({
    onClick: () => {
      // Empty-space click on the top bar is a no-op.
    },
    onDragStart: ({ screenX, screenY }) => {
      void window.browserShell.beginWindowDrag({ screenX, screenY })
    },
  })

  const showNavigationHistoryMenu = React.useCallback(
    async (
      button: HTMLButtonElement,
      direction: NavigationHistoryDirection,
    ): Promise<boolean> => {
      const entries = buildNavigationHistoryMenuEntries(webContents, direction)
      if (entries.length === 0) return false

      const rect = button.getBoundingClientRect()
      const result = await window.browserShell.showNavigationHistoryMenu({
        direction,
        entries,
        screenX: Math.round(window.screenX + rect.left),
        screenY: Math.round(window.screenY + rect.bottom + 4),
      })

      if (typeof result?.index === 'number') {
        goToNavigationHistoryIndex(webContents, result.index)
      } else if (result?.action === 'show-full-history') {
        onSubmit(CHROME_HISTORY_URL)
      }
      return true
    },
    [onSubmit, webContents],
  )

  const showExtensionPinningMenu = React.useCallback(
    async (event: React.MouseEvent<HTMLDivElement>) => {
      if (isPagePopupChrome) return

      event.preventDefault()
      const screenX = event.screenX
      const screenY = event.screenY
      const browserTabId =
        typeof extensionActionTab?.browserTabId === 'number' &&
        extensionActionTab.browserTabId > 0
          ? extensionActionTab.browserTabId
          : null

      try {
        const response = await window.browserShell.extensionActions.list({ tabId: browserTabId })
        if (!response.supported) return

        const actions = response.actions.filter((action) => action.visible || !browserTabId)
        if (actions.length === 0) return

        const result = await window.browserShell.extensionActions.showMenu({
          kind: 'pinning',
          screenX,
          screenY,
          actions: actions.map((action) => ({
            extensionId: action.extensionId,
            extensionName: extensionActionLabel(action),
            title: action.title,
            enabled: action.enabled,
            pinned: action.pinned,
          })),
        })

        if (!result.extensionId) return
        if (result.action !== 'pin' && result.action !== 'unpin') return

        const pinResponse = await window.browserShell.extensionActions.setPinned({
          extensionId: result.extensionId,
          pinned: result.action === 'pin',
        })
        if (!pinResponse.success) {
          console.warn(
            '[browser-shell] extension action pinning failed',
            pinResponse.error ?? result.extensionId,
          )
        }
      } catch (error) {
        console.warn('[browser-shell] extension toolbar context menu failed', error)
      }
    },
    [extensionActionTab?.browserTabId, isPagePopupChrome],
  )

  const sidebarToggle = !isPagePopupChrome && showSidebarToggle && onToggleSidebar ? (
    <Tooltip title="Toggle Sidebar" shortcutId="sidebar.toggle">
      <button
        type="button"
        className={iconButtonClass(false)}
        onClick={onToggleSidebar}
        aria-label="Toggle Sidebar"
        aria-pressed={!sidebarCollapsed}
      >
        <SidebarToggleIcon className={sidebarOnRight ? "size-[18px] -scale-x-100" : "size-[18px]"} />
      </button>
    </Tooltip>
  ) : null

  return (
    <>
      <div
        data-native-browser-top-bar=""
        data-native-bookmarks-visible={showBookmarksBar ? 'true' : 'false'}
        className={`browser-top-bar ${
          isPagePopupChrome ? 'browser-top-bar--page-popup' : ''
        } relative z-10 w-full overflow-visible rounded-t-md py-[3px] transition-all duration-200 ease-in-out ${
          showBookmarksBar ? '' : 'border-b'
        }`}
        style={{
          borderColor: 'var(--theme-border-subtle)',
          background: 'var(--theme-surface-chrome)',
        }}
        onPointerDown={handleTopBarPointerDown}
      >
        <div
          className={`browser-top-bar__controls flex items-center gap-1.5 px-1.5 ${
            isPagePopupChrome ? 'browser-top-bar__controls--page-popup' : ''
          }`}
        >
        {!isPagePopupChrome ? (
          <>
            <Tooltip title="Click to go back" shortcutId="nav.back">
              <NavArrowButton
                direction="back"
                disabled={!canGoBack}
                onClick={goBack}
                onShowHistoryMenu={showNavigationHistoryMenu}
                aria-label="Back"
              />
            </Tooltip>
            <Tooltip title="Click to go forward" shortcutId="nav.forward">
              <NavArrowButton
                direction="forward"
                disabled={!canGoForward}
                onClick={goForward}
                onShowHistoryMenu={showNavigationHistoryMenu}
                aria-label="Forward"
              />
            </Tooltip>

            {isLoading ? (
              <Tooltip title="Stop loading" shortcutId="nav.stop">
                <button type="button" className={iconButtonClass(false)} onClick={reloadAddressBar} aria-label="Stop">
                  <X className="size-[17px]" />
                </button>
              </Tooltip>
            ) : (
              <Tooltip title="Reload this page" shortcutId="tabs.reload">
                <ReloadButton onReload={reloadAddressBar} />
              </Tooltip>
            )}
          </>
        ) : null}

        <div className="min-w-0 flex-1">
          <BrowserFrameBenchmarkProfiler id="AddressBar">
            <AddressBar
              displayTitle={displayTitle}
              displaySubtitle={displaySubtitle}
              displayPathLabel={displayPathLabel}
              displayPathLabelTrailingSlash={displayPathLabelTrailingSlash}
              url={url}
              isLoading={isLoading}
              loadProgress={loadProgress}
              pageZoomIndicator={pageZoomIndicator}
              onSubmit={onSubmit}
              webContents={webContents}
              pendingPermission={pendingPermission}
              registerPermissionAnchor={registerPermissionAnchor}
              onCopyLink={onCopyLink}
              onShare={onShare}
              onClearCache={onClearCache}
              onClearCookies={onClearCookies}
              onOpenAdvancedSettings={onOpenAdvancedSettings}
              getAdsBlocked={getAdsBlocked}
              setAdsBlocked={setAdsBlocked}
              getAutoPipEnabled={getAutoPipEnabled}
              setAutoPipEnabled={setAutoPipEnabled}
              bookmark={bookmark}
              tabs={tabs}
              getTabs={getTabs}
              activeTabId={activeTabId}
              splitMenuSourceTabId={splitMenuSourceTabId}
              splitMenuExcludedTabIds={splitMenuExcludedTabIds}
              onPopoverPreviewTab={onPopoverPreviewTab}
              onSplitWithTab={onSplitWithTab}
              onSplitWithNewTab={onSplitWithNewTab}
              onMoveSplitLeft={onMoveSplitLeft}
              onMoveSplitRight={onMoveSplitRight}
              onAddLeftSplit={onAddLeftSplit}
              onAddRightSplit={onAddRightSplit}
              onSeparateSplitTab={onSeparateSplitTab}
              chromeVariant={isPagePopupChrome ? 'page-popup' : 'browser'}
              alwaysShowSiteInfo={isPagePopupChrome}
              showBookmarkAction={!isPagePopupChrome}
              showSplitAction={!isPagePopupChrome}
              shortcutsEnabled={shortcutsEnabled}
            />
          </BrowserFrameBenchmarkProfiler>
        </div>
        {!isPagePopupChrome ? (
          <div
            className="flex shrink-0 items-center gap-1.5"
            onContextMenu={showExtensionPinningMenu}
          >
            <BrowserFrameBenchmarkProfiler id="ExtensionActionToolbar">
              <ExtensionActionToolbar
                key={extensionActionTab?.browserTabId ?? 'none'}
                tab={extensionActionTab}
                onOpenUrl={onSubmit}
              />
            </BrowserFrameBenchmarkProfiler>
            {showTerminalToggleButton ? (
              <Tooltip
                title="Toggle terminal"
              >
                <button
                  type="button"
                  className={iconButtonClass(terminalToggleDisabled)}
                  onClick={onToggleTerminal}
                  disabled={terminalToggleDisabled}
                  aria-label="Toggle terminal"
                >
                  <SquareTerminal className="size-[17px]" />
                </button>
              </Tooltip>
            ) : null}
            {onToggleDiffPanel ? (
              <Tooltip title="View diffs">
                <button
                  type="button"
                  className={iconButtonClass(false)}
                  onClick={onToggleDiffPanel}
                  aria-label="Open diff viewer"
                >
                  <DiffViewerIcon className="size-[17px]" />
                </button>
              </Tooltip>
            ) : null}
            {showSplitClose && onCloseSplit ? (
              <Tooltip title="Close split tab">
                <button
                  type="button"
                  className={iconButtonClass(false)}
                  onClick={onCloseSplit}
                  aria-label="Close split tab"
                >
                  <X className="size-[17px]" />
                </button>
              </Tooltip>
            ) : null}
          </div>
        ) : null}
        {sidebarToggle}
        </div>
      </div>
      {showBookmarksBar ? (
        <BrowserFrameBenchmarkProfiler id="BookmarksBar">
          <BookmarksBar
            items={bookmarksBarItems}
            onOpenUrl={onSubmit}
            host={webContents}
            faviconSource={webContents}
            visibility={bookmarkBarVisibility}
          />
        </BrowserFrameBenchmarkProfiler>
      ) : null}
    </>
  )
}

type NavArrowDirection = 'back' | 'forward'
const NAV_ARROW_HOLD_DELAY_MS = 110
const NAV_ARROW_MENU_HOLD_DELAY_MS = 430
const RELOAD_COCKBACK_HOLD_DELAY_MS = 110

interface ReloadButtonProps {
  onReload: () => void
}

function ReloadButton({ onReload }: ReloadButtonProps) {
  const buttonRef = React.useRef<HTMLButtonElement | null>(null)
  const holdDelayRef = React.useRef<number | null>(null)

  const prefersReducedMotion = React.useCallback(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }, [])

  const clearHoldDelay = React.useCallback(() => {
    if (holdDelayRef.current === null || typeof window === 'undefined') return
    window.clearTimeout(holdDelayRef.current)
    holdDelayRef.current = null
  }, [])

  const setPressed = React.useCallback((pressed: boolean) => {
    const button = buttonRef.current
    if (!button) return
    button.dataset.pressed = pressed ? 'true' : 'false'
  }, [])

  React.useEffect(() => {
    return () => {
      clearHoldDelay()
    }
  }, [clearHoldDelay])

  const startPress = React.useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return
    clearHoldDelay()
    if (prefersReducedMotion() || typeof window === 'undefined') return
    holdDelayRef.current = window.setTimeout(() => {
      holdDelayRef.current = null
      setPressed(true)
    }, RELOAD_COCKBACK_HOLD_DELAY_MS)
  }, [clearHoldDelay, prefersReducedMotion, setPressed])

  const endPress = React.useCallback(() => {
    clearHoldDelay()
    setPressed(false)
  }, [clearHoldDelay, setPressed])

  const cancelPress = React.useCallback(() => {
    clearHoldDelay()
    setPressed(false)
  }, [clearHoldDelay, setPressed])

  const handleKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return
    clearHoldDelay()
    if (prefersReducedMotion() || typeof window === 'undefined') return
    holdDelayRef.current = window.setTimeout(() => {
      holdDelayRef.current = null
      setPressed(true)
    }, RELOAD_COCKBACK_HOLD_DELAY_MS)
  }, [clearHoldDelay, prefersReducedMotion, setPressed])

  const handleKeyUp = React.useCallback((event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    setPressed(false)
  }, [setPressed])

  const reloadPage = React.useCallback(() => {
    clearHoldDelay()
    setPressed(false)
    onReload()
  }, [clearHoldDelay, onReload, setPressed])

  return (
    <button
      ref={buttonRef}
      type="button"
      className={`${iconButtonClass(false)} browser-reload-button`}
      data-pressed="false"
      onClick={reloadPage}
      onPointerDown={startPress}
      onPointerUp={endPress}
      onPointerLeave={cancelPress}
      onPointerCancel={cancelPress}
      onBlur={cancelPress}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      aria-label="Reload"
    >
      <span className="browser-reload-icon">
        <RotateCw className="size-[17px]" />
      </span>
    </button>
  )
}

interface NavArrowButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'type'> {
  direction: NavArrowDirection
  onShowHistoryMenu?: (
    button: HTMLButtonElement,
    direction: NavArrowDirection,
  ) => Promise<boolean> | boolean
}

function NavArrowButton({
  direction,
  disabled = false,
  onClick,
  onPointerDown,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  onContextMenu,
  onBlur,
  onKeyDown,
  onKeyUp,
  onShowHistoryMenu,
  ...buttonProps
}: NavArrowButtonProps) {
  const buttonRef = React.useRef<HTMLButtonElement | null>(null)
  const iconRef = React.useRef<HTMLSpanElement | null>(null)
  const releaseAnimationRef = React.useRef<Animation | null>(null)
  const holdDelayRef = React.useRef<number | null>(null)
  const menuHoldDelayRef = React.useRef<number | null>(null)
  const suppressNextClickRef = React.useRef(false)

  const prefersReducedMotion = React.useCallback(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }, [])

  const cancelReleaseAnimation = React.useCallback(() => {
    releaseAnimationRef.current?.cancel()
    releaseAnimationRef.current = null
  }, [])

  const clearHoldDelay = React.useCallback(() => {
    if (holdDelayRef.current === null || typeof window === 'undefined') return
    window.clearTimeout(holdDelayRef.current)
    holdDelayRef.current = null
  }, [])

  const clearMenuHoldDelay = React.useCallback(() => {
    if (menuHoldDelayRef.current === null || typeof window === 'undefined') return
    window.clearTimeout(menuHoldDelayRef.current)
    menuHoldDelayRef.current = null
  }, [])

  const releaseClickSuppressionSoon = React.useCallback(() => {
    if (typeof window === 'undefined') {
      suppressNextClickRef.current = false
      return
    }
    window.setTimeout(() => {
      suppressNextClickRef.current = false
    }, 250)
  }, [])

  const setPressed = React.useCallback((pressed: boolean) => {
    const button = buttonRef.current
    if (!button) return
    button.dataset.pressed = pressed ? 'true' : 'false'
  }, [])

  const resetAnimation = React.useCallback(() => {
    clearHoldDelay()
    clearMenuHoldDelay()
    cancelReleaseAnimation()
    const button = buttonRef.current
    if (!button) return
    button.dataset.pressed = 'false'
  }, [cancelReleaseAnimation, clearHoldDelay, clearMenuHoldDelay])

  React.useEffect(() => () => resetAnimation(), [resetAnimation])

  const startHoldDelay = React.useCallback(() => {
    clearHoldDelay()
    if (disabled || prefersReducedMotion() || typeof window === 'undefined') return
    holdDelayRef.current = window.setTimeout(() => {
      holdDelayRef.current = null
      setPressed(true)
    }, NAV_ARROW_HOLD_DELAY_MS)
  }, [clearHoldDelay, disabled, prefersReducedMotion, setPressed])

  const showHistoryMenu = React.useCallback(() => {
    clearMenuHoldDelay()
    const button = buttonRef.current
    if (disabled || !button || !onShowHistoryMenu) return

    suppressNextClickRef.current = true
    let showPromise: Promise<boolean>
    try {
      showPromise = Promise.resolve(onShowHistoryMenu(button, direction))
    } catch (error) {
      suppressNextClickRef.current = false
      setPressed(false)
      console.error(`[browser-top-bar] ${direction} history menu failed`, error)
      return
    }

    showPromise
      .then((shown) => {
        if (!shown) {
          suppressNextClickRef.current = false
        }
      })
      .catch((error) => {
        suppressNextClickRef.current = false
        console.error(`[browser-top-bar] ${direction} history menu failed`, error)
      })
      .finally(() => {
        setPressed(false)
        releaseClickSuppressionSoon()
      })
  }, [
    clearMenuHoldDelay,
    direction,
    disabled,
    onShowHistoryMenu,
    releaseClickSuppressionSoon,
    setPressed,
  ])

  const startMenuHoldDelay = React.useCallback(() => {
    clearMenuHoldDelay()
    if (disabled || !onShowHistoryMenu || typeof window === 'undefined') return
    menuHoldDelayRef.current = window.setTimeout(() => {
      menuHoldDelayRef.current = null
      showHistoryMenu()
    }, NAV_ARROW_MENU_HOLD_DELAY_MS)
  }, [clearMenuHoldDelay, disabled, onShowHistoryMenu, showHistoryMenu])

  const releaseArrow = React.useCallback(() => {
    clearHoldDelay()
    if (disabled || prefersReducedMotion()) return
    cancelReleaseAnimation()
    const button = buttonRef.current
    const icon = iconRef.current
    if (!button || !icon) return
    button.dataset.pressed = 'false'
    const directionMultiplier = direction === 'back' ? -1 : 1
    const animation = icon.animate(
      [
        {
          opacity: 1,
          transform: 'translate3d(0, 0, 0)',
        },
        {
          offset: 0.52,
          opacity: 0,
          transform: `translate3d(${directionMultiplier * 18}px, 0, 0)`,
        },
        {
          offset: 0.53,
          opacity: 0,
          transform: `translate3d(${directionMultiplier * -8}px, 0, 0)`,
        },
        {
          opacity: 1,
          transform: 'translate3d(0, 0, 0)',
        },
      ],
      {
        duration: 112,
        easing: 'cubic-bezier(0.2, 0, 0, 1)',
      },
    )
    releaseAnimationRef.current = animation
    const clearReleaseAnimation = () => {
      if (releaseAnimationRef.current === animation) {
        releaseAnimationRef.current = null
      }
    }
    animation.oncancel = clearReleaseAnimation
    animation.onfinish = clearReleaseAnimation
  }, [cancelReleaseAnimation, clearHoldDelay, direction, disabled, prefersReducedMotion])

  const handlePointerDown = React.useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    onPointerDown?.(event)
    if (event.defaultPrevented || event.button !== 0) return
    cancelReleaseAnimation()
    setPressed(false)
    startHoldDelay()
    startMenuHoldDelay()
  }, [cancelReleaseAnimation, onPointerDown, setPressed, startHoldDelay, startMenuHoldDelay])

  const handlePointerUp = React.useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    onPointerUp?.(event)
    if (event.defaultPrevented) return
    clearMenuHoldDelay()
  }, [clearMenuHoldDelay, onPointerUp])

  const handlePointerLeave = React.useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    onPointerLeave?.(event)
    if (event.defaultPrevented) return
    clearHoldDelay()
    clearMenuHoldDelay()
    setPressed(false)
  }, [clearHoldDelay, clearMenuHoldDelay, onPointerLeave, setPressed])

  const handlePointerCancel = React.useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    onPointerCancel?.(event)
    if (event.defaultPrevented) return
    clearHoldDelay()
    clearMenuHoldDelay()
    setPressed(false)
  }, [clearHoldDelay, clearMenuHoldDelay, onPointerCancel, setPressed])

  const handleContextMenu = React.useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    onContextMenu?.(event)
    if (event.defaultPrevented || disabled || !onShowHistoryMenu) return
    event.preventDefault()
    showHistoryMenu()
  }, [disabled, onContextMenu, onShowHistoryMenu, showHistoryMenu])

  const resetNavigationArrowOnBlur = React.useCallback((event: React.FocusEvent<HTMLButtonElement>) => {
    onBlur?.(event)
    if (event.defaultPrevented) return
    clearHoldDelay()
    clearMenuHoldDelay()
    setPressed(false)
  }, [clearHoldDelay, clearMenuHoldDelay, onBlur, setPressed])

  const handleKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLButtonElement>) => {
    onKeyDown?.(event)
    if (event.defaultPrevented || event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return
    cancelReleaseAnimation()
    setPressed(false)
    startHoldDelay()
  }, [cancelReleaseAnimation, onKeyDown, setPressed, startHoldDelay])

  const handleKeyUp = React.useCallback((event: React.KeyboardEvent<HTMLButtonElement>) => {
    onKeyUp?.(event)
    if (event.defaultPrevented || (event.key !== 'Enter' && event.key !== ' ')) return
    clearHoldDelay()
    clearMenuHoldDelay()
    setPressed(false)
  }, [clearHoldDelay, clearMenuHoldDelay, onKeyUp, setPressed])

  const triggerNavigationArrow = React.useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    if (suppressNextClickRef.current) {
      event.preventDefault()
      event.stopPropagation()
      setPressed(false)
      return
    }
    releaseArrow()
    onClick?.(event)
  }, [onClick, releaseArrow, setPressed])

  return (
    <button
      {...buttonProps}
      ref={buttonRef}
      type="button"
      className={`${iconButtonClass(disabled)} browser-nav-arrow-button`}
      data-direction={direction}
      data-pressed="false"
      onClick={triggerNavigationArrow}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerLeave}
      onPointerCancel={handlePointerCancel}
      onContextMenu={handleContextMenu}
      onBlur={resetNavigationArrowOnBlur}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      disabled={disabled}
    >
      <span ref={iconRef} className="browser-nav-arrow-icon">
        <NavChevronIcon direction={direction} />
      </span>
    </button>
  )
}

function NavChevronIcon({ direction }: { direction: NavArrowDirection }) {
  const topPath = direction === 'back'
    ? 'M1 8.82812L8 2.22656'
    : 'M8 8.82812L1 2.22656'
  const bottomPath = direction === 'back'
    ? 'M8 15.4261L1 8.82812'
    : 'M1 15.4261L8 8.82812'

  return (
    <svg
      className="browser-nav-chevron h-[15px] w-[8px]"
      data-direction={direction}
      viewBox="0 0 9 17"
      fill="none"
      aria-hidden="true"
    >
      <path
        className="browser-nav-chevron-arm browser-nav-chevron-arm--top"
        d={topPath}
        stroke="currentColor"
        strokeWidth={1.35}
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
      <path
        className="browser-nav-chevron-arm browser-nav-chevron-arm--bottom"
        d={bottomPath}
        stroke="currentColor"
        strokeWidth={1.35}
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}
