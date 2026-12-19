// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { InterleavedExploreItem, ToolItem } from '@inspector/chat-core'

vi.mock('@lobehub/icons', () => ({ Claude: () => null }))

import { ToolHostProvider } from '../../tools/ToolHostContext'
import { CommandOutputArchive } from '../../tools/CommandOutputArchive'
import { SharedInterleavedExploreView } from '../SharedInterleavedExploreView'
import { collectChatFileChanges } from '../../shells/ChatScrollableTranscript'
import { toolTypographyFixture } from '../../../../../radius/test/chat-surface/fixtures/tool-typography.mjs'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

function commandTool(overrides: Partial<ToolItem> = {}): ToolItem {
  return {
    kind: 'tool',
    key: 'tool-1',
    runId: 'run-1',
    callId: 'call-1',
    label: 'Running printf hello',
    status: 'started',
    toolName: 'CodexCommandExec',
    tool: {
      kind: 'terminal',
      protocol: 'bash',
      isExploreLike: true,
      command: 'printf hello',
    },
    payload: {
      args: { command: 'printf hello' },
      streamingOutput: 'hello',
    },
    ...overrides,
  }
}

function activeExploreItem(tool: ToolItem): InterleavedExploreItem {
  return {
    kind: 'interleaved-explore',
    key: 'work-1',
    runId: 'run-1',
    isActive: true,
    items: [tool],
  }
}

function completedExploreItem(tools: ToolItem[]): InterleavedExploreItem {
  return {
    kind: 'interleaved-explore',
    key: 'work-1',
    runId: 'run-1',
    isActive: false,
    items: tools,
  }
}

function liveEditTool(linesAdded: number, linesRemoved: number, status: ToolItem['status'] = 'streaming'): ToolItem {
  return {
    kind: 'tool',
    key: 'edit-1',
    runId: 'run-1',
    callId: 'edit-call-1',
    label: 'Applying patch',
    status,
    toolName: 'CodexApplyPatch',
    tool: {
      kind: 'edit',
      protocol: 'native',
      isExploreLike: false,
    },
    payload: {
      args: { path: 'index.html' },
      result: {
        success: {
          path: 'index.html',
          kind: 'modify',
          diffString: '@@ -1 +1 @@\n-old\n+new',
          linesAdded,
          linesRemoved,
        },
      },
    },
  }
}

describe('SharedInterleavedExploreView', () => {
  it.each(['Write', 'Edit'])('hides an older pathless %s start until its filename arrives', async toolName => {
    const container = document.createElement('div')
    const root = createRoot(container)
    const tool = commandTool({
      toolName, label: toolName, payload: {},
      tool: { kind: toolName === 'Write' ? 'write' : 'edit', protocol: 'native', isExploreLike: false },
    })
    try {
      await act(async () => root.render(<SharedInterleavedExploreView item={activeExploreItem(tool)} isStreaming />))
      expect(container.childNodes).toHaveLength(0)
      const named = { ...tool, payload: { args: { file_path: 'preview.ts' } } }
      await act(async () => root.render(<SharedInterleavedExploreView item={activeExploreItem(named)} isStreaming />))
      expect(container.textContent).toContain('preview.ts')
    } finally {
      await act(async () => root.unmount())
    }
  })

  it.each(['cancelled', 'skipped', 'completed'] as const)('does not report an unsuccessful write as an edit (%s)', async status => {
    const container = document.createElement('div')
    const root = createRoot(container)
    const tool = commandTool({
      toolName: 'Write', label: 'Writing', status,
      tool: { kind: 'write', protocol: 'native', isExploreLike: false },
      payload: {
        args: { file_path: 'preview.ts', content: 'proposed' },
        ...(status === 'completed' ? { result: { error: { message: 'Write failed' } } } : {}),
      },
    })
    try {
      await act(async () => root.render(<SharedInterleavedExploreView item={completedExploreItem([tool])} isStreaming={false} />))
      expect(container.textContent).toContain(status === 'completed' ? 'Failed file write' : 'Stopped file write')
      expect(container.textContent).toContain('preview.ts')
      expect(container.textContent).not.toMatch(/Created|Edited/)
      expect(collectChatFileChanges([completedExploreItem([tool])])).toEqual([])
    } finally {
      await act(async () => root.unmount())
    }
  })

  it('shows a Claude fetch as soon as its URL is known and constrains the text itself', async () => {
    const container = document.createElement('div')
    const root = createRoot(container)
    const fetch = commandTool({toolName:'WebFetch',label:'Fetching page',tool:{kind:'browser',protocol:'native',isExploreLike:true},payload:{args:{url:'https://public-documentation-reference.example.org/reference'}}})
    try {
      await act(async () => root.render(<SharedInterleavedExploreView item={activeExploreItem(fetch)} isStreaming />))
      const title = container.querySelector('[data-streaming-style-part="interleaved-title"]')
      expect(title?.textContent).toBe('Fetching public-documentation-reference.example.org/reference')
      expect(title?.classList.contains('truncate')).toBe(true)
      expect(title?.classList.contains('min-w-0')).toBe(true)
      expect(container.querySelector('[data-streaming-style-part="interleaved-header"]')?.className).not.toContain('100vw')
      await act(async () => root.render(<SharedInterleavedExploreView item={activeExploreItem({...fetch,payload:{args:{}}})} isStreaming />))
      expect(container.textContent).toBe('')
    } finally { await act(async () => root.unmount()) }
  })
  it('renders cua_repl as described computer activity with its application target', async () => {
    const computerUseTool = commandTool({
      callId: 'computer-use-preview',
      toolName: 'computer_use',
      label: 'Inspect the open PDF',
      status: 'completed',
      tool: {
        kind: 'browser',
        protocol: 'mcp',
        isExploreLike: true,
        mcp: { serverId: 'cua_repl', toolName: 'js' },
      },
      payload: {
        args: {
          title: 'Inspect the open PDF',
          browserTarget: {
            applicationName: 'Preview',
            label: 'Preview',
          },
        },
      },
    })
    const renderBrowserActivityIcon = vi.fn(({ target }) => (
      <span data-testid="application-icon" data-application-name={target.applicationName} />
    ))

    await act(async () => {
      root.render(
        <ToolHostProvider
          value={{
            isGlobalStreaming: false,
            pendingMcpToolCalls: [],
            approvalMode: 'run_everything',
            renderBrowserActivityIcon,
          }}
        >
          <SharedInterleavedExploreView
            item={completedExploreItem([computerUseTool])}
            isStreaming={false}
          />
        </ToolHostProvider>,
      )
    })

    expect(container.textContent).toContain('Inspect the open PDF')
    expect(container.textContent).not.toContain('js:cua_repl')
    expect(container.querySelector('[data-testid="application-icon"]')?.getAttribute('data-application-name'))
      .toBe('Preview')
  })

  it('preloads every application target while disclosure subrows remain unmounted', async () => {
    const tools = ['Preview', 'Slashy'].map((applicationName, index) => commandTool({
      key: `computer-${index}`,
      callId: `computer-${index}`,
      toolName: 'computer_use',
      label: `Inspect ${applicationName}`,
      status: 'completed',
      tool: { kind: 'browser', protocol: 'mcp', isExploreLike: true, mcp: { serverId: 'cua_repl', toolName: 'js' } },
      payload: { args: { title: `Inspect ${applicationName}`, browserTarget: { applicationName } } },
    }))
    const preloadBrowserActivityIcons = vi.fn()
    const renderBrowserActivityIcon = vi.fn(({ target }) => <span data-app-icon={target.applicationName} />)
    await act(async () => root.render(
      <ToolHostProvider value={{
        isGlobalStreaming: false, pendingMcpToolCalls: [], approvalMode: 'run_everything',
        preloadBrowserActivityIcons, renderBrowserActivityIcon,
      }}>
        <SharedInterleavedExploreView item={completedExploreItem(tools)} isStreaming={false} />
      </ToolHostProvider>,
    ))
    expect(preloadBrowserActivityIcons).toHaveBeenCalledWith([
      expect.objectContaining({ applicationName: 'Preview' }),
      expect.objectContaining({ applicationName: 'Slashy' }),
    ])
    expect(container.querySelector('[data-streaming-style-part="interleaved-body-wrapper"]')).toBeNull()
    expect(container.querySelectorAll('[data-app-icon]').length).toBe(1)
    const summary = container.querySelector('[data-streaming-style-part="interleaved-button"]')!
    expect(summary.getAttribute('aria-expanded')).toBe('false')
    await act(async () => summary.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(container.querySelectorAll('[data-app-icon]').length).toBe(3)
    expect(preloadBrowserActivityIcons).toHaveBeenCalledTimes(1)
  })

  it('renders persisted cua_repl wrapper events with the computer-use UI', async () => {
    const legacyComputerUseTool = commandTool({
      callId: 'legacy-computer-use-preview',
      toolName: 'CodexMcpTool',
      label: 'js:cua_repl',
      status: 'completed',
      tool: {
        kind: 'unknown',
        protocol: 'mcp',
        isExploreLike: true,
        mcp: { serverId: 'cua_repl', toolName: 'js' },
      },
      payload: {
        args: {
          title: 'Inspect the open PDF',
          code: 'let app = await cua.getApp("Preview");',
        },
      },
    })
    const renderBrowserActivityIcon = vi.fn(({ target }) => (
      <span data-testid="application-icon" data-application-name={target.applicationName} />
    ))

    await act(async () => {
      root.render(
        <ToolHostProvider
          value={{
            isGlobalStreaming: false,
            pendingMcpToolCalls: [],
            approvalMode: 'run_everything',
            renderBrowserActivityIcon,
          }}
        >
          <SharedInterleavedExploreView
            item={completedExploreItem([legacyComputerUseTool])}
            isStreaming={false}
          />
        </ToolHostProvider>,
      )
    })

    expect(container.textContent).toContain('Inspect the open PDF')
    expect(container.textContent).not.toContain('js:cua_repl')
    expect(container.querySelector('[data-testid="application-icon"]')?.getAttribute('data-application-name'))
      .toBe('Preview')
  })

  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  it.each(['printf sample', 'cat sample.txt', 'rg sample .', 'ls .', 'find . -name sample'])('opens archived output only inside expanded command output: %s', async (command) => {
    const openInEditor = vi.fn()
    const tool = commandTool({
      status: 'completed',
      tool: { kind: 'terminal', protocol: 'bash', isExploreLike: true, command },
      payload: { args: { command }, result: { success: {
        command, stdout: 'output preview', exitCode: 0,
        outputArchive: { path: '/tmp/saved-command-output.txt', bytes: 212000 },
      } } },
    })
    await act(async () => {
      root.render(<ToolHostProvider value={{ openInEditor }}>
        <SharedInterleavedExploreView item={completedExploreItem([tool])} isStreaming={false} />
      </ToolHostProvider>)
    })
    expect(container.querySelector('[data-command-output-archive]')).toBeNull()
    expect(container.querySelector('[data-streaming-style-part="interleaved-command-shell"]')).toBeNull()
    await act(async () => container.querySelector<HTMLButtonElement>('[data-streaming-style-part="interleaved-button"]')!.click())
    const detail = container.querySelector<HTMLButtonElement>('[data-streaming-style-part="interleaved-command-title"]')
    if (detail) await act(async () => detail.click())
    const link = container.querySelector<HTMLButtonElement>('[data-streaming-style-part="interleaved-command-shell"] [data-command-output-archive] button')
    expect(link?.textContent).toBe('Open saved output (208 KiB)')
    await act(async () => { link?.click() })
    expect(openInEditor).toHaveBeenCalledWith('/tmp/saved-command-output.txt')
  })

  it.each(['light', 'dark'])('hides archive summary lines but preserves inspectable output in %s', async (theme) => {
    container.className = theme
    const fixture = toolTypographyFixture()
    const openInEditor = vi.fn()
    await act(async () => root.render(
      <ToolHostProvider value={{ openInEditor }}>
        <SharedInterleavedExploreView item={completedExploreItem(fixture.tools as ToolItem[])} isStreaming={false} />
      </ToolHostProvider>,
    ))
    const summary = container.querySelector<HTMLButtonElement>('[data-streaming-style-part="interleaved-button"]')!
    expect(summary.textContent).toBe(fixture.expectedSummary)
    expect(summary.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('[data-command-output-archive]')).toBeNull()
    await act(async () => summary.click())
    expect(summary.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector('[data-streaming-style-part="interleaved-body-wrapper"]')).not.toBeNull()
    expect(container.querySelector('[data-command-output-archive]')).toBeNull()
    const commands = container.querySelectorAll<HTMLButtonElement>('[data-streaming-style-part="interleaved-command-title"]')
    await act(async () => commands[commands.length - 1].click())
    const archive = container.querySelector<HTMLButtonElement>('[data-streaming-style-part="interleaved-command-shell"] [data-command-output-archive] button')!
    expect(archive.textContent).toBe(fixture.expectedArchive)
    await act(async () => archive.click())
    expect(openInEditor).toHaveBeenCalledWith('/tmp/radius-tool-typography-fixture/output.txt')
    await act(async () => summary.click())
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })
    expect(container.querySelector('[data-command-output-archive]')).toBeNull()
  })

  it('preserves standalone archive fallback and warning styles', async () => {
    const payload = { result: { success: { outputArchive: { path: '/tmp/synthetic.txt', bytes: 1024 } } } }
    await act(async () => root.render(<CommandOutputArchive payload={payload} />))
    const archive = container.querySelector('[data-command-output-archive]')!
    expect(archive.textContent).toBe('Saved output (1 KiB)')
    expect(archive.classList.contains('text-xs')).toBe(true)
    const className = archive.className
    await act(async () => root.render(<CommandOutputArchive payload={{ result: { success: { outputArchiveUnavailable: true } } }} />))
    expect(container.querySelector('p')?.className).toBe(className)
  })

  it('preserves the host-rendered archive action and its options', async () => {
    const renderOpenInEditor = vi.fn((_path, options) => <button>{options.children}</button>)
    await act(async () => root.render(
      <ToolHostProvider value={{ renderOpenInEditor }}>
        <CommandOutputArchive payload={{ result: { success: { outputArchive: { path: '/tmp/synthetic.txt', bytes: 1024 } } } }} />
      </ToolHostProvider>,
    ))
    expect(renderOpenInEditor).toHaveBeenCalledWith('/tmp/synthetic.txt', { size: 'sm', showLabel: true, children: 'Open saved output (1 KiB)' })
    expect(container.querySelector('[data-command-output-archive]')?.classList.contains('text-xs')).toBe(true)
  })

  it('renders individual creation subrows and panels while keeping the cumulative five-file summary', async () => {
    const files = Array.from({ length: 5 }, (_, index) => ({
      path: `line-${index + 1}.txt`, kind: 'add', newFile: true, linesAdded: 1, linesRemoved: 0,
      diffString: `@@ -0,0 +1 @@\n+This is line ${index + 1}.`,
    }))
    const tools = files.map((file, index): ToolItem => ({
      ...liveEditTool(1, 0, 'completed'),
      key: `edit-${index + 1}`,
      callId: `edit-call-${index + 1}`,
      payload: {
        args: { path: file.path },
        result: { success: { ...file, files: [file], snapshotScope: 'item' } },
        turnFileSnapshot: {
          args: { path: index === 0 ? file.path : `${index + 1} files` },
          result: { success: {
            files: files.slice(0, index + 1), path: index === 0 ? file.path : `${index + 1} files`,
            linesAdded: index + 1, linesRemoved: 0, newFile: true, snapshotScope: 'turn',
          } },
        },
      },
    }))
    const renderTool = vi.fn((tool: ToolItem) => {
      const payload = tool.payload as { result: { success: { files: { path: string }[] } } }
      return <div data-testid="individual-diff">{payload.result.success.files.map((file) => file.path).join(', ')}</div>
    })
    await act(async () => {
      root.render(<SharedInterleavedExploreView item={completedExploreItem(tools)} isStreaming={false} renderTool={renderTool} />)
    })
    const header = container.querySelector<HTMLButtonElement>('[data-streaming-style-part="interleaved-button"]')
    expect(header?.textContent).toContain('Created 5 files')
    await act(async () => { header?.click() })
    const rows = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-streaming-style-part="interleaved-file-change-title"]'))
    expect(rows).toHaveLength(5)
    for (const [index, row] of rows.entries()) {
      expect(row.textContent).toContain('Created')
      expect(row.querySelector('[data-interleaved-file-link]')?.textContent).toBe(files[index].path)
      expect(row.textContent).toContain('+1-0')
      await act(async () => { row.click() })
    }
    expect(Array.from(container.querySelectorAll('[data-testid="individual-diff"]'), (panel) => panel.textContent))
      .toEqual(files.map((file) => file.path))
    const summary = collectChatFileChanges(tools)
    expect(summary.map((file) => ({ path: file.path, additions: file.additions, deletions: file.deletions })))
      .toEqual(files.map((file) => ({ path: file.path, additions: 1, deletions: 0 })))
  })

  it('keeps rolling turn totals in the header and call-specific totals in the expanded edit', async () => {
    const renderTool = vi.fn<(tool: ToolItem) => React.ReactNode>(() => <div data-testid="individual-diff" />)
    const render = async (linesAdded: number) => {
      const tool = liveEditTool(2, 1)
      tool.payload = {
        ...(tool.payload as Record<string, unknown>),
        turnFileSnapshot: {
          args: { path: 'index.html' },
          result: { success: {
            path: 'index.html', kind: 'modify', linesAdded, linesRemoved: 67, snapshotScope: 'turn',
            files: [{ path: 'index.html', kind: 'modify', linesAdded, linesRemoved: 67 }],
          } },
        },
      }
      await act(async () => {
        root.render(<SharedInterleavedExploreView item={activeExploreItem(tool)} isStreaming renderTool={renderTool} />)
      })
      return tool
    }
    const header = () => container.querySelector<HTMLButtonElement>('[data-streaming-style-part="interleaved-button"]')
    await render(91)
    expect(header()?.querySelector('[aria-label="91"]')).not.toBeNull()
    expect(header()?.querySelector('[aria-label="67"]')).not.toBeNull()
    const tool = await render(93)
    expect(header()?.querySelector('[aria-label="93"]')).not.toBeNull()
    expect(collectChatFileChanges([tool])).toMatchObject([{ path: 'index.html', additions: 93, deletions: 67 }])
    await act(async () => { header()?.click() })
    expect(renderTool.mock.calls.at(-1)?.[0]).toMatchObject({
      payload: { result: { success: { path: 'index.html', linesAdded: 2, linesRemoved: 1 } } },
    })
  })

  it.each([
    { kind: 'modify', snapshotKind: 'add', activeLabel: 'Editing', completedLabel: 'Edited', added: 2, removed: 2 },
    { kind: 'add', snapshotKind: 'modify', activeLabel: 'Creating', completedLabel: 'Created', added: 2, removed: 0 },
    { kind: 'delete', snapshotKind: 'modify', activeLabel: 'Deleting', completedLabel: 'Deleted', added: 0, removed: 2 },
  ])('keeps the $kind operation label when the cumulative snapshot says $snapshotKind', async ({
    kind, snapshotKind, activeLabel, completedLabel, added, removed,
  }) => {
    const file = {
      path: 'index.html', kind, newFile: kind === 'add', linesAdded: added, linesRemoved: removed,
      diffString: `@@ -1,${removed} +1,${added} @@\n${'-old\n'.repeat(removed)}${'+new\n'.repeat(added)}`,
    }
    const renderTool = vi.fn<(tool: ToolItem) => React.ReactNode>(() => <div data-testid="individual-diff" />)
    const makeTool = (linesAdded: number, status: ToolItem['status']): ToolItem => {
      const snapshotFile = {
        path: 'index.html', kind: snapshotKind, newFile: snapshotKind === 'add', linesAdded, linesRemoved: 0,
      }
      return {
        ...liveEditTool(added, removed, status),
        payload: {
          args: { path: file.path },
          result: { success: { ...file, files: [file], snapshotScope: 'item' } },
          turnFileSnapshot: {
            args: { path: file.path },
            result: { success: { ...snapshotFile, files: [snapshotFile], snapshotScope: 'turn' } },
          },
        },
      }
    }
    const header = () => container.querySelector<HTMLButtonElement>('[data-streaming-style-part="interleaved-button"]')
    const renderActive = async (linesAdded: number, status: ToolItem['status']) => {
      const tool = makeTool(linesAdded, status)
      await act(async () => {
        root.render(<SharedInterleavedExploreView item={activeExploreItem(tool)} isStreaming renderTool={renderTool} />)
      })
      return tool
    }

    await renderActive(48, 'streaming')
    expect(header()?.textContent).toContain(activeLabel)
    expect(header()?.querySelector('[aria-label="48"]')).not.toBeNull()
    await act(async () => { header()?.click() })
    expect(header()?.textContent).toContain(activeLabel)
    expect(renderTool.mock.calls.at(-1)?.[0]).toMatchObject({
      payload: { result: { success: { kind, linesAdded: added, linesRemoved: removed } } },
    })

    const tool = await renderActive(50, 'streaming')
    expect(header()?.textContent).toContain(activeLabel)
    expect(header()?.querySelector('[aria-label="50"]')).not.toBeNull()
    expect(collectChatFileChanges([tool])).toMatchObject([{ path: 'index.html', additions: 50, deletions: 0 }])

    const completedTool = await renderActive(50, 'completed')
    expect(header()?.textContent).toContain(completedLabel)
    await act(async () => {
      root.render(<SharedInterleavedExploreView
        item={completedExploreItem([completedTool, commandTool({ status: 'completed' })])}
        isStreaming={false}
        renderTool={renderTool}
      />)
    })
    expect(header()?.textContent).toContain(`${completedLabel} 1 file, ran 1 command`)
    const row = container.querySelector('[data-streaming-style-part="interleaved-file-change-title"]')
    expect(row?.textContent).toContain(completedLabel)
    expect(row?.textContent).toContain(`+${added}-${removed}`)
  })

  it('names a session move and a hook for what happened, not as "Running tool" or a doubled verb', async () => {
    const moveTool = (key: string, machine: string, result?: Record<string, unknown>, status: ToolItem['status'] = 'completed'): ToolItem => ({
      kind: 'tool',
      key,
      runId: 'run-1',
      callId: key,
      label: 'switch_workspace',
      status,
      toolName: 'mcp__radius_workspace__switch_workspace',
      tool: { kind: 'unknown', protocol: 'mcp', isExploreLike: false, mcp: { serverId: 'radius_workspace', toolName: 'switch_workspace' } },
      payload: { args: { machine }, ...(result ? { result } : {}) },
    })
    const hookTool = (key: string, label: string): ToolItem => ({
      kind: 'tool',
      key,
      runId: 'run-1',
      callId: key,
      label,
      status: 'completed',
      toolName: 'Hook',
      tool: { kind: 'unknown', protocol: 'native', isExploreLike: false },
      payload: { result: { success: { text: 'done' } } },
    })
    await act(async () => {
      root.render(
        <SharedInterleavedExploreView
          item={completedExploreItem([
            hookTool('hook-1', 'Ran Stop hook: notify-team'),
            hookTool('hook-2', 'Hook failed: lint-gate'),
            moveTool('move-1', 'mini', { error: { message: 'There is no folder /Users/me on mini.' } }),
            moveTool('move-2', 'mini', { success: { text: 'The move to mini:/Users/dev is scheduled.' } }),
            moveTool('move-3', 'local', { success: { text: 'The move to this Mac:/Users/me/app is scheduled.' } }),
            // Stopped while the other Mac was being checked: no answer came back, so nothing was scheduled.
            moveTool('move-4', 'studio', undefined, 'completed'),
            moveTool('move-5', 'desk', undefined, 'cancelled'),
            moveTool('move-6', 'attic', undefined, 'started'),
            // The harness reports the finished move into the row of the call that asked for it.
            moveTool('move-7', 'den', { success: { text: 'From this Mac:/Users/me/app\nTo den:/Users/dev\nTook 2.4 s', move: { state: 'moved' } } }),
            // Live again after its own answer: the session is on its way.
            moveTool('move-8', 'loft', { success: { text: 'The move to loft:/Users/dev is scheduled.' } }, 'started'),
            // Codex names the tool plainly, and reports a refusal as the error text itself.
            { ...moveTool('move-9', 'shed', { error: 'There is no folder /Users/me on shed.' }), toolName: 'switch_workspace', tool: { kind: 'unknown', protocol: 'native', isExploreLike: false } },
            { ...moveTool('move-10', 'barn', { success: { text: 'From this Mac:/x\nTo barn:/Users/dev\nTook 1.0 s', move: { state: 'moved' } } }), toolName: 'switch_workspace', tool: { kind: 'unknown', protocol: 'native', isExploreLike: false } },
            {
              ...moveTool('move-11', 'local', { success: { text: 'From /tmp/a\nTo /Users/dev/worktrees/feature-branch\nTook 1.2 s', move: { state: 'moved' } } }),
              payload: {
                ...moveTool('move-11', 'local', { success: { text: 'From /tmp/a\nTo /Users/dev/worktrees/feature-branch\nTook 1.2 s', move: { state: 'moved' } } }).payload,
                args: { machine: 'local', path: '/Users/dev/worktrees/feature-branch' },
              },
            },
            moveTool('move-12', 'Cloud Mac (6536)', { success: { text: 'From this Mac:/x\nTo Cloud Mac:/Users/dev\nTook 2.0 s', move: { state: 'moved' } } }),
          ])}
          isStreaming={false}
        />,
      )
    })
    const header = container.querySelector<HTMLButtonElement>('[data-streaming-style-part="interleaved-button"]')
    // Hooks are not commands the model ran.
    expect(header?.textContent).toContain('Ran 2 hooks, called 10 tools, calling 2 tools')
    await act(async () => { header?.click() })
    const text = container.textContent ?? ''
    expect(text).toContain('Ran Stop hook: notify-team')
    expect(text).toContain('Ran hook: lint-gate (failed)')
    expect(text).not.toContain('Ran Ran')
    // The opening words and the destination are separate spans, spaced by the row's layout.
    // A refusal and a finished move open to their details, so each is one row title.
    expect(text).toContain('Could not move to mini')
    expect(text).toContain('Moved to den')
    expect(text).toContain('Movingto loft')
    expect(text).toContain('Could not move to shed')
    expect(text).toContain('Moved to barn')
    expect(text).toContain('Moved to feature-branch')
    expect(text).toContain('Moved to Cloud Mac')
    expect(text).not.toContain('Cloud Mac (6536)')
    expect(text).toContain('Started moveto mini')
    expect(text).toContain('Started moveto this Mac')
    expect(text).toContain('Did not moveto studio')
    expect(text).toContain('Did not moveto desk')
    // A call that is still running has not been answered yet.
    expect(text).toContain('Movingto attic')
    expect(text).not.toContain('Started moveto studio')
    const moveRow = (title: string) => Array.from(container.querySelectorAll<HTMLButtonElement>('[data-streaming-style-part="interleaved-command-row"] button'))
      .find((button) => button.textContent?.includes(title))
    await act(async () => { moveRow('Moved to den')?.click() })
    const movePanel = container.querySelector<HTMLElement>('[data-streaming-style-part="interleaved-command-shell"]')
    expect(movePanel?.textContent).toContain('Move')
    expect(movePanel?.textContent).toContain('From this Mac:/Users/me/app')
    expect(movePanel?.textContent).toContain('To den:/Users/dev')
    expect(movePanel?.textContent).not.toContain('$')
    expect(movePanel?.querySelector('[data-streaming-style-part="interleaved-command-status"]')?.textContent).toBe('Done')
    await act(async () => { moveRow('Moved to den')?.click() })
    await act(async () => { moveRow('Could not move to mini')?.click() })
    await vi.waitFor(() => {
      const refusal = Array.from(container.querySelectorAll<HTMLElement>('[data-streaming-style-part="interleaved-command-shell"]'))
        .find((panel) => panel.textContent?.includes('There is no folder /Users/me on mini.'))
      expect(refusal?.querySelector('[data-streaming-style-part="interleaved-command-status"]')?.textContent).toBe('Failed')
    })
    expect(text).not.toContain('Called')
    expect(text).not.toContain('Running tool')
    expect(text).not.toContain('switch_workspace')
    // Hooks lead the summary, so the group wears the hook icon.
    expect(header?.querySelector('[data-activity-icon="hook"]')).not.toBeNull()

    // Session-start hooks alone: named once each, counted as hooks, under the hook icon.
    await act(async () => {
      root.render(
        <SharedInterleavedExploreView
          item={completedExploreItem([
            hookTool('start-1', 'Ran SessionStart hook: startup'),
            hookTool('start-2', 'Ran SessionStart hook: SessionStart:startup'),
          ])}
          isStreaming={false}
        />,
      )
    })
    const startHeader = container.querySelector<HTMLButtonElement>('[data-streaming-style-part="interleaved-button"]')
    expect(startHeader?.textContent).toContain('Ran 2 hooks')
    expect(startHeader?.querySelector('[data-activity-icon="hook"]')).not.toBeNull()
    await act(async () => { startHeader?.click() })
    expect(container.textContent).not.toContain('Ran Ran')
    // A row saved with the event named twice reads the same as a new one.
    expect(container.textContent).not.toContain('SessionStart:startup')
    expect(container.textContent?.match(/Ran SessionStart hook: startup/gu)).toHaveLength(2)

    // A built-in tool with no label of its own is a tool call by name, not a command.
    await act(async () => {
      root.render(
        <SharedInterleavedExploreView
          item={completedExploreItem([
            hookTool('start-3', 'Ran SessionStart hook: startup'),
            { ...hookTool('agents-1', 'Running tool'), toolName: 'ListAgents', payload: { args: {}, result: { success: { text: '[]' } } } },
            // A call that arrived with no label carries its tool name as the label.
            { ...hookTool('agents-2', 'SendMessage'), toolName: 'SendMessage', payload: { args: {}, result: { success: { text: 'sent' } } } },
          ])}
          isStreaming={false}
        />,
      )
    })
    const unnamedHeader = container.querySelector<HTMLButtonElement>('[data-streaming-style-part="interleaved-button"]')
    expect(unnamedHeader?.textContent).toContain('Ran 1 hook, called 2 tools')
    expect(unnamedHeader?.querySelector('[data-activity-icon="hook"]')).not.toBeNull()
    await act(async () => { unnamedHeader?.click() })
    expect(container.textContent).toContain('Called ListAgents')
    expect(container.textContent).toContain('Called SendMessage')
    expect(container.textContent).not.toContain('Ran SendMessage')
    // Named after its tool, the row still opens to what the tool answered.
    const agentsRow = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-streaming-style-part="interleaved-command-row"] button'))
      .find((button) => button.textContent?.includes('ListAgents'))
    expect(agentsRow).toBeDefined()
    await act(async () => { agentsRow?.click() })
    const agentsPanel = container.querySelector<HTMLElement>('[data-streaming-style-part="interleaved-command-shell"]')
    expect(agentsPanel?.textContent).toContain('$ ListAgents')
    expect(agentsPanel?.textContent).toContain('[]')
    expect(container.textContent).not.toContain('Ran command')

    // Beside commands the model ran itself, the terminal icon stays.
    await act(async () => {
      root.render(
        <SharedInterleavedExploreView
          item={completedExploreItem([
            hookTool('hook-9', 'Ran PostToolUse hook: Edit'),
            commandTool({ status: 'completed', payload: { args: { command: 'printf hello' }, result: { success: { stdout: 'hello', exitCode: 0 } } } }),
          ])}
          isStreaming={false}
        />,
      )
    })
    const mixedHeader = container.querySelector<HTMLButtonElement>('[data-streaming-style-part="interleaved-button"]')
    expect(mixedHeader?.textContent).toContain('Ran 1 command, ran 1 hook')
    expect(mixedHeader?.querySelector('[data-activity-icon="hook"]')).toBeNull()
  })

  it('keeps active shell command panels collapsed until the user expands them', async () => {
    await act(async () => {
      root.render(
        <SharedInterleavedExploreView
          item={activeExploreItem(commandTool())}
          isStreaming
        />,
      )
    })

    const button = () => container.querySelector<HTMLButtonElement>(
      '[data-streaming-style-part="interleaved-button"]',
    )
    const shellPanel = () => container.querySelector<HTMLElement>(
      '[data-streaming-style-part="interleaved-command-shell"]',
    )

    expect(button()?.getAttribute('aria-expanded')).toBe('false')
    expect(shellPanel()).toBeNull()

    await act(async () => {
      button()?.click()
    })

    expect(button()?.getAttribute('aria-expanded')).toBe('true')
    expect(shellPanel()?.textContent).toContain('$ printf hello')

    await act(async () => {
      button()?.click()
    })

    expect(button()?.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('[data-streaming-style-part="measured-disclosure"]')?.hasAttribute('inert')).toBe(true)
    await vi.waitFor(async () => {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 16)) })
      expect(shellPanel()).toBeNull()
    })
  })

  it('uses the host favicon override for browser activity without changing other tool icons', async () => {
    const browserTool = commandTool({
      callId: 'browser-1',
      toolName: 'browser_run',
      label: 'Using the browser',
      status: 'completed',
      tool: {
        kind: 'browser',
        protocol: 'web',
        isExploreLike: true,
      },
      payload: {
        args: { title: 'Read assignment requirements', code: 'return document.title' },
        result: {
          success: {
            details: {
              tab: {
                url: 'https://canvas.example.edu/courses/1',
                title: 'Assignment',
                favicon: 'https://canvas.example.edu/favicon.ico',
              },
            },
          },
        },
      },
    })
    const renderBrowserActivityIcon = vi.fn(({ target }) => (
      <span data-testid="browser-favicon" data-favicon={target.favicon} />
    ))

    await act(async () => {
      root.render(
        <ToolHostProvider
          value={{
            isGlobalStreaming: false,
            pendingMcpToolCalls: [],
            approvalMode: 'run_everything',
            renderBrowserActivityIcon,
          }}
        >
          <SharedInterleavedExploreView
            item={completedExploreItem([browserTool])}
            isStreaming={false}
          />
        </ToolHostProvider>,
      )
    })

    expect(container.textContent).toContain('Read assignment requirements')
    expect(container.querySelector('[data-testid="browser-favicon"]')?.getAttribute('data-favicon'))
      .toBe('https://canvas.example.edu/favicon.ico')
    expect(renderBrowserActivityIcon).toHaveBeenCalled()
  })

  it('keeps the restored-tab favicon selected while claim and browser_run are streaming', async () => {
    const renderBrowserActivityIcon = vi.fn(({ target }) => (
      <span
        data-testid="browser-favicon"
        data-browser-tab-id={target.browserTabId}
        data-favicon={target.favicon}
      />
    ))
    const renderActiveTool = async (tool: ToolItem) => {
      await act(async () => {
        root.render(
          <ToolHostProvider
            value={{
              isGlobalStreaming: true,
              pendingMcpToolCalls: [],
              approvalMode: 'run_everything',
              renderBrowserActivityIcon,
            }}
          >
            <SharedInterleavedExploreView
              item={activeExploreItem(tool)}
              isStreaming
            />
          </ToolHostProvider>,
        )
      })
    }

    await renderActiveTool(commandTool({
      callId: 'claim-restored-x',
      toolName: 'browser_claim_tab',
      label: 'Claiming browser tab',
      status: 'started',
      tool: {
        kind: 'browser',
        protocol: 'web',
        isExploreLike: true,
      },
      payload: {
        args: { browserTabId: 2 },
      },
    }))

    expect(container.textContent).toContain('Claiming browser tab')
    expect(container.querySelector('[data-testid="browser-favicon"]')?.getAttribute('data-browser-tab-id'))
      .toBe('2')
    expect(container.querySelector('[data-browser-activity-icon="fallback"]')).toBeNull()

    await renderActiveTool(commandTool({
      callId: 'run-restored-x',
      toolName: 'browser_run',
      label: 'Using the browser',
      status: 'started',
      tool: {
        kind: 'browser',
        protocol: 'web',
        isExploreLike: true,
      },
      payload: {
        args: {
          title: 'Inspect today’s X feed',
          code: 'return tab.url()',
          browserTarget: {
            browserTabId: '2',
            url: 'https://x.com/',
            favicon: 'data:image/png;base64,x-favicon',
          },
        },
      },
    }))

    expect(container.textContent).toContain('Inspect today’s X feed')
    expect(container.querySelector('[data-testid="browser-favicon"]')?.getAttribute('data-favicon'))
      .toBe('data:image/png;base64,x-favicon')
    expect(container.querySelector('[data-browser-activity-icon="fallback"]')).toBeNull()
  })

  it('keeps the unique browser target favicon when a targetless browser_tabs detail trails the group', async () => {
    const xFavicon = 'data:image/png;base64,x-favicon'
    const renderBrowserActivityIcon = vi.fn(({ target }) => (
      <span
        data-testid="browser-favicon"
        data-tab-id={target.tabId}
        data-favicon={target.favicon}
      />
    ))
    const browserTool = (overrides: Partial<ToolItem>): ToolItem => commandTool({
      status: 'completed',
      tool: {
        kind: 'browser',
        protocol: 'web',
        isExploreLike: true,
      },
      ...overrides,
    })

    await act(async () => {
      root.render(
        <ToolHostProvider
          value={{
            isGlobalStreaming: false,
            pendingMcpToolCalls: [],
            approvalMode: 'run_everything',
            renderBrowserActivityIcon,
          }}
        >
          <SharedInterleavedExploreView
            item={completedExploreItem([
              browserTool({
                key: 'claim-x',
                callId: 'claim-x',
                toolName: 'browser_claim_tab',
                label: 'Claiming browser tab',
                payload: {
                  args: {
                    browserTabId: '4',
                    browserTarget: {
                      tabId: '4',
                      url: 'https://x.com/',
                    },
                  },
                },
              }),
              browserTool({
                key: 'run-x',
                callId: 'run-x',
                toolName: 'browser_run',
                label: 'Using the browser',
                payload: {
                  args: {
                    title: 'Inspect X',
                    code: 'return tab.url()',
                    browserTarget: {
                      tabId: '4',
                      url: 'https://x.com/',
                      favicon: xFavicon,
                    },
                  },
                },
              }),
              browserTool({
                key: 'list-tabs',
                callId: 'list-tabs',
                toolName: 'browser_tabs',
                label: 'Listing browser tabs',
                payload: {
                  args: {},
                  result: { success: { details: { tabs: [] } } },
                },
              }),
            ])}
            isStreaming={false}
          />
        </ToolHostProvider>,
      )
    })

    expect(container.querySelector('[data-testid="browser-favicon"]')?.getAttribute('data-tab-id'))
      .toBe('4')
    expect(container.querySelector('[data-testid="browser-favicon"]')?.getAttribute('data-favicon'))
      .toBe(xFavicon)
    expect(container.querySelector('[data-browser-activity-icon="fallback"]')).toBeNull()
  })

  it('keeps the generic summary icon when a browser group contains multiple renderer tabs', async () => {
    const renderBrowserActivityIcon = vi.fn(() => <span data-testid="browser-favicon" />)
    const browserRun = (tabId: string, url: string): ToolItem => commandTool({
      key: `run-${tabId}`,
      callId: `run-${tabId}`,
      toolName: 'browser_run',
      label: 'Using the browser',
      status: 'completed',
      tool: {
        kind: 'browser',
        protocol: 'web',
        isExploreLike: true,
      },
      payload: {
        args: {
          title: `Inspect ${url}`,
          code: 'return tab.url()',
          browserTarget: {
            tabId,
            url,
            favicon: `data:image/png;base64,${tabId}`,
          },
        },
      },
    })

    await act(async () => {
      root.render(
        <ToolHostProvider
          value={{
            isGlobalStreaming: false,
            pendingMcpToolCalls: [],
            approvalMode: 'run_everything',
            renderBrowserActivityIcon,
          }}
        >
          <SharedInterleavedExploreView
            item={completedExploreItem([
              browserRun('4', 'https://x.com/'),
              browserRun('5', 'https://www.reddit.com/'),
            ])}
            isStreaming={false}
          />
        </ToolHostProvider>,
      )
    })

    expect(renderBrowserActivityIcon).not.toHaveBeenCalled()
    expect(container.querySelector('[data-browser-activity-icon="fallback"]')).not.toBeNull()
  })

  it('falls back to the globe icon when browser target metadata is unavailable', async () => {
    const browserTool = commandTool({
      callId: 'browser-no-target',
      toolName: 'browser_run',
      label: 'Using the browser',
      status: 'started',
      tool: {
        kind: 'browser',
        protocol: 'web',
        isExploreLike: true,
      },
      payload: {
        args: { title: 'Inspect current page', code: 'return document.title' },
      },
    })

    await act(async () => {
      root.render(
        <SharedInterleavedExploreView
          item={activeExploreItem(browserTool)}
          isStreaming
        />,
      )
    })

    expect(container.querySelector('[data-browser-activity-icon="fallback"]')).not.toBeNull()
    expect(container.textContent).toContain('Inspect current page')
  })

  it('keeps the globe for generic browser activity without target metadata', async () => {
    const browserTool = commandTool({
      callId: 'browser-loading-target',
      toolName: 'browser_run',
      label: 'Using the browser',
      status: 'started',
      tool: {
        kind: 'browser',
        protocol: 'web',
        isExploreLike: true,
      },
      payload: {
        args: { title: 'Inspect current page', code: 'return document.title' },
      },
    })

    await act(async () => {
      root.render(
        <ToolHostProvider
          value={{
            isGlobalStreaming: true,
            pendingMcpToolCalls: [],
            approvalMode: 'run_everything',
            renderBrowserActivityIcon: () => null,
          }}
        >
          <SharedInterleavedExploreView
            item={activeExploreItem(browserTool)}
            isStreaming
          />
        </ToolHostProvider>,
      )
    })

    expect(container.querySelector('[data-browser-activity-icon="loading"]')).toBeNull()
    expect(container.querySelector('[data-browser-activity-icon="fallback"]')).not.toBeNull()
  })

  it.each([
    ['grep -r needle src', 'needle'],
    ['grep -r "two words" src', 'two words'],
    ['grep -nr needle src', 'needle'],
    ['rg -nr replacement needle src', 'needle'],
    ['rg -rreplacement needle src', 'needle'],
    ['rg -d 2 needle src', 'needle'],
    ['grep -d skip needle src', 'needle'],
    ['grep -rnT needle src', 'needle'],
    ['grep --color needle src', 'needle'],
  ])('renders the query through streaming and completion: %s', async (command, query) => {
    for (const kind of ['grep', 'terminal'] as const) {
      for (const completed of [false, true]) {
        const tool = commandTool({
          label: 'Searching',
          status: completed ? 'completed' : 'streaming',
          tool: { kind, protocol: 'bash', isExploreLike: true, command },
          payload: { args: { command }, streamingOutput: query },
        })
        await act(async () => {
          root.render(
            <SharedInterleavedExploreView
              item={completed ? completedExploreItem([tool]) : activeExploreItem(tool)}
              isStreaming={!completed}
            />,
          )
        })
        const header = container.querySelector<HTMLButtonElement>(
          '[data-streaming-style-part="interleaved-button"]',
        )
        expect(header?.getAttribute('aria-expanded')).toBe('false')
        if (completed) {
          expect(header?.textContent).toBe('Explored 1 search')
          await act(async () => { header?.click() })
          const shell = container.querySelector('[data-streaming-style-part="interleaved-command-shell"]')
          expect(shell?.textContent).toContain(`$ ${command}`)
          expect(shell?.textContent).toContain(query)
          await act(async () => { header?.click() })
        } else {
          expect(header?.textContent).toContain(`for ${query}`)
          expect(header?.textContent).not.toContain('for src')
        }
      }
    }
  })

  it('keeps active shell-backed search panels collapsed by default too', async () => {
    await act(async () => {
      root.render(
        <SharedInterleavedExploreView
          item={activeExploreItem(commandTool({
            label: 'Searching',
            toolName: 'CodexCommandExec',
            tool: {
              kind: 'grep',
              protocol: 'bash',
              isExploreLike: true,
              command: 'rg hello packages/chat-ui/src',
            },
            payload: {
              args: { command: 'rg hello packages/chat-ui/src' },
              streamingOutput: 'packages/chat-ui/src/index.ts:1:hello',
            },
          }))}
          isStreaming
        />,
      )
    })

    const button = container.querySelector<HTMLButtonElement>(
      '[data-streaming-style-part="interleaved-button"]',
    )

    expect(button?.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('[data-streaming-style-part="interleaved-command-shell"]')).toBeNull()
  })

  it('uses structured command actions without reparsing shell source', async () => {
    const malformedCommand = `rg "${'\\'.repeat(128)}`
    await act(async () => {
      root.render(
        <SharedInterleavedExploreView
          item={activeExploreItem(commandTool({
            label: 'Searching for needle',
            tool: {
              kind: 'grep',
              protocol: 'bash',
              isExploreLike: true,
              command: malformedCommand,
              commandAction: { type: 'search', query: 'needle', path: 'src' },
            },
            payload: {
              args: { command: malformedCommand, query: 'needle', path: 'src' },
            },
          }))}
          isStreaming
        />,
      )
    })

    const button = container.querySelector<HTMLButtonElement>(
      '[data-streaming-style-part="interleaved-button"]',
    )
    expect(button?.textContent).toContain('for needle')
  })

  it('keeps the parent edit header live and filename-specific while expanded', async () => {
    const renderEdit = async (linesAdded: number, linesRemoved: number, completed = false) => {
      await act(async () => {
        root.render(
          <SharedInterleavedExploreView
            item={completed
              ? completedExploreItem([liveEditTool(linesAdded, linesRemoved, 'completed')])
              : activeExploreItem(liveEditTool(linesAdded, linesRemoved))}
            isStreaming={!completed}
            renderTool={() => <div data-testid="diff-panel">diff</div>}
          />,
        )
      })
    }

    const header = () => container.querySelector<HTMLElement>(
      '[data-streaming-style-part="interleaved-button"]',
    )

    await renderEdit(83, 67)
    expect(header()?.textContent).toContain('Editing')
    expect(header()?.textContent).toContain('index.html')
    expect(header()?.querySelector('[aria-label="83"]')).not.toBeNull()
    expect(header()?.querySelector('[aria-label="67"]')).not.toBeNull()

    await act(async () => {
      header()?.click()
    })

    expect(header()?.getAttribute('aria-expanded')).toBe('true')
    expect(header()?.textContent).toContain('Editing')
    expect(header()?.textContent).toContain('index.html')
    expect(header()?.textContent).not.toContain('Edited file')

    await renderEdit(91, 67)
    expect(header()?.getAttribute('aria-expanded')).toBe('true')
    expect(header()?.querySelector('[aria-label="91"]')).not.toBeNull()
    expect(header()?.querySelector('[aria-label="67"]')).not.toBeNull()

    await renderEdit(105, 68, true)
    expect(header()?.textContent).toContain('Edited')
    expect(header()?.textContent).toContain('index.html')
    expect(header()?.textContent).not.toContain('Edited file')
  })

  it('uses the canonical kind from a single-file aggregate snapshot', async () => {
    const tool = liveEditTool(91, 67)
    tool.payload = {
      args: {
        path: 'index.html',
        content: '<main>replacement content</main>',
      },
      result: {
        success: {
          files: [{
            path: 'index.html',
            kind: 'modify',
            linesAdded: 91,
            linesRemoved: 67,
          }],
          linesAdded: 91,
          linesRemoved: 67,
        },
      },
    }

    await act(async () => {
      root.render(
        <SharedInterleavedExploreView
          item={activeExploreItem(tool)}
          isStreaming
        />,
      )
    })

    const header = container.querySelector<HTMLElement>(
      '[data-streaming-style-part="interleaved-button"]',
    )
    expect(header?.textContent).toContain('Editing')
    expect(header?.textContent).not.toContain('Creating')
    expect(header?.textContent).toContain('index.html')
  })

  it('opens project-relative file changes using an absolute file path', async () => {
    const openInEditor = vi.fn()
    const projectPath = '/Users/test/Documents/Radius/2026-08-24-make-a-test-md-file'
    const relativePath = 'Documents/Radius/2026-08-24-make-a-test-md-file/test.md'
    const absolutePath = `${projectPath}/test.md`
    const tool = liveEditTool(3, 0, 'completed')
    tool.payload = {
      projectPath,
      args: { path: relativePath },
      result: {
        success: {
          path: relativePath,
          kind: 'add',
          linesAdded: 3,
          linesRemoved: 0,
        },
      },
    }

    await act(async () => {
      root.render(
        <ToolHostProvider
          value={{
            isGlobalStreaming: false,
            pendingMcpToolCalls: [],
            approvalMode: 'run_everything',
            openInEditor,
          }}
        >
          <SharedInterleavedExploreView
            item={completedExploreItem([tool])}
            isStreaming={false}
          />
        </ToolHostProvider>,
      )
    })

    const fileLabel = container.querySelector<HTMLElement>('[data-interleaved-file-link]')
    expect(fileLabel?.getAttribute('data-file-path')).toBe(absolutePath)

    await act(async () => {
      fileLabel?.click()
    })

    expect(openInEditor).toHaveBeenCalledWith(absolutePath, { workspacePath: projectPath })
  })

  it('expands a multi-file patch summary instead of opening its display label as a file', async () => {
    const openInEditor = vi.fn()
    const tool = liveEditTool(688, 0, 'completed')
    tool.payload = {
      args: { path: '5 files' },
      result: {
        success: {
          path: '5 files',
          files: [
            {
              path: 'docs/agents/claude-code.mdx',
              kind: 'add',
              diffString: '@@ -0,0 +1 @@\n+# Claude Code',
              linesAdded: 183,
              linesRemoved: 0,
            },
            {
              path: 'docs/agents/codex.mdx',
              kind: 'add',
              diffString: '@@ -0,0 +1 @@\n+# Codex',
              linesAdded: 220,
              linesRemoved: 0,
            },
            {
              path: 'docs/agents/cursor.mdx',
              kind: 'add',
              diffString: '@@ -0,0 +1 @@\n+# Cursor',
              linesAdded: 133,
              linesRemoved: 0,
            },
            {
              path: 'docs/agents/overview.mdx',
              kind: 'add',
              diffString: '@@ -0,0 +1 @@\n+# Agent harnesses',
              linesAdded: 143,
              linesRemoved: 0,
            },
            {
              path: 'docs/docs.json',
              kind: 'modify',
              diffString: '@@ -1 +1 @@\n-old\n+new',
              linesAdded: 9,
              linesRemoved: 0,
            },
          ],
          linesAdded: 688,
          linesRemoved: 0,
        },
      },
    }

    await act(async () => {
      root.render(
        <ToolHostProvider
          value={{
            isGlobalStreaming: false,
            pendingMcpToolCalls: [],
            approvalMode: 'run_everything',
            workspacePath: '/workspace',
            openInEditor,
          }}
        >
          <SharedInterleavedExploreView
            item={completedExploreItem([tool])}
            isStreaming={false}
            renderTool={() => <div data-testid="diff-panel">five file diffs</div>}
          />
        </ToolHostProvider>,
      )
    })

    const header = container.querySelector<HTMLButtonElement>(
      '[data-streaming-style-part="interleaved-button"]',
    )
    const fileLabel = header?.querySelector<HTMLElement>('[data-interleaved-file-link]')

    expect(header?.textContent).toContain('Edited')
    expect(fileLabel?.textContent).toBe('5 files')
    expect(header?.querySelector('[aria-label="688"]')).not.toBeNull()
    expect(fileLabel?.getAttribute('data-file-path')).toBeNull()
    expect(header?.getAttribute('aria-expanded')).toBe('false')

    await act(async () => {
      fileLabel?.click()
    })

    expect(openInEditor).not.toHaveBeenCalled()
    expect(header?.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector('[data-testid="diff-panel"]')).not.toBeNull()
  })

  it('keeps an empty patch snapshot label from opening a nonexistent file', async () => {
    const openInEditor = vi.fn()
    const tool = liveEditTool(0, 0, 'completed')
    tool.payload = {
      args: { path: '0 files' },
      result: {
        success: {
          path: '0 files',
          files: [],
          linesAdded: 0,
          linesRemoved: 0,
        },
      },
    }

    await act(async () => {
      root.render(
        <ToolHostProvider
          value={{
            isGlobalStreaming: false,
            pendingMcpToolCalls: [],
            approvalMode: 'run_everything',
            workspacePath: '/workspace',
            openInEditor,
          }}
        >
          <SharedInterleavedExploreView
            item={completedExploreItem([tool])}
            isStreaming={false}
            renderTool={() => <div data-testid="empty-diff-panel">empty snapshot</div>}
          />
        </ToolHostProvider>,
      )
    })

    const header = container.querySelector<HTMLButtonElement>(
      '[data-streaming-style-part="interleaved-button"]',
    )
    const fileLabel = header?.querySelector<HTMLElement>('[data-interleaved-file-link]')

    expect(fileLabel?.textContent).toBe('0 files')
    expect(fileLabel?.getAttribute('data-file-path')).toBeNull()

    await act(async () => {
      fileLabel?.click()
    })

    expect(openInEditor).not.toHaveBeenCalled()
    expect(header?.getAttribute('aria-expanded')).toBeNull()
    expect(container.querySelector('[data-testid="empty-diff-panel"]')).toBeNull()
  })

  it('keeps memory read subactions generic and lets each one expand to its content', async () => {
    await act(async () => {
      root.render(
        <SharedInterleavedExploreView
          item={completedExploreItem([
            {
              ...commandTool({
                key: 'memory-registry',
                callId: 'memory-registry-call',
                label: 'Reading MEMORY.md:1-120',
                status: 'completed',
                toolName: 'Bash',
                payload: {
                  args: {
                    command: "sed -n '1,120p' /Users/test/.codex/memories/MEMORY.md",
                  },
                  result: {
                    success: {
                      stdout: 'memory registry content',
                      stderr: '',
                      exitCode: 0,
                    },
                  },
                },
              }),
            },
            {
              ...commandTool({
                key: 'memory-rollout',
                callId: 'memory-rollout-call',
                label: 'Read rollout',
                status: 'completed',
                toolName: 'Read',
                tool: {
                  kind: 'read',
                  protocol: 'native',
                  isExploreLike: true,
                },
                payload: {
                  args: {
                    path: '/Users/test/.codex/memories/rollout_summaries/2026-06-04T06-30-41-000Z-chat-ui-edit-rows.md',
                  },
                  result: {
                    success: {
                      content: [{ type: 'text', text: 'rollout memory content' }],
                    },
                  },
                },
              }),
            },
          ])}
          isStreaming={false}
        />,
      )
    })

    const button = container.querySelector<HTMLButtonElement>(
      '[data-streaming-style-part="interleaved-button"]',
    )

    expect(button?.getAttribute('aria-expanded')).toBe('false')
    expect(button?.textContent).toContain('Read memory')
    expect(container.textContent).not.toContain('memory registry content')
    expect(container.textContent).not.toContain('rollout memory content')

    await act(async () => {
      button?.click()
    })

    expect(button?.getAttribute('aria-expanded')).toBe('true')
    const memoryRows = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[data-streaming-style-part="interleaved-memory-title"]'),
    )
    expect(memoryRows.map((row) => row.textContent)).toEqual(['Read memory', 'Read memory'])
    expect(container.textContent).not.toContain('MEMORY.md')
    expect(container.textContent).not.toContain('rollout_summaries')

    await act(async () => {
      memoryRows[0]?.click()
    })

    expect(memoryRows[0]?.getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('memory registry content')
    expect(container.textContent).not.toContain('rollout memory content')

    await act(async () => {
      memoryRows[1]?.click()
    })

    expect(memoryRows[1]?.getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('rollout memory content')
  })

  it('keeps a single memory read expandable and shows failed read content', async () => {
    await act(async () => {
      root.render(
        <SharedInterleavedExploreView
          item={completedExploreItem([
            {
              ...commandTool({
                key: 'failed-memory-read',
                callId: 'failed-memory-read-call',
                label: 'Read memory',
                status: 'completed',
                toolName: 'Read',
                tool: {
                  kind: 'read',
                  protocol: 'native',
                  isExploreLike: true,
                },
                payload: {
                  args: {
                    path: '/Users/test/.codex/memories/MEMORY.md',
                  },
                  result: {
                    error: {
                      content: [{ type: 'text', text: 'memory read failed' }],
                    },
                  },
                },
              }),
            },
          ])}
          isStreaming={false}
        />,
      )
    })

    const button = container.querySelector<HTMLButtonElement>(
      '[data-streaming-style-part="interleaved-button"]',
    )

    expect(button?.getAttribute('aria-expanded')).toBe('false')
    expect(button?.textContent).toContain('Read memory')

    await act(async () => {
      button?.click()
    })

    const memoryRow = container.querySelector<HTMLButtonElement>(
      '[data-streaming-style-part="interleaved-memory-title"]',
    )
    expect(button?.getAttribute('aria-expanded')).toBe('true')
    expect(memoryRow?.textContent).toBe('Read memory')

    await act(async () => {
      memoryRow?.click()
    })

    expect(memoryRow?.getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('memory read failed')
  })
})
