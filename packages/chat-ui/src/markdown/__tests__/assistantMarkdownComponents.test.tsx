// @vitest-environment jsdom

import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'

import {
  classifyAssistantFence,
  createAssistantMarkdownComponents,
  formatShellCommandCopyText,
  formatShellCommandSnippet,
  isShellCodeLanguage,
} from '../assistantMarkdownComponents'
import { MermaidBlock } from '../MermaidBlock'

const mermaidMock = vi.hoisted(() => ({
  render: vi.fn(),
}))
const streamdownMock = vi.hoisted(() => ({
  isCodeFenceIncomplete: false,
}))

vi.mock('../../agent-items/FileTreeView', () => ({
  FileTreeView: ({ content }: { content: string }) => <pre data-testid="file-tree">{content}</pre>,
}))

vi.mock('@streamdown/mermaid', () => ({
  mermaid: {
    getMermaid: () => ({
      render: mermaidMock.render,
    }),
  },
}))

vi.mock('streamdown', async (importOriginal) => ({
  ...await importOriginal<typeof import('streamdown')>(),
  useIsCodeFenceIncomplete: () => streamdownMock.isCodeFenceIncomplete,
}))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

class TestIntersectionObserver implements IntersectionObserver {
  readonly root = null
  readonly rootMargin = '0px'
  readonly thresholds = [0]

  disconnect() {}
  observe() {}
  takeRecords(): IntersectionObserverEntry[] { return [] }
  unobserve() {}
}

Object.defineProperty(globalThis, 'IntersectionObserver', {
  configurable: true,
  value: TestIntersectionObserver,
})

describe('assistant markdown shell blocks', () => {
  it('preserves known image dimensions and uses 16:9 only as the unknown fallback', () => {
    const components = createAssistantMarkdownComponents()
    const Image = components.img
    expect(Image).toBeTypeOf('function')

    const known = renderToStaticMarkup(
      <>{Image?.({ src: 'known.png', alt: 'Known', width: 120, height: 240 })}</>,
    )
    expect(known).toContain('aspect-ratio:0.5')
    expect(known).toContain('width:120px')
    expect(known).toContain('width="120"')
    expect(known).toContain('height="240"')

    const unknown = renderToStaticMarkup(
      <>{Image?.({ src: 'unknown.png', alt: 'Unknown' })}</>,
    )
    expect(unknown).toContain('aspect-ratio:1.7777777777777777')
    expect(unknown).toContain('width:300px')
  })

  it('keeps inline images compact, left-aligned, and rounded without stretching small images', () => {
    const Image = createAssistantMarkdownComponents().img
    const landscape = renderToStaticMarkup(
      <>{Image?.({ src: 'landscape.png', alt: 'Landscape', width: 1200, height: 630 })}</>,
    )
    expect(landscape).toContain('width:300px')
    expect(landscape).toContain('ml-0 mr-auto')
    expect(landscape).toContain('rounded-[8px]')
    expect(landscape).toContain('block h-auto w-full rounded-[8px]')

    const portrait = renderToStaticMarkup(
      <>{Image?.({ src: 'portrait.png', alt: 'Portrait', width: 600, height: 1200 })}</>,
    )
    expect(portrait).toContain('width:150px')
    expect(portrait).toContain('aspect-ratio:0.5')

    const small = renderToStaticMarkup(
      <>{Image?.({ src: 'small.png', alt: 'Small', width: 80, height: 60 })}</>,
    )
    expect(small).toContain('width:80px')
  })

  it('keeps text architecture diagrams as code instead of inferring a file tree', () => {
    expect(classifyAssistantFence('text')).toBe('code')
    expect(classifyAssistantFence('plaintext')).toBe('code')

    const architectureDiagram = [
      'Agent/harness events',
      '        │',
      '        ▼',
      'Main process: durable journal + compact materialized turn projections',
      '        │',
      '        ├── lightweight metadata ──► Host renderer',
      '        └── artifact references ───► On-demand detail loading',
      '',
    ].join('\n')
    const components = createAssistantMarkdownComponents()
    const Pre = components.pre
    const rendered = renderToStaticMarkup(
      <>
        {Pre?.({
          children: <code className="language-text">{architectureDiagram}</code>,
        })}
      </>,
    )

    expect(rendered).toContain('Agent/harness events')
    expect(rendered).toContain('lightweight metadata')
    expect(rendered).not.toContain('data-testid="file-tree"')
  })

  it('uses explicit fence languages for rich diagrams and file trees', () => {
    expect(classifyAssistantFence('mermaid')).toBe('mermaid')
    expect(classifyAssistantFence('tree')).toBe('file-tree')
    expect(classifyAssistantFence('directory')).toBe('file-tree')
    expect(classifyAssistantFence('structure')).toBe('file-tree')
    expect(classifyAssistantFence()).toBe('plain')
  })

  it('renders an untyped fence through the shared text block chrome', () => {
    const components = createAssistantMarkdownComponents()
    const Pre = components.pre
    const rendered = renderToStaticMarkup(
      <>
        {Pre?.({
          children: <code>{'RADIUS BROWSER — RENDER TEST\n$ echo "shell-looking line"\n'}</code>,
        })}
      </>,
    )

    expect(rendered).toContain('group/markdown-block')
    expect(rendered).toContain('data-language="text"')
    expect(rendered).toContain('aria-label="Copy code"')
    expect(rendered).toContain('RADIUS BROWSER — RENDER TEST')
    expect(rendered).not.toContain('class="my-2 overflow-x-auto"')
  })

  it('renders explicit tree fences through the file-tree surface', () => {
    const components = createAssistantMarkdownComponents()
    const Pre = components.pre
    const rendered = renderToStaticMarkup(
      <>
        {Pre?.({
          children: <code className="language-tree">{'src/\n└── index.ts\n'}</code>,
        })}
      </>,
    )

    expect(rendered).toContain('data-testid="file-tree"')
    expect(rendered).toContain('index.ts')
  })

  it('routes mermaid fences through the lazy diagram renderer', () => {
    const components = createAssistantMarkdownComponents()
    const Pre = components.pre
    const rendered = Pre?.({
      children: (
        <code className="language-mermaid">
          {'flowchart TD\n  A[Start] --> B[Finish]\n'}
        </code>
      ),
    })

    expect(React.isValidElement(rendered)).toBe(true)
    expect((rendered as React.ReactElement).type).toBe(React.Suspense)
  })

  it('renders Mermaid with the same Radius chrome as other fenced blocks', async () => {
    mermaidMock.render.mockResolvedValue({
      svg: '<svg viewBox="0 0 400 200" role="graphics-document" aria-roledescription="flowchart-v2"><text>Start</text></svg>',
    })
    const container = document.createElement('div')
    const root = createRoot(container)

    await act(async () => {
      root.render(<MermaidBlock code={'flowchart TD\n  A[Start] --> B[Finish]\n'} />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    const frame = container.querySelector('[data-chat-mermaid-block]')
    expect(frame?.className).toContain('rounded-[14px]')
    expect(frame?.className).toContain('bg-neutral-100')
    expect(frame?.textContent).toContain('mermaid')
    expect(frame?.querySelector('button[aria-label="Copy code"]')).not.toBeNull()
    const canvas = frame?.querySelector('[data-chat-mermaid-canvas]')
    expect(canvas?.querySelector('svg')).not.toBeNull()
    expect(canvas?.className).toContain('border-neutral-200')
    expect(canvas?.className).toContain('bg-white')
    expect(canvas?.className).toContain('rounded-lg')
    expect(canvas?.className).toContain('select-none')
    expect(canvas?.className).toContain('min-h-25')
    expect((canvas as HTMLElement | null)?.style.minHeight).toBe('6.25rem')
    expect(frame?.querySelector('button[aria-label="Zoom out"]')).not.toBeNull()
    expect(frame?.querySelector('button[aria-label="Zoom in"]')).not.toBeNull()
    expect(frame?.querySelector('button[aria-label="Reset diagram view"]')).not.toBeNull()
    expect(frame?.querySelector('button[aria-label="Download diagram"]')).not.toBeNull()
    expect(frame?.querySelector('button[aria-label="View fullscreen"]')).toBeNull()
    const zoomActions = frame?.querySelector('[data-chat-mermaid-zoom-actions]')
    const fileActions = frame?.querySelector('[data-chat-mermaid-file-actions]')
    expect(zoomActions?.className).toContain('left-2')
    expect(zoomActions?.className).toContain('flex-col')
    expect(zoomActions?.className).toContain('chat-mermaid-controls-surface')
    expect(zoomActions?.className).toContain('shadow-sm')
    expect(zoomActions?.className).toContain('opacity-0')
    expect(fileActions?.className).toContain('flex-row')
    expect(fileActions?.className).toContain('opacity-0')
    expect(fileActions?.className).not.toContain('absolute')
    expect(canvas?.contains(zoomActions ?? null)).toBe(true)
    expect(canvas?.contains(fileActions ?? null)).toBe(false)
    expect(frame?.firstElementChild?.contains(fileActions ?? null)).toBe(true)
    expect([...zoomActions?.querySelectorAll('button') ?? []].map((button) => button.getAttribute('aria-label'))).toEqual([
      'Zoom in',
      'Zoom out',
      'Reset diagram view',
    ])
    expect([...fileActions?.querySelectorAll('button') ?? []].map((button) => button.getAttribute('aria-label'))).toEqual([
      'Copy code',
      'Download diagram',
    ])
    expect(frame?.querySelector('[data-streamdown="mermaid-block"]')).toBeNull()
    expect(frame?.querySelector('[data-chat-mermaid-transform]')?.className).not.toContain('transition-transform')
    const transform = frame?.querySelector<HTMLElement>('[data-chat-mermaid-transform]')
    const vector = frame?.querySelector<HTMLElement>('[data-chat-mermaid-vector]')
    expect(transform?.style.willChange).toBe('auto')
    expect(transform?.style.transform).toContain('scale(1)')
    expect(vector?.style.width).toBe('400px')
    expect(vector?.style.maxWidth).toBe('100%')

    await act(async () => {
      frame?.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')?.click()
    })
    expect(transform?.style.transform).toContain('scale(1)')
    expect(vector?.style.width).toBe('440px')
    expect(vector?.style.maxWidth).toBe('110%')

    await act(async () => {
      frame?.querySelector<HTMLButtonElement>('button[aria-label="Reset diagram view"]')?.click()
    })
    expect(transform?.style.transform).toContain('scale(1)')
    expect(vector?.style.width).toBe('400px')
    expect(vector?.style.maxWidth).toBe('100%')

    const pinchEvent = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      deltaY: -10,
    })
    await act(async () => {
      canvas?.dispatchEvent(pinchEvent)
      await new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)))
    })
    expect(pinchEvent.defaultPrevented).toBe(true)
    expect(transform?.style.transform).toContain('scale(1.105)')
    expect(transform?.style.willChange).toBe('transform')
    expect(vector?.style.width).toBe('400px')
    expect(vector?.style.maxWidth).toBe('100%')

    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 130))
    })
    expect(transform?.style.transform).toContain('scale(1)')
    expect(transform?.style.willChange).toBe('auto')
    expect(vector?.style.width).toBe('442px')
    expect(vector?.style.maxWidth).toBe('110.5%')

    await act(async () => {
      frame?.querySelector<HTMLButtonElement>('button[aria-label="Reset diagram view"]')?.click()
    })

    expect(document.body.querySelector('[data-chat-mermaid-fullscreen]')).toBeNull()

    await act(async () => root.unmount())
  })

  it('keeps Mermaid streaming and rendering stages at the same height', async () => {
    const container = document.createElement('div')
    const root = createRoot(container)
    mermaidMock.render.mockImplementation(() => new Promise(() => {}))
    streamdownMock.isCodeFenceIncomplete = true

    const code = Array.from({ length: 20 }, (_, index) => `  State${index} --> State${index + 1}`).join('\n')

    await act(async () => {
      root.render(<MermaidBlock code={`stateDiagram-v2\n${code}\n`} />)
    })

    const streamingSource = container.querySelector<HTMLElement>('pre[data-language="mermaid"]')
    expect(streamingSource?.style.height).toBe('18rem')
    expect(streamingSource?.style.maxHeight).toBe('18rem')

    streamdownMock.isCodeFenceIncomplete = false
    await act(async () => {
      root.render(<MermaidBlock code={`stateDiagram-v2\n${code}\n`} />)
      await Promise.resolve()
    })

    const loadingStage = container.querySelector<HTMLElement>('[data-chat-mermaid-loading]')
    expect(loadingStage?.className).toContain('min-h-25')
    expect(loadingStage?.style.height).toBe('18rem')

    await act(async () => root.unmount())
    streamdownMock.isCodeFenceIncomplete = false
  })

  it('recognizes shell language aliases', () => {
    expect(isShellCodeLanguage('bash')).toBe(true)
    expect(isShellCodeLanguage('shell')).toBe(true)
    expect(isShellCodeLanguage('zsh')).toBe(true)
    expect(isShellCodeLanguage('typescript')).toBe(false)
  })

  it('formats unprompted shell snippets with prompts', () => {
    expect(formatShellCommandSnippet('cd radius && pnpm build\ncd radius && pnpm test\n')).toBe(
      '$ cd radius && pnpm build\n$ cd radius && pnpm test',
    )
  })

  it('preserves snippets that already include prompts', () => {
    expect(formatShellCommandSnippet('$ pnpm test\noutput')).toBe('$ pnpm test\noutput')
  })

  it('copies shell snippets without prompt characters', () => {
    expect(formatShellCommandCopyText('cd radius && pnpm build\ncd radius && pnpm test\n')).toBe(
      'cd radius && pnpm build\ncd radius && pnpm test',
    )
    expect(formatShellCommandCopyText('$ pnpm test\n> node -v\noutput')).toBe(
      'pnpm test\nnode -v\noutput',
    )
  })

  it('keeps shell comments as comments when copying', () => {
    expect(formatShellCommandCopyText('# clean install\n# rm -rf node_modules\npnpm install\n')).toBe(
      '# clean install\n# rm -rf node_modules\npnpm install',
    )
    expect(formatShellCommandCopyText('$ pnpm test # run once\n  # indented note')).toBe(
      'pnpm test # run once\n  # indented note',
    )
  })

  it('prompts commands but not comments in unprompted snippets', () => {
    expect(formatShellCommandSnippet('# install deps\npnpm install\n\n#!/bin/sh\npnpm test')).toBe(
      '# install deps\n$ pnpm install\n\n#!/bin/sh\n$ pnpm test',
    )
  })

  it('renders bash fences as the Shell surface instead of a generic code block', () => {
    const components = createAssistantMarkdownComponents()
    const Pre = components.pre
    expect(Pre).toBeTypeOf('function')

    const rendered = renderToStaticMarkup(
      <>
        {Pre?.({
          children: (
            <code className="language-bash">
              {'cd radius && pnpm build\ncd radius && pnpm test\n'}
            </code>
          ),
        })}
      </>,
    )

    expect(rendered).toContain('Shell')
    expect(rendered).toContain('$ cd radius &amp;&amp; pnpm build')
    expect(rendered).toContain('$ cd radius &amp;&amp; pnpm test')
    expect(rendered).not.toContain('data-language')
  })

  it.each([
    {
      name: 'shell',
      language: 'bash',
      code: '$ pnpm test\n> node -v\n',
      buttonLabel: 'Copy shell commands',
      expectedCopy: 'pnpm test\nnode -v',
    },
    {
      name: 'generic',
      language: 'js',
      code: 'console.log("copied")\n',
      buttonLabel: 'Copy code',
      expectedCopy: 'console.log("copied")\n',
    },
  ])('copies $name fenced blocks through the Radius clipboard bridge', async ({
    language,
    code,
    buttonLabel,
    expectedCopy,
  }) => {
    const writeClipboardText = vi.fn().mockResolvedValue(true)
    const navigatorWriteText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(window, 'browserShell', {
      configurable: true,
      value: { writeClipboardText },
    })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: navigatorWriteText },
    })

    const components = createAssistantMarkdownComponents()
    const Pre = components.pre
    const container = document.createElement('div')
    const root = createRoot(container)

    await act(async () => {
      root.render(
        <>
          {Pre?.({
            children: <code className={`language-${language}`}>{code}</code>,
          })}
        </>,
      )
    })

    const copyButton = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${buttonLabel}"]`,
    )
    expect(copyButton).not.toBeNull()
    await act(async () => {
      copyButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(writeClipboardText).toHaveBeenCalledOnce()
    expect(writeClipboardText).toHaveBeenCalledWith(expectedCopy)
    expect(navigatorWriteText).not.toHaveBeenCalled()

    await act(async () => root.unmount())
    Reflect.deleteProperty(window, 'browserShell')
    Reflect.deleteProperty(navigator, 'clipboard')
  })

  it('renders generic code fences with the shell-style block frame', () => {
    const components = createAssistantMarkdownComponents()
    const Pre = components.pre
    expect(Pre).toBeTypeOf('function')

    const rendered = renderToStaticMarkup(
      <>
        {Pre?.({
          children: (
            <code className="language-js">
              {'CreateTweet\nDeleteTweet\nFavoriteTweet\n'}
            </code>
          ),
        })}
      </>,
    )

    expect(rendered).toContain('rounded-[14px]')
    expect(rendered).toContain('js')
    expect(rendered).toContain('CreateTweet')
    expect(rendered).toContain('aria-label="Copy code"')
    expect(rendered).not.toContain('<header')
    expect(rendered).not.toContain('border-b')
  })

  it('renders local file links with a leading file icon and line label', () => {
    const components = createAssistantMarkdownComponents({
      normalizeHref: (href) => href.includes('DEVELOPMENT.md')
        ? 'radius://files/?path=%2Frepo%2Fapp%2FDEVELOPMENT.md'
        : 'radius://files/?path=%2Frepo%2Fapp%2Fpackage.json&line=7',
      fileLinkFromHref: (href) => href.includes('DEVELOPMENT.md')
        ? { filePath: '/repo/app/DEVELOPMENT.md' }
        : {
            filePath: '/repo/app/package.json',
            line: 7,
          },
    })
    const Anchor = components.a
    expect(Anchor).toBeTypeOf('function')

    const rendered = renderToStaticMarkup(
      <>
        {Anchor?.({
          href: 'file:///repo/app/package.json?line=7',
          children: 'package.json',
        })}
      </>,
    )

    expect(rendered).toContain('data-chat-file-link=""')
    expect(rendered).toContain('data-chat-file-link-icon=""')
    expect(rendered).toContain('href="radius://files/?path=%2Frepo%2Fapp%2Fpackage.json&amp;line=7"')
    expect(rendered).toContain('package.json (line 7)')
    expect(rendered).toContain('no-underline')
    expect(rendered).toContain('text-[#339CFF]')
    expect(rendered).toContain('decoration-[#339CFF]')
    expect(rendered).toContain('hover:decoration-dotted')
    expect(rendered).toContain('data-chat-path-icon="file"')
    expect(rendered).toContain('align-middle')

    const markdownRendered = renderToStaticMarkup(
      <>
        {Anchor?.({
          href: 'file:///repo/app/DEVELOPMENT.md',
          children: 'DEVELOPMENT.md',
        })}
      </>,
    )
    expect(markdownRendered).toContain('data-chat-path-icon="file"')
    expect(markdownRendered).toContain('markdown%7C')
  })

  it('renders a folder icon for a path ending in a slash', () => {
    const path = '/repo/radius/src/'
    const components = createAssistantMarkdownComponents({
      fileLinkFromHref: filePath => ({ filePath }),
    })
    const rendered = renderToStaticMarkup(<>{components.a?.({ href: path, children: 'radius/src/' })}</>)

    expect(rendered).toContain('data-chat-path-icon="folder"')
    expect(rendered).toContain('href="/repo/radius/src/"')
    expect(rendered).toContain('radius/src/</a>')
  })

  it('uses a Git folder icon only for resolved worktree roots', async () => {
    const worktree = '/checkouts/release candidate'
    const resolveIsWorktree = vi.fn(async (path: string) => path === worktree)
    const components = createAssistantMarkdownComponents({
      fileLinkFromHref: filePath => ({ filePath, resolveIsWorktree }),
    })
    const container = document.createElement('div')
    const root = createRoot(container)
    for (const path of [worktree, `${worktree}/README.md`]) {
      await act(async () => {
        root.render(<>{components.a?.({ href: path, children: 'View changes' })}</>)
      })
      const link = container.querySelector('a')
      expect(link?.getAttribute('href')).toBe(path)
      expect(link?.querySelector('[data-chat-path-icon]')?.getAttribute('data-chat-path-icon'))
        .toBe(path === worktree ? 'worktree' : 'file')
    }
    await act(async () => root.unmount())
  })

  it('routes local file clicks through the host instead of native window.open', async () => {
    const openFileHref = vi.fn(() => true)
    const components = createAssistantMarkdownComponents({
      normalizeHref: () => 'radius://files/?path=%2Frepo%2Fsample.png',
      fileLinkFromHref: () => ({ filePath: '/repo/sample.png' }),
      openFileHref,
    })
    const Anchor = components.a
    const container = document.createElement('div')
    const root = createRoot(container)
    await act(async () => {
      root.render(<>{Anchor?.({ href: '/repo/sample.png', children: 'sample.png' })}</>)
    })

    const link = container.querySelector('a')
    expect(link).not.toBeNull()
    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    await act(async () => link?.dispatchEvent(click))

    expect(openFileHref).toHaveBeenCalledWith('radius://files/?path=%2Frepo%2Fsample.png')
    expect(click.defaultPrevented).toBe(true)
    await act(async () => root.unmount())
  })
})
