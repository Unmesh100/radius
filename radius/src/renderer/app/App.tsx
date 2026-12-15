import React, { useCallback } from 'react'
import BrowserFrame from '@renderer/features/shell/components/browser-frame'
import { useLayoutDebug } from '@renderer/shared/hooks/use-layout-debug'
import { rendererSidebarPresentationStore } from '@renderer/features/native-shell/renderer-sidebar-presentation-store'
import { rendererWindowFullscreenStore } from '@renderer/features/native-shell/renderer-window-fullscreen-store'
import {
  TabsContextProvider,
  useTabsFrame,
} from '@renderer/features/tabs/context/tabs-context'
import { useTabLayoutPreference } from '@renderer/features/tabs/hooks/use-tab-layout-preference'
import { resolvePageTopBarTint } from '@renderer/features/shell/lib/page-topbar-tint'
import {
  getCachedPageTopBarTintColor,
  rememberPageTopBarTintColor,
} from '@renderer/features/shell/lib/page-topbar-tint-cache'
import { recordBenchmarkSample } from '@renderer/features/tabs/lib/benchmark-diagnostics'

import { usesExpandedMacOSTitlebarSpacing } from '@shared/platform/macos-version'
import { AuthGate } from './AuthGate'
import { BrowserRendererProviders } from './browser-renderer-providers'
import { useBrowserWindowFramePresentation } from './browser-window-frame-presentation'

const TabsSidebar = React.lazy(async () => {
  const module = await import('@renderer/features/tabs/components/tabs-sidebar')
  return { default: module.TabsSidebar }
})

const TabsBar = React.lazy(async () => {
  const module = await import('@renderer/features/tabs/components/tabs-bar')
  return { default: module.TabsBar }
})

const LegacySidebarEntryPoints = React.lazy(async () => {
  const module = await import('./legacy-sidebar-entry-points')
  return { default: module.LegacySidebarEntryPoints }
})

const handleBenchmarkProfilerRender: React.ProfilerOnRenderCallback = (
  id,
  phase,
  actualDuration,
  baseDuration,
  startTime,
  commitTime,
) => {
  if (window.__browserShellBenchmarkProfilerEnabled !== true) return
  recordBenchmarkSample(`reactProfiler.${id}.${phase}`, actualDuration, {
    baseDuration,
    startTime,
    commitTime,
  })
}

function BrowserBenchmarkProfiler({
  children,
  id,
}: {
  children: React.ReactNode
  id: string
}) {
  return (
    <React.Profiler id={id} onRender={handleBenchmarkProfilerRender}>
      {children}
    </React.Profiler>
  )
}

const ACTIVE_PAGE_TINT_FRAME_VARS = [
  '--window-c-tab-active-bg',
  '--window-c-tab-active-text',
  '--window-c-tab-active-favicon-bg',
] as const

function ActivePageTintFrameSync({ enabled }: { enabled: boolean }) {
  const { activeTabId, getWebContentsById, tabs } = useTabsFrame()
  const activeWebContents = getWebContentsById(activeTabId)
  const activeTab = React.useMemo(
    () => tabs.find((tab) => tab.tabId === activeTabId) ?? null,
    [activeTabId, tabs],
  )
  const activeWebContentsTab = activeWebContents ? activeTab : null
  const tintTab = activeWebContentsTab ?? activeTab
  const activePageTintUrl = activeWebContents?.url || tintTab?.url || null
  const activeWebContentsTopEdgeColor =
    typeof activeWebContents?.topEdgeColor === 'string'
      ? activeWebContents.topEdgeColor
      : null
  const sampledActivePageTintColor =
    typeof tintTab?.topEdgeColor === 'string'
      ? tintTab.topEdgeColor
      : activeWebContentsTopEdgeColor
  const cachedActivePageTintColor = React.useMemo(
    () => getCachedPageTopBarTintColor(activePageTintUrl),
    [activePageTintUrl],
  )
  React.useEffect(() => {
    rememberPageTopBarTintColor(activePageTintUrl, sampledActivePageTintColor)
  }, [activePageTintUrl, sampledActivePageTintColor])
  const pageTint = React.useMemo(
    () => resolvePageTopBarTint(
      sampledActivePageTintColor ?? cachedActivePageTintColor,
      activePageTintUrl,
    ),
    [activePageTintUrl, cachedActivePageTintColor, sampledActivePageTintColor],
  )

  React.useLayoutEffect(() => {
    const frame = document.querySelector<HTMLElement>('.window-frame')
    if (!frame) return

    const clearTint = () => {
      frame.removeAttribute('data-page-topbar-tint')
      for (const name of ACTIVE_PAGE_TINT_FRAME_VARS) {
        frame.style.removeProperty(name)
      }
    }

    clearTint()
    if (!enabled || !pageTint) return clearTint

    frame.setAttribute('data-page-topbar-tint', 'true')
    frame.style.setProperty('--window-c-tab-active-bg', pageTint.background)
    frame.style.setProperty('--window-c-tab-active-text', pageTint.foregroundColor)
    frame.style.setProperty('--window-c-tab-active-favicon-bg', pageTint.surfaceInput)
    return clearTint
  }, [enabled, pageTint])

  return null
}


function AppShell() {
  useLayoutDebug()
  const { frameStyle, privateBrowsing, windowContext } = useBrowserWindowFramePresentation()
  const { layout: tabLayout, sidebarOnRight } = useTabLayoutPreference()
  const isSidebar = tabLayout === 'sidebar'
  const sidebarPresentation = React.useSyncExternalStore(
    rendererSidebarPresentationStore.subscribe,
    rendererSidebarPresentationStore.getSnapshot,
    rendererSidebarPresentationStore.getSnapshot,
  )
  const sidebarCollapsed = sidebarPresentation.collapsed
  const windowFullscreen = React.useSyncExternalStore(
    rendererWindowFullscreenStore.subscribe,
    rendererWindowFullscreenStore.getSnapshot,
    rendererWindowFullscreenStore.getSnapshot,
  ).fullscreen
  const isPwaWindow = windowContext.mode === 'pwa'
  const isPagePopupWindow = windowContext.mode === 'page-popup'
  const isStandaloneWindow = isPwaWindow || isPagePopupWindow
  const macOSTitlebarSpacing = usesExpandedMacOSTitlebarSpacing(
    window.browserShell.platform.macOSMajorVersion,
  )
    ? 'expanded'
    : 'default'
  const standaloneInitialUrl =
    windowContext.mode === 'pwa' || windowContext.mode === 'page-popup'
      ? windowContext.url
      : undefined
  const handleToggleSidebar = useCallback(() => {
    rendererSidebarPresentationStore.toggle()
  }, [])
  const handleEnterFocusMode = useCallback(() => {
    rendererSidebarPresentationStore.setCollapsed(true)
  }, [])
  // This module is loaded only for compatibility/PWA/page-popup windows. The
  // native browser root is a separate bundle and never mounts this shell.
  return (
    <>
      <TabsContextProvider
        closeWindowOnLastTab={isPagePopupWindow}
        initialUrl={standaloneInitialUrl}
      >
      <>
        <ActivePageTintFrameSync enabled={!isStandaloneWindow && !isSidebar && !privateBrowsing} />
        <div
          className="window-frame"
          data-app-mode={windowContext.mode}
          data-macos-titlebar-spacing={macOSTitlebarSpacing}
          data-sidebar-on-right={!isStandaloneWindow && sidebarOnRight}
          data-native-sidebar-mode="react"
          data-native-sidebar-reason="compatibility-root"
          data-private-browsing={privateBrowsing ? 'true' : 'false'}
          data-tab-layout={isStandaloneWindow ? 'top' : tabLayout}
          data-window-fullscreen={windowFullscreen ? 'true' : 'false'}
          data-sidebar-collapsed={
            !isStandaloneWindow && isSidebar && sidebarCollapsed ? 'true' : 'false'
          }
          style={frameStyle}
        >
          {!isStandaloneWindow && isSidebar ? (
            <React.Suspense fallback={null}>
              <LegacySidebarEntryPoints
                sidebarCollapsed={sidebarCollapsed}
                onToggleSidebar={handleToggleSidebar}
              />
            </React.Suspense>
          ) : null}
          {isPagePopupWindow ? null : isPwaWindow ? (
            <div className="window-titlebar window-titlebar--pwa" />
          ) : isSidebar ? (
            <BrowserBenchmarkProfiler id="TabsSidebar">
              <React.Suspense fallback={null}>
                <TabsSidebar
                  collapsed={sidebarCollapsed}
                  sidebarOnRight={sidebarOnRight}
                  onEnterFocusMode={handleEnterFocusMode}
                />
              </React.Suspense>
            </BrowserBenchmarkProfiler>
          ) : (
            <div className="window-titlebar">
              <BrowserBenchmarkProfiler id="TabsBar">
                <React.Suspense fallback={null}>
                  <TabsBar />
                </React.Suspense>
              </BrowserBenchmarkProfiler>
            </div>
          )}
          <div
            className={
              !isStandaloneWindow && isSidebar
                ? 'window-content window-content--sidebar'
              : 'window-content'
            }
          >
                <BrowserBenchmarkProfiler id="BrowserFrame">
                  <BrowserFrame
                    chromeVisible={!isPwaWindow}
                    chromeVariant={isPagePopupWindow ? 'page-popup' : 'browser'}
                    closeWindowOnLastTab={isPagePopupWindow}
                    showSidebarToggle={!isStandaloneWindow && isSidebar}
                    sidebarCollapsed={sidebarCollapsed}
                    onToggleSidebar={handleToggleSidebar}
                  />
                </BrowserBenchmarkProfiler>

          </div>
        </div>
        </>
      </TabsContextProvider>
    </>
  )
}

export default function App() {
  return (
    <BrowserRendererProviders>
      <AuthGate>
        <AppShell />
      </AuthGate>
    </BrowserRendererProviders>
  )
}
