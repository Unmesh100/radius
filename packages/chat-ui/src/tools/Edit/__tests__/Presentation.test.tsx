// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { EditToolPresentation } from '../Presentation'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
  }
  throw new Error(`Timed out waiting for ${label}`)
}

describe('EditToolPresentation', () => {
  let container: HTMLDivElement
  let root: Root
  let originalResizeObserver: typeof ResizeObserver | undefined

  class ResizeObserverMock {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  beforeEach(() => {
    originalResizeObserver = globalThis.ResizeObserver
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      writable: true,
      value: ResizeObserverMock,
    })

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    document.documentElement.classList.remove('dark')
    document.documentElement.removeAttribute('data-theme')
    if (originalResizeObserver) {
      Object.defineProperty(globalThis, 'ResizeObserver', {
        configurable: true,
        writable: true,
        value: originalResizeObserver,
      })
    } else {
      Reflect.deleteProperty(globalThis, 'ResizeObserver')
    }
  })

  it('renders expanded diffs with the Radius diff renderer theme', async () => {
    const diffContent = [
      'diff --git a/src/Example.tsx b/src/Example.tsx',
      '--- a/src/Example.tsx',
      '+++ b/src/Example.tsx',
      '@@ -1,3 +1,3 @@',
      ' import * as React from "react"',
      '-const label = "old"',
      '+const label = "new"',
      ' export function Example() { return <button>{label}</button> }',
    ].join('\n')

    await act(async () => {
      root.render(
        <EditToolPresentation
          active={false}
          wasCancelled={false}
          hasError={false}
          fileName="Example.tsx"
          diffContent={diffContent}
          language="tsx"
          linesAdded={1}
          linesRemoved={1}
        />,
      )
    })

    await waitFor(() => !!container.querySelector('diffs-container'), 'lazy diff preview')
    const diffHost = container.querySelector<HTMLElement>('diffs-container')

    expect(diffHost).not.toBeNull()
    expect(diffHost?.style.getPropertyValue('--diffs-light')).toBe('#1A1C1F')
    expect(diffHost?.style.getPropertyValue('--diffs-addition-color-override')).toBe('light-dark(#13743A, #86E59C)')
    expect(diffHost?.style.getPropertyValue('--diffs-deletion-color-override')).toBe('light-dark(#B32634, #FFA29E)')
    expect(diffHost?.style.getPropertyValue('--diffs-modified-color-override')).toBe('light-dark(#339CFF, #69B1FF)')
    expect(diffHost?.style.getPropertyValue('--diffs-bg-addition-override')).toContain('light-dark(#CFF1D9,')
    expect(container.querySelector('[data-diff-preview-row]')).toBeNull()
  })

  it('keeps an active streamed patch compact while its counters increase', async () => {
    const renderActiveEdit = async (linesAdded: number, linesRemoved: number) => {
      await act(async () => {
        root.render(
          <EditToolPresentation
            active
            wasCancelled={false}
            hasError={false}
            fileName="Example.tsx"
            diffContent={'diff --git a/Example.tsx b/Example.tsx\n--- a/Example.tsx\n+++ b/Example.tsx\n@@ -1 +1,2 @@\n-old\n+new\n+extra'}
            linesAdded={linesAdded}
            linesRemoved={linesRemoved}
          />,
        )
      })
    }

    await renderActiveEdit(1, 1)
    expect(container.textContent).toContain('Editing')
    expect(container.textContent).toContain('Example.tsx')
    expect(container.querySelectorAll('[aria-label="1"]')).toHaveLength(2)
    expect(container.querySelector('diffs-container')).toBeNull()

    await renderActiveEdit(3, 1)
    expect(container.querySelector('[aria-label="3"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="1"]')).not.toBeNull()
    expect(container.querySelector('diffs-container')).toBeNull()
  })

  it('uses the Radius dark theme for completed diffs when the app is dark', async () => {
    document.documentElement.classList.add('dark')
    document.documentElement.setAttribute('data-theme', 'dark')

    const diffContent = [
      'diff --git a/src/Example.tsx b/src/Example.tsx',
      '--- a/src/Example.tsx',
      '+++ b/src/Example.tsx',
      '@@ -1,3 +1,3 @@',
      ' import * as React from "react"',
      '-const label = "old"',
      '+const label = "new"',
      ' export function Example() { return <button>{label}</button> }',
    ].join('\n')

    await act(async () => {
      root.render(
        <EditToolPresentation
          active={false}
          wasCancelled={false}
          hasError={false}
          fileName="Example.tsx"
          diffContent={diffContent}
          language="tsx"
          linesAdded={1}
          linesRemoved={1}
        />,
      )
    })

    await waitFor(() => !!container.querySelector('diffs-container'), 'lazy diff preview')
    const diffHost = container.querySelector<HTMLElement>('diffs-container')
    expect(diffHost).not.toBeNull()
    expect(diffHost?.style.getPropertyValue('--diffs-bg-addition-override')).toBe('light-dark(#CFF1D9, #204632)')
    expect(diffHost?.style.getPropertyValue('--diffs-bg-deletion-override')).toBe('light-dark(#FFD9D8, #502C35)')

    await waitFor(
      () => diffHost?.shadowRoot?.textContent?.includes('color-scheme: dark;') ?? false,
      'dark diff theme',
    )
  })

  it('labels deleted-file patches as deleted instead of created', async () => {
    const diffContent = [
      'diff --git a/test.md b/test.md',
      'deleted file mode 100644',
      '--- a/test.md',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-# Test',
    ].join('\n')

    await act(async () => {
      root.render(
        <EditToolPresentation
          active={false}
          wasCancelled={false}
          hasError={false}
          fileName="test.md"
          newFile={false}
          diffContent={diffContent}
          language="markdown"
          linesAdded={0}
          linesRemoved={1}
        />,
      )
    })

    expect(container.textContent).toContain('Deleted file')
    expect(container.textContent).not.toContain('Created file')
  })

  it('omits unmodified-line count separators in inline chat diffs', async () => {
    const oldLines = Array.from({ length: 120 }, (_, index) => `const line${index + 1} = ${index + 1}`)
    const newLines = [...oldLines]
    newLines[18] = 'const changedNearTop = true'
    newLines[92] = 'const changedNearBottom = true'

    await act(async () => {
      root.render(
        <EditToolPresentation
          active={false}
          wasCancelled={false}
          hasError={false}
          fileName="Example.tsx"
          oldContent={oldLines.join('\n')}
          newContent={newLines.join('\n')}
          linesAdded={2}
          linesRemoved={2}
        />,
      )
    })

    await waitFor(() => !!container.querySelector('diffs-container'), 'lazy diff preview')
    const diffHost = container.querySelector<HTMLElement>('diffs-container')
    expect(diffHost).not.toBeNull()

    await waitFor(
      () => diffHost?.shadowRoot?.textContent?.includes('changedNearBottom') ?? false,
      'inline diff render',
    )

    expect(diffHost?.shadowRoot?.textContent).not.toMatch(/\d+ unmodified lines/)
  })
})
