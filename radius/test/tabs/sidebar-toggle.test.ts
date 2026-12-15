import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act, memo } from 'react'
import { createRoot } from 'react-dom/client'

import { TabsSidebarVisibility, TabsSidebarVisibilityContext } from '../../src/renderer/features/tabs/components/tabs-sidebar-visibility.tsx'
import { beginSidebarToggleMeasurement, observeSidebarToggleMeasurement } from '../../src/renderer/features/tabs/lib/sidebar-toggle-performance.ts'
import { getBenchmarkDiagnostics } from '../../src/renderer/features/tabs/lib/benchmark-diagnostics.ts'

function installDom() {
  const dom = new JSDOM('<!doctype html><div id="root"></div>')
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    ResizeObserver: globalThis.ResizeObserver,
    IS_REACT_ACT_ENVIRONMENT: Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT'),
  }
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  return () => {
    Object.assign(globalThis, previous)
    dom.window.close()
  }
}

for (const tabCount of [3, 60]) {
  test(`sidebar visibility preserves ${tabCount} mounted rows without rerendering the list`, async () => {
    const restore = installDom()
    const container = document.getElementById('root')!
    const root = createRoot(container)
    const sidebarRef = { current: null as HTMLElement | null }
    let listRenders = 0
    const List = memo(function List() {
      listRenders += 1
      return React.createElement(TabsSidebarVisibility, {
        sidebarRef,
        className: 'tabs-sidebar',
        children: Array.from({ length: tabCount }, (_, index) => React.createElement('button', { key: index }, `Tab ${index}`)),
      })
    })
    const render = (collapsed: boolean) => act(async () => {
      root.render(React.createElement(TabsSidebarVisibilityContext.Provider, { value: collapsed }, React.createElement(List)))
    })
    try {
      await render(false)
      const originalRows = Array.from(container.querySelectorAll('button'))
      for (const collapsed of [true, false, true, false]) {
        await render(collapsed)
        assert.equal(listRenders, 1)
        assert.equal(sidebarRef.current?.getAttribute('data-collapsed'), String(collapsed))
        assert.equal(sidebarRef.current?.getAttribute('aria-hidden'), String(collapsed))
        assert.equal(sidebarRef.current?.hasAttribute('inert'), collapsed)
        assert.deepEqual(Array.from(container.querySelectorAll('button')), originalRows)
      }
    } finally {
      await act(async () => root.unmount())
      restore()
    }
  })
}

test('disabled toggle diagnostics do not measure layout or install observers', () => {
  const restore = installDom()
  const sidebar = document.createElement('aside')
  sidebar.className = 'tabs-sidebar'
  sidebar.getBoundingClientRect = () => { throw new Error('unexpected layout measurement') }
  document.body.append(sidebar)
  try {
    beginSidebarToggleMeasurement('shortcut')
    assert.equal(observeSidebarToggleMeasurement(sidebar, true), undefined)
  } finally {
    restore()
  }
})

test('toggle metrics separate commit, next frame, first resize, completion and interruption', (context) => {
  const restore = installDom()
  let now = 100
  context.mock.method(performance, 'now', () => now)
  window.__browserShellBenchmarkDiagnosticsEnabled = true
  let resize: ResizeObserverCallback = () => {}
  let disconnected = false
  let nextFrame: FrameRequestCallback = () => {}
  window.requestAnimationFrame = (callback) => { nextFrame = callback; return 1 }
  window.cancelAnimationFrame = () => {}
  class Observer {
    constructor(callback: ResizeObserverCallback) { resize = callback }
    observe() {}
    disconnect() { disconnected = true }
  }
  Object.assign(globalThis, { ResizeObserver: Observer })
  const sidebar = document.createElement('aside')
  sidebar.className = 'tabs-sidebar'
  sidebar.style.setProperty('--tabs-sidebar-expanded-width', '240px')
  sidebar.getBoundingClientRect = () => ({ width: 240 } as DOMRect)
  document.body.append(sidebar)
  const resizeTo = (width: number) => resize(
    [{ contentRect: { width } } as ResizeObserverEntry],
    {} as ResizeObserver,
  )
  try {
    beginSidebarToggleMeasurement('shortcut')
    now = 103
    const cleanup = observeSidebarToggleMeasurement(sidebar, true)
    now = 108
    nextFrame(now)
    resizeTo(240)
    now = 116
    resizeTo(200)
    now = 228
    resizeTo(0)
    cleanup?.()
    assert.equal(disconnected, true)
    assert.deepEqual(getBenchmarkDiagnostics().events.map(({ name, durationMs }) => [name, durationMs]), [
      ['sidebarToggle.commit', 3],
      ['sidebarToggle.nextFrame', 8],
      ['sidebarToggle.firstResize', 16],
      ['sidebarToggle.settled', 128],
    ])
    beginSidebarToggleMeasurement('button')
    const interrupt = observeSidebarToggleMeasurement(sidebar, true)
    interrupt?.()
    assert.equal(getBenchmarkDiagnostics().events.at(-1)?.name, 'sidebarToggle.interrupted')
    assert.equal(observeSidebarToggleMeasurement(sidebar, false), undefined)
    beginSidebarToggleMeasurement('button')
    const instant = observeSidebarToggleMeasurement(sidebar, true)
    resizeTo(0)
    instant?.()
    assert.equal(getBenchmarkDiagnostics().events.at(-1)?.name, 'sidebarToggle.settled')
  } finally {
    restore()
  }
})

test('production visibility updates bypass virtualization and structural measurement work', () => {
  const source = readFileSync('src/renderer/features/tabs/components/tabs-sidebar.tsx', 'utf8')
  const virtualization = source.slice(source.indexOf('const normalRowsVirtualizationDisabled ='), source.indexOf('const normalRowsForRender ='))
  assert.doesNotMatch(virtualization, /\bcollapsed\b/)
  assert.match(source, /<MemoizedTabsSidebar sidebarOnRight=\{sidebarOnRight\} onEnterFocusMode=\{onEnterFocusMode\} \/>/)
  assert.doesNotMatch(source, /collapsed=\{collapsed\}/)
  const css = readFileSync('src/renderer/shared/styles/browser-shell.css', 'utf8')
  assert.match(css, /--tabs-sidebar-toggle-duration: 120ms/)
  assert.match(css, /\.tabs-sidebar\[data-collapsed='true'\] \{\s+width: 0;/)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s+\.tabs-sidebar \{\s+transition-duration: 0ms;\s+--tabs-sidebar-toggle-duration: 0ms;/)
  const geometry = readFileSync('src/renderer/features/tabs/hooks/use-sidebar-drag-geometry.ts', 'utf8')
  assert.match(geometry, /tabBarRect: \{ \.\.\.tabBarRect, width: 0 \},\s+slots: \[\]/)
  assert.match(geometry, /attributeFilter: \['data-collapsed'\]/)
  const tearout = readFileSync('src/main/features/tabs/tab-tearout.ts', 'utf8')
  assert.match(tearout, /request\.tabBarRect\.width <= 0 \|\| request\.tabBarRect\.height <= 0\) \{\s+tabBarLayoutCache\.delete\(window\.id\)/)
})
