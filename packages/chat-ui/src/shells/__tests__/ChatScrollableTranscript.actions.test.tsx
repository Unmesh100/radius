// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@lobehub/icons', () => ({ Claude: () => null }))

import {
  buildChatTurnRenderManifest,
  buildChatTurnRenderManifestFromSource,
  buildChatTurnRestorationSource,
  createCanonicalRadiusAgentEvent,
  RadiusAgentEventReducer,
  type AgentEventItem,
  type AgentRunEntry,
} from '@inspector/chat-core'

import { FileChangesSummaryCard } from '../ChatFileChangesSummary'
import { SystemNoticeView } from '../../components/SystemNoticeView'
import { UserMessage } from '../../UserMessage/UserMessage'
import { CHAT_TURN_LAYOUT_PLAN_VERSION, getCachedChatTurnLayoutPlanFromSource, getCachedChatUserMessageHeight } from '../chatTurnDeterministicLayout'
import { SharedInterleavedExploreView } from '../../agent-items/SharedInterleavedExploreView'
import { SharedAgentItemRenderer } from '../../agent-items/SharedAgentItemRenderer'
import { ToolHostProvider } from '../../tools/ToolHostContext'
import { AsyncQuestionProvider } from '../../tools/AsyncQuestionChip'
import {
  agentItemMeasurementIdentity,
  ChatScrollableTranscript,
  collectChatFileChanges,
} from '../ChatScrollableTranscript'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

function userEntry(key: string, turnIndex: number, sentAt: number) {
  return {
    key,
    turnIndex,
    messageIndex: turnIndex,
    text: `Prompt ${turnIndex}`,
    sentAt,
  }
}

function assistantRun(key: string, turnIndex: number): AgentRunEntry {
  return {
    key,
    turnIndex,
    runId: key,
    items: [
      {
        kind: 'assistant',
        key: `${key}-assistant`,
        runId: key,
        segmentId: `${key}-segment`,
        text: `Reply ${turnIndex}`,
        isFinal: true,
      },
    ],
  }
}

function steeringBoundaryRun(key: string, turnIndex: number, steeringSource?: 'user' | 'question-answer'): AgentRunEntry {
  return {
    key,
    turnIndex,
    runId: key,
    items: [
      {
        kind: 'system',
        key: `${key}-backoff`,
        runId: key,
        level: 'info',
        message: 'Waiting for model capacity.',
        display: 'status',
        presentation: 'provider-backoff',
      },
      {
        kind: 'system',
        key: `${key}-steering`,
        runId: key,
        level: 'info',
        message: 'Steered conversation',
        display: 'status',
        presentation: 'steering',
        ...(steeringSource ? { details: { steeringSource } } : {}),
      },
      {
        kind: 'interleaved-explore',
        key: `${key}-post-steer-work`,
        runId: key,
        isActive: false,
        startedAtMs: Date.UTC(2026, 5, 11, 18, 21),
        completedAtMs: Date.UTC(2026, 5, 11, 18, 21, 1),
        items: [
          {
            kind: 'tool',
            key: `${key}-post-steer-tool`,
            runId: key,
            callId: `${key}-post-steer-tool-call`,
            label: 'Reading after steer',
            status: 'completed',
            toolName: 'read',
          },
        ],
      },
      {
        kind: 'assistant',
        key: `${key}-assistant`,
        runId: key,
        segmentId: `${key}-segment`,
        text: 'Reply after steer',
        isFinal: true,
      },
    ],
  }
}

function compactionRun(key: string, turnIndex: number): AgentRunEntry {
  return {
    key,
    turnIndex,
    runId: key,
    items: [
      {
        kind: 'system',
        key: `${key}-compaction`,
        runId: key,
        level: 'info',
        message: '[compacted]',
        display: 'status',
      },
    ],
  }
}

function assistantRunWithPiEditDetails(key: string, turnIndex: number): AgentRunEntry {
  return {
    key,
    turnIndex,
    runId: key,
    items: [
      {
        kind: 'interleaved-explore',
        key: `${key}-work`,
        runId: key,
        isActive: false,
        items: [
          {
            kind: 'tool',
            key: `${key}-edit`,
            runId: key,
            callId: `${key}-edit-call`,
            label: 'Edited agent-send-button.tsx',
            status: 'completed',
            toolName: 'edit',
            tool: { kind: 'edit', protocol: 'native', isExploreLike: true },
            payload: {
              args: {
                path: 'src/renderer/features/agents/components/agent-send-button.tsx',
              },
              result: {
                success: {
                  content: [{
                    type: 'text',
                    text: 'Successfully replaced 3 block(s) in src/renderer/features/agents/components/agent-send-button.tsx.',
                  }],
                  details: {
                    diff: [
                      '-20   const oldClass = "bg-violet-500"',
                      '+20   const newClass = "bg-blue-500"',
                    ].join('\n'),
                    patch: [
                      'diff --git a/src/renderer/features/agents/components/agent-send-button.tsx b/src/renderer/features/agents/components/agent-send-button.tsx',
                      '--- a/src/renderer/features/agents/components/agent-send-button.tsx',
                      '+++ b/src/renderer/features/agents/components/agent-send-button.tsx',
                      '@@ -20,1 +20,1 @@',
                      '-  const oldClass = "bg-violet-500"',
                      '+  const newClass = "bg-blue-500"',
                    ].join('\n'),
                    firstChangedLine: 20,
                    linesAdded: 8,
                    linesRemoved: 3,
                  },
                },
              },
            },
          },
        ],
      },
      {
        kind: 'assistant',
        key: `${key}-assistant`,
        runId: key,
        segmentId: `${key}-segment`,
        text: `Reply ${turnIndex}`,
        isFinal: true,
      },
    ],
  }
}

function assistantRunWithFailedWrite(key: string, turnIndex: number): AgentRunEntry {
  const filePath = '/Users/test/.radius/worktrees/example/inspector-monorepo/test.md'
  return {
    key,
    turnIndex,
    runId: key,
    items: [
      {
        kind: 'interleaved-explore',
        key: `${key}-work`,
        runId: key,
        isActive: false,
        items: [
          {
            kind: 'tool',
            key: `${key}-write`,
            runId: key,
            callId: `${key}-write-call`,
            label: 'Wrote',
            status: 'completed',
            toolName: 'Write',
            tool: { kind: 'write', protocol: 'native', isExploreLike: false },
            payload: {
              args: {
                file_path: filePath,
                content: '# Test\n\nThis is a test markdown file.\n',
              },
              result: {
                error: {
                  message: 'File has not been read yet. Read it first before writing to it.',
                },
              },
            },
          },
        ],
      },
      {
        kind: 'assistant',
        key: `${key}-assistant`,
        runId: key,
        segmentId: `${key}-segment`,
        text: 'The file already exists, so nothing changed.',
        isFinal: true,
      },
    ],
  }
}

function assistantRunWithCodexEdit(key: string, turnIndex: number): AgentRunEntry {
  const run = assistantRunWithPiEditDetails(key, turnIndex)
  const work = run.items[0]
  if (work.kind !== 'interleaved-explore' || work.items[0]?.kind !== 'tool') return run
  work.items[0] = {
    ...work.items[0],
    toolName: 'CodexApplyPatch',
    tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
  }
  return run
}

function assistantRunWithPiEditFileList(key: string, turnIndex: number, fileCount: number): AgentRunEntry {
  return {
    key,
    turnIndex,
    runId: key,
    items: [
      {
        kind: 'interleaved-explore',
        key: `${key}-work`,
        runId: key,
        isActive: false,
        items: [
          {
            kind: 'tool',
            key: `${key}-edit`,
            runId: key,
            callId: `${key}-edit-call`,
            label: `Edited ${fileCount} files`,
            status: 'completed',
            toolName: 'edit',
            tool: { kind: 'edit', protocol: 'native', isExploreLike: true },
            payload: {
              args: {},
              result: {
                success: {
                  files: Array.from({ length: fileCount }, (_, index) => ({
                    path: `src/file-${index + 1}.ts`,
                    additions: index + 1,
                    deletions: index,
                    diffString: [
                      `diff --git a/src/file-${index + 1}.ts b/src/file-${index + 1}.ts`,
                      `--- a/src/file-${index + 1}.ts`,
                      `+++ b/src/file-${index + 1}.ts`,
                      '@@ -1,1 +1,1 @@',
                      '-old',
                      '+new',
                    ].join('\n'),
                  })),
                },
              },
            },
          },
        ],
      },
      {
        kind: 'assistant',
        key: `${key}-assistant`,
        runId: key,
        segmentId: `${key}-segment`,
        text: `Reply ${turnIndex}`,
        isFinal: true,
      },
    ],
  }
}

function assistantRunWithTrailingWorktreeDiff(key: string, turnIndex: number): AgentRunEntry {
  const projectPath = '/Users/test/.radius/worktrees/example/inspector-monorepo'
  const absoluteFilePath = `${projectPath}/test.md`
  return {
    key,
    turnIndex,
    runId: key,
    items: [
      {
        kind: 'assistant',
        key: `${key}-preamble`,
        runId: key,
        segmentId: `${key}-preamble-segment`,
        text: 'I\u2019ll remove test.md from the repository root.',
        isFinal: true,
      },
      {
        kind: 'interleaved-explore',
        key: `${key}-edit-work`,
        runId: key,
        isActive: false,
        items: [
          {
            kind: 'tool',
            key: `${key}-edit`,
            runId: key,
            callId: `${key}-edit-call`,
            label: 'Applying patch',
            status: 'completed',
            toolName: 'CodexApplyPatch',
            tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
            payload: {
              projectPath,
              args: { path: absoluteFilePath },
              result: {
                success: {
                  path: absoluteFilePath,
                  kind: 'add',
                  patch: '@@ -0,0 +1,3 @@\n+# Test\n+\n+This is a test Markdown file.',
                  linesAdded: 3,
                  linesRemoved: 0,
                },
              },
            },
          },
        ],
      },
      {
        kind: 'assistant',
        key: `${key}-assistant`,
        runId: key,
        segmentId: `${key}-segment`,
        text: 'Deleted test.md.',
        isFinal: true,
      },
      {
        kind: 'interleaved-explore',
        key: `${key}-worktree-diff`,
        runId: key,
        isActive: false,
        items: [
          {
            kind: 'tool',
            key: `${key}-worktree-diff-tool`,
            runId: key,
            callId: `${key}-worktree-diff-call`,
            label: 'Edited 1 file',
            status: 'completed',
            toolName: 'TurnWorktreeDiff',
            tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
            payload: {
              projectPath,
              args: {},
              result: {
                success: {
                  snapshotScope: 'turn',
                  files: [
                    {
                      path: 'test.md',
                      kind: 'delete',
                      linesAdded: 0,
                      linesRemoved: 3,
                      patch: '@@ -1,3 +0,0 @@\n-# Test\n-\n-This is a test Markdown file.',
                      isBinary: false,
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    ],
  }
}

function timedInterleavedWorkRun(
  key: string,
  turnIndex: number,
  startedAtMs: number,
  completedAtMs?: number,
): AgentRunEntry {
  const isActive = completedAtMs === undefined
  return {
    key,
    turnIndex,
    runId: key,
    items: [
      {
        kind: 'interleaved-explore',
        key: `${key}-work`,
        runId: key,
        isActive,
        startedAtMs,
        completedAtMs,
        items: [
          {
            kind: 'tool',
            key: `${key}-tool`,
            runId: key,
            callId: `${key}-tool-call`,
            label: 'Reading files',
            status: isActive ? 'streaming' : 'completed',
            toolName: 'read',
          },
        ],
      },
    ],
  }
}

function reconnectingWorkRun(key: string, turnIndex: number, isStreaming: boolean): AgentRunEntry {
  return {
    key,
    turnIndex,
    runId: key,
    items: [
      {
        kind: 'interleaved-explore',
        key: `${key}-pre-reconnect-work`,
        runId: key,
        isActive: isStreaming,
        startedAtMs: Date.UTC(2026, 6, 28, 5, 28),
        completedAtMs: isStreaming ? undefined : Date.UTC(2026, 6, 28, 5, 28, 4),
        items: [
          {
            kind: 'tool',
            key: `${key}-pre-reconnect-tool`,
            runId: key,
            callId: `${key}-pre-reconnect-tool-call`,
            label: 'Running command',
            status: isStreaming ? 'streaming' : 'completed',
            toolName: 'command',
          },
        ],
      },
      {
        kind: 'system',
        key: `${key}-reconnecting-1`,
        runId: key,
        level: 'info',
        message: 'Reconnecting... 1/5',
        display: 'status',
        presentation: 'reconnecting',
      },
      {
        kind: 'system',
        key: `${key}-reconnecting-2`,
        runId: key,
        level: 'info',
        message: 'Reconnecting... 2/5',
        display: 'status',
        presentation: 'reconnecting',
      },
      {
        kind: 'assistant',
        key: `${key}-assistant`,
        runId: key,
        segmentId: `${key}-segment`,
        text: 'Continuing after reconnect',
        isFinal: !isStreaming,
      },
    ],
  }
}

function renderAgentItem(item: AgentEventItem): React.ReactNode {
  if (item.kind === 'assistant') return <p>{item.text}</p>
  return null
}

function restorePropertyDescriptor(
  target: typeof HTMLElement.prototype,
  property: 'clientHeight' | 'offsetHeight' | 'scrollHeight',
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor) {
    Object.defineProperty(target, property, descriptor)
    return
  }

  Reflect.deleteProperty(target, property)
}

function testRect(top: number, height: number, width = 100): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    left: 0,
    right: width,
    bottom: top + height,
    width,
    height,
    toJSON: () => ({}),
  } as DOMRect
}

function testResizeObserverEntry(target: Element, blockSize: number): ResizeObserverEntry {
  return {
    target,
    borderBoxSize: [{ blockSize, inlineSize: 0 }],
    contentBoxSize: [],
    devicePixelContentBoxSize: [],
    contentRect: testRect(0, blockSize),
  }
}

function mockTurnGroupLayout({
  heightsByMessageKey,
  offsetsByMessageKey,
  scrollHeight = 1200,
  clientHeight = 400,
}: {
  heightsByMessageKey: Record<string, number>
  offsetsByMessageKey?: Record<string, number>
  scrollHeight?: number
  clientHeight?: number
}): () => void {
  const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
  const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
  const originalScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')

  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get() {
      const element = this as HTMLElement
      return heightsByMessageKey[element.dataset.messageKey ?? ''] ?? 0
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get() {
      const element = this as HTMLElement
      return element.dataset.streamingStylePart === 'chat-scroll-container' ? clientHeight : 0
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get() {
      const element = this as HTMLElement
      return element.dataset.streamingStylePart === 'chat-scroll-container' ? scrollHeight : 0
    },
  })
  const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
    const element = this as HTMLElement
    if (element.dataset.streamingStylePart === 'chat-scroll-container') {
      return testRect(0, clientHeight)
    }

    const messageKey = element.dataset.messageKey
    const height = heightsByMessageKey[messageKey ?? '']
    if (messageKey && height !== undefined) {
      const scrollContainer = document.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')
      const top = (offsetsByMessageKey?.[messageKey] ?? 0) - (scrollContainer?.scrollTop ?? 0)
      return testRect(top, height)
    }

    return testRect(0, 0)
  })

  return () => {
    restorePropertyDescriptor(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight)
    restorePropertyDescriptor(HTMLElement.prototype, 'clientHeight', originalClientHeight)
    restorePropertyDescriptor(HTMLElement.prototype, 'scrollHeight', originalScrollHeight)
    rectSpy.mockRestore()
  }
}

describe('ChatScrollableTranscript virtual measurement identity', () => {
  it('invalidates a pending row measurement when its deterministic layout arrives', () => {
    const pending = (height?: number): AgentEventItem => ({
      kind: 'system',
      key: 'pending',
      runId: 'run',
      level: 'info',
      message: 'Loading earlier response',
      display: 'status',
      details: {
        projectionPending: true,
        ...(height === undefined
          ? {}
          : {
              projectionPendingLayoutPlan: {
                version: CHAT_TURN_LAYOUT_PLAN_VERSION,
                width: 768,
                includeAgentRunActions: true,
                height,
                blocks: [],
              },
            }),
      },
    })

    expect(agentItemMeasurementIdentity(pending())).not.toBe(
      agentItemMeasurementIdentity(pending(1_118)),
    )
    expect(agentItemMeasurementIdentity(pending(1_118))).not.toBe(
      agentItemMeasurementIdentity(pending(1_936)),
    )
  })
})

describe('ChatScrollableTranscript assistant actions', () => {
  let container: HTMLDivElement
  let root: Root

  it('keeps the latest reply visible when the composer resizes the viewport', async () => {
    let viewportHeight = 400
    let notifyViewportResize: (() => void) | undefined
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(element: HTMLElement) {
        if (element.dataset.streamingStylePart === 'chat-scroll-container') {
          notifyViewportResize = () => this.callback([], this as unknown as ResizeObserver)
        }
      }
      disconnect() {}
    })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => viewportHeight)
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1200)

    await act(async () => root.render(
      <ChatScrollableTranscript
        userMessageEntries={[userEntry('user', 0, 1)]}
        agentRunEntries={[assistantRun('run', 0)]}
        renderUserMessage={(entry) => <div>{entry.text}</div>}
        renderAgentItem={(item) => item.kind === 'assistant' ? <p>{item.text}</p> : null}
        visualStyle="inline-start"
        scrollToBottomOnMount
      />,
    ))
    const scroll = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')!
    // jsdom does not clamp oversized scrollTop writes as a browser does.
    const scrollTop = vi.spyOn(scroll, 'scrollTop', 'set')
    expect(notifyViewportResize).toBeDefined()

    viewportHeight = 240
    notifyViewportResize?.()
    expect(scrollTop).toHaveBeenCalledOnce()

    scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
    scroll.scrollTop = 500
    scroll.dispatchEvent(new Event('scroll'))
    scrollTop.mockClear()
    viewportHeight = 400
    notifyViewportResize?.()
    expect(scrollTop).not.toHaveBeenCalled()
  })

  it.each(['Which format?', ''])('keeps the question chip accessible outside collapsed work (text: %s)', async (text) => {
    const run = assistantRun('question-run', 0)
    const question = { ...run.items[0], kind: 'assistant' as const, key: 'question', runId: run.runId,
      segmentId: 'question', text, isFinal: true,
      asyncQuestions: [{ question: 'Which format?', header: 'Format', options: [{ label: 'Markdown' }] }] }
    run.items.unshift({ kind: 'tool', key: 'read', runId: run.runId, callId: 'read', status: 'completed', toolName: 'Read', label: 'Read' }, question)
    const open = vi.fn()
    await act(async () => root.render(
      <AsyncQuestionProvider value={{ open, state: () => 'pending' }}>
        <ChatScrollableTranscript
          userMessageEntries={[userEntry('user', 0, 1)]}
          agentRunEntries={[run]}
          renderUserMessage={() => <div>Prompt</div>}
          renderAgentItem={(item) => <SharedAgentItemRenderer item={item} />}
          isStreaming={false}
        />
      </AsyncQuestionProvider>,
    ))
    const chip = container.querySelector<HTMLButtonElement>('button[data-async-question-chip]')
    expect(chip).not.toBeNull()
    expect(chip!.closest('[data-streaming-style-part="worked-disclosure"]')).toBeNull()
    expect(container.querySelector('[data-streaming-style-part="worked-disclosure-button"]')?.getAttribute('aria-expanded')).toBe('false')
    await act(async () => chip!.click())
    expect(open).toHaveBeenCalledExactlyOnceWith(question)
  })

  it.each(['open', 'answered', 'unavailable'] as const)('keeps %s questions inside work without a permanent pill', async (state) => {
    const run = assistantRun('question-run', 0)
    const question = { kind: 'assistant' as const, key: 'question', runId: run.runId,
      segmentId: 'question', text: 'Which format?', isFinal: true,
      questionResolution: state === 'answered' ? 'answered' as const : undefined,
      asyncQuestions: [{ question: 'Which format?', options: [{ label: 'Markdown' }] }] }
    run.items.unshift(question)
    const render = (current: 'open' | 'answered' | 'unavailable') => (
      <AsyncQuestionProvider value={{ open: vi.fn(), state: () => current }}>
        <ChatScrollableTranscript
          userMessageEntries={[userEntry('user', 0, 1)]}
          agentRunEntries={[run]}
          renderUserMessage={() => <div>Prompt</div>}
          renderAgentItem={(item) => <SharedAgentItemRenderer item={item} />}
          isStreaming={current === 'open'}
        />
      </AsyncQuestionProvider>
    )
    await act(async () => root.render(render(state)))
    expect(container.querySelector('[data-async-question-chip]')).toBeNull()
    if (state !== 'open') {
      const disclosure = container.querySelector<HTMLButtonElement>('[data-streaming-style-part="worked-disclosure-button"]')
      expect(disclosure?.getAttribute('aria-expanded')).toBe('false')
      await act(async () => disclosure!.click())
    }
    const questionRow = container.querySelector(`[data-async-question-state="${state}"]`)
    expect(questionRow?.textContent).toContain('Which format?')
    expect(questionRow?.closest('[data-streaming-style-part="worked-disclosure"]')).not.toBeNull()
    expect(container.textContent).not.toContain('Question 1 Answered')
  })

  beforeEach(() => {
    window.requestAnimationFrame = ((callback: FrameRequestCallback) => {
      void callback
      return 0
    }) as typeof window.requestAnimationFrame
    window.cancelAnimationFrame = (() => {}) as typeof window.cancelAnimationFrame
    // jsdom has no IntersectionObserver. The transcript measures each turn's real
    // height as it intersects the viewport (where `content-visibility: auto` lays
    // it out); model that by firing `isIntersecting` for every observed element so
    // measurement runs as it would in a browser.
    class TestIntersectionObserver {
      private disconnected = false
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(element: Element) {
        // Real IntersectionObserver delivers asynchronously; firing in a microtask
        // (vs. synchronously mid-effect) keeps measurement from cascading setState
        // into an in-flight render.
        queueMicrotask(() => {
          if (this.disconnected) return
          this.callback(
            [{ target: element, isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          )
        })
      }
      unobserve() {}
      disconnect() {
        this.disconnected = true
      }
      takeRecords(): IntersectionObserverEntry[] {
        return []
      }
    }
    ;(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver =
      TestIntersectionObserver
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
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
    delete (globalThis as unknown as { IntersectionObserver?: unknown }).IntersectionObserver
    Reflect.deleteProperty(window, 'browserShell')
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each(['original', 'user-original'])('opens only the refused prompt editor from its transcript notice (%s)', async (key) => {
    // jsdom lacks the browser APIs used by the real editor and scroll target.
    vi.stubGlobal('CSS', { escape: (value: string) => value })
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    const entries = [userEntry(key, 0, 1), userEntry('unrelated', 1, 2)]
    const refused: AgentRunEntry = {
      ...assistantRun('refused', 0),
      items: [{ kind: 'system', key: 'refusal', level: 'warning', display: 'status',
        message: 'Cannot answer.', details: { refusedMessageId: key } }],
    }
    await act(async () => {
      root.render(<ChatScrollableTranscript
        userMessageEntries={entries}
        agentRunEntries={[refused, assistantRun('unrelated-answer', 1)]}
        renderUserMessage={(entry, args) => <UserMessage
          text={entry.text}
          messageKey={`user-${entry.key}`}
          messageIndex={args.index}
          historyIndex={entry.messageIndex}
          turnIndex={entry.turnIndex}
          providerOptions={[]}
          modelOptions={[]}
          enableEditing
        />}
        renderAgentItem={(item) => item.kind === 'system' ? <SystemNoticeView item={item} /> : null}
      />)
    })
    expect(container.querySelector('[contenteditable="true"]')).toBeNull()
    const target = container.querySelector<HTMLElement>(`[data-message-key="user-${key}"]`)!
    target.scrollIntoView = vi.fn()
    const retry = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Edit and retry')
    expect(retry).toBeDefined()
    await act(async () => retry!.click())
    expect(target.scrollIntoView).toHaveBeenCalled()
    expect(target.querySelector('[contenteditable="true"]')?.textContent).toContain('Prompt 0')
    expect(container.querySelector('[data-message-key="user-unrelated"] [contenteditable="true"]')).toBeNull()
    expect(container.querySelectorAll('[contenteditable="true"]')).toHaveLength(1)
  })

  it.each([false, true])('reserves fallback shell and actions without adding them to skeleton ink (actions suppressed: %s)', async (suppressActions) => {
    const pending: AgentRunEntry = { ...assistantRun('fallback', 0), items: [{
      kind: 'system', key: 'pending', level: 'info', display: 'status', message: 'Loading earlier response…',
      details: { projectionPending: true, projectionPendingLineCount: 6 },
    }] }
    await act(async () => {
      root.render(<ChatScrollableTranscript userMessageEntries={[userEntry('u', 0, 0)]}
        agentRunEntries={[pending]} renderUserMessage={(entry) => <div>{entry.text}</div>}
        renderAgentItem={(item) => item.kind === 'system' ? <SystemNoticeView item={item} /> : null}
        suppressAgentRunCopyButton={suppressActions} visualStyle="inline-start" virtualizeTurnGroups={{}} />)
    })
    const skeleton = container.querySelector<HTMLElement>('[data-chat-projection-pending]')!
    expect(skeleton.style.minHeight).toBe('156px')
    const reserved = Number.parseFloat(container.querySelector<HTMLElement>('[data-chat-virtual-row]')!.style.height)
    expect(reserved).toBe(getCachedChatUserMessageHeight(userEntry('u', 0, 0), 760) + 156 + 4 + (suppressActions ? 0 : 40))
  })

  it.each([true, false])('keeps legacy answer geometry stable through hydration (source retained: %s)', async (retainSource) => {
    const run = steeringBoundaryRun('legacy-answer', 0)
    run.items = run.items.filter((item) => item.kind === 'assistant' || (item.kind === 'system' && item.presentation === 'steering'))
    const source = buildChatTurnRestorationSource([run])!
    const pending: AgentRunEntry = { ...run, items: [{
      kind: 'system', key: 'pending', level: 'info', display: 'status', message: 'Loading',
      details: {
        projectionPending: true,
        projectionPendingRenderManifest: buildChatTurnRenderManifest([run]),
        projectionPendingLayoutPlan: getCachedChatTurnLayoutPlanFromSource(source, 760),
        ...(retainSource ? { projectionPendingRenderSource: source } : {}),
      },
    }] }
    const entries = [userEntry('user', 0, 0), {
      ...userEntry('answer', 0, 1), messageIndex: 1, text: 'Format? Markdown', delivery: 'steer',
      questionReplies: [{ questionItemId: 'format', question: 'Format?', answer: 'Markdown' }],
    }]
    const render = (entry: AgentRunEntry) => <ChatScrollableTranscript
      userMessageEntries={entries} agentRunEntries={[entry]}
      renderUserMessage={(entry) => <div>{entry.text}</div>}
      renderAgentItem={(item) => <SharedAgentItemRenderer item={item} />}
      visualStyle="inline-start" virtualizeTurnGroups={{}} />
    await act(async () => root.render(render(pending)))
    const pendingHeight = container.querySelector<HTMLElement>('[data-chat-virtual-row]')!.style.height
    expect(container.textContent).toContain('Format? Markdown')
    await act(async () => root.render(render(run)))
    expect(container.querySelector<HTMLElement>('[data-chat-virtual-row]')!.style.height).toBe(pendingHeight)
    expect(container.textContent).toContain('Format? Markdown')
    expect(container.textContent).not.toContain('Steered conversation')
    expect(container.querySelector('[data-streaming-style-part="worked-disclosure"]')).toBeNull()
  })

  it('uses one prepared skeleton for work, reconnects, the answer, and edited files', async () => {
    const rich = reconnectingWorkRun('restored', 0, false)
    const source = buildChatTurnRestorationSource([rich])!
    source.fileSummaryCounts = [6]
    source.orderedBlocks.push({ kind: 'file-summary', blockIndex: 0 })
    const manifest = buildChatTurnRenderManifestFromSource(source)
    const pending: AgentRunEntry = { ...rich, items: [{
      kind: 'system', key: 'pending', level: 'info', display: 'status', message: 'Loading earlier response…',
      details: { projectionPending: true, projectionPendingRenderSource: source, projectionPendingRenderManifest: manifest },
    }] }
    await act(async () => {
      root.render(<ChatScrollableTranscript userMessageEntries={[userEntry('u', 0, 0)]}
        agentRunEntries={[pending]} renderUserMessage={(entry) => <div>{entry.text}</div>}
        renderAgentItem={(item) => item.kind === 'system' ? <SystemNoticeView item={item} /> : null}
        visualStyle="inline-start" virtualizeTurnGroups={{}} />)
    })
    const plan = getCachedChatTurnLayoutPlanFromSource(source, 760)
    const expectedHeights = [plan.height - 40]
    const blocks = Array.from(container.querySelectorAll<HTMLElement>('[data-chat-projection-pending-block]'))
    expect(blocks.map((block) => Number.parseFloat(block.style.minHeight))).toEqual(expectedHeights)
    expect(container.querySelector('[data-streaming-style-part="worked-disclosure"]')).toBeNull()
    expect(container.textContent).not.toContain('Reconnecting')
    expect(container.textContent).not.toContain('Worked')
    expect(container.querySelector('[data-chat-projection-pending="true"]')).not.toBeNull()
  })

  it('keeps restored messages visible while an individual response is pending', async () => {
    const onVisibleTurnIndexesChange = vi.fn()
    const pendingRun: AgentRunEntry = {
      ...assistantRun('pending', 1),
      items: [{
        kind: 'system', key: 'pending-status', level: 'info',
        display: 'status', message: 'Loading earlier response…',
        details: { projectionPending: true, projectionPendingCharacterCount: 1800 },
      }],
    }
    const render = (pending: boolean) => (
      <ChatScrollableTranscript
        userMessageEntries={[userEntry('user-0', 0, 1), userEntry('user-1', 1, 2)]}
        agentRunEntries={[assistantRun('ready', 0), pending ? pendingRun : assistantRun('loaded', 1)]}
        renderUserMessage={(entry) => <div>{entry.text}</div>}
        renderAgentItem={(item) => item.kind === 'system' ? <SystemNoticeView item={item} /> : renderAgentItem(item)}
        visualStyle="inline-start"
        virtualizeTurnGroups={{ onVisibleTurnIndexesChange }}
      />
    )
    await act(async () => root.render(render(true)))
    const scroll = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')!
    expect(scroll.style.visibility).not.toBe('hidden')
    expect(scroll.hasAttribute('aria-hidden')).toBe(false)
    expect(scroll.textContent).toContain('Prompt 1')
    expect(scroll.textContent).toContain('Reply 0')
    expect(scroll.textContent).toContain('Loading earlier response…')
    expect(onVisibleTurnIndexesChange).toHaveBeenCalled()
    expect(container.querySelector('[aria-label="Loading conversation…"]')).toBeNull()

    await act(async () => root.render(render(false)))
    expect(scroll.style.visibility).not.toBe('hidden')
    expect(scroll.textContent).toContain('Reply 0')
    expect(scroll.textContent).toContain('Reply 1')
    expect(scroll.textContent).not.toContain('Loading earlier response…')
  })

  it('keeps the latest copy button visible while older assistant actions reveal on hover', async () => {
    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 5, 11, 18, 20)),
            userEntry('user-2', 1, Date.UTC(2026, 5, 11, 18, 25)),
          ]}
          agentRunEntries={[
            assistantRun('run-1', 0),
            assistantRun('run-2', 1),
          ]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderAgentItem}
          visualStyle="inline-start"
          suppressEmptyState
        />,
      )
    })

    const rows = Array.from(
      container.querySelectorAll<HTMLElement>('[data-chat-agent-run-actions="true"]'),
    )
    expect(rows).toHaveLength(2)

    expect(rows[0].dataset.chatAgentRunActionsCurrent).toBeUndefined()
    expect(rows[0].className).toContain('opacity-0')
    expect(rows[0].className).toContain('group-hover:opacity-100')

    expect(rows[1].dataset.chatAgentRunActionsCurrent).toBe('true')
    expect(rows[1].style.minHeight).toBe('40px')
    expect(rows[1].className).toContain('opacity-100')

    const latestTime = rows[1].querySelector<HTMLElement>('[data-chat-agent-run-time="true"]')
    expect(latestTime?.textContent).toMatch(/\d/)
    expect(latestTime?.className).toContain('max-w-0')
    expect(latestTime?.className).toContain('group-hover:max-w-[5rem]')
  })

  it('copies only the visible final agent response through the native Radius clipboard bridge', async () => {
    const writeClipboardText = vi.fn().mockResolvedValue(true)
    Object.defineProperty(window, 'browserShell', {
      configurable: true,
      value: { writeClipboardText },
    })

    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 5, 11, 18, 20)),
            userEntry('user-2', 1, Date.UTC(2026, 5, 11, 18, 25)),
          ]}
          agentRunEntries={[
            {
              ...assistantRun('run-1', 0),
              items: [
                {
                  kind: 'assistant',
                  key: 'run-1-preamble',
                  runId: 'run-1',
                  segmentId: 'run-1-preamble-segment',
                  text: 'I will inspect the implementation.',
                  isFinal: false,
                },
                {
                  kind: 'tool',
                  key: 'run-1-tool',
                  runId: 'run-1',
                  callId: 'run-1-tool-call',
                  toolName: 'read',
                  label: 'Read the implementation',
                  status: 'completed',
                },
                {
                  kind: 'assistant',
                  key: 'run-1-assistant',
                  runId: 'run-1',
                  segmentId: 'run-1-assistant-segment',
                  text: 'Only this final response should be copied.',
                  isFinal: true,
                },
              ],
            },
            assistantRun('run-2', 1),
          ]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderAgentItem}
          visualStyle="inline-start"
          suppressEmptyState
        />,
      )
    })

    const copyButtons = container.querySelectorAll<HTMLButtonElement>('button[aria-label="Copy agent response"]')
    expect(copyButtons).toHaveLength(2)
    await act(async () => {
      copyButtons[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(writeClipboardText).toHaveBeenCalledOnce()
    expect(writeClipboardText).toHaveBeenCalledWith('Only this final response should be copied.')
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled()
  })

  it('renders an agent-initiated continuation under its parent user turn', async () => {
    const continuationRun: AgentRunEntry = {
      ...assistantRun('background-completion', 2),
      origin: 'agent',
      parentTurnIndex: 0,
      items: [
        {
          kind: 'assistant',
          key: 'background-completion-assistant',
          runId: 'background-completion',
          segmentId: 'background-completion-segment',
          text: 'Background task finished: demo',
          isFinal: true,
        },
      ],
    }

    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 5, 11, 18, 20)),
            userEntry('user-2', 1, Date.UTC(2026, 5, 11, 18, 25)),
          ]}
          agentRunEntries={[
            assistantRun('run-1', 0),
            assistantRun('run-2', 1),
            continuationRun,
          ]}
          renderUserMessage={(entry) => <div data-user-entry={entry.key}>{entry.text}</div>}
          renderAgentItem={renderAgentItem}
          visualStyle="inline-start"
          suppressEmptyState
        />,
      )
    })

    const turnGroups = Array.from(
      container.querySelectorAll<HTMLElement>('[data-chat-turn-group="true"]'),
    )
    expect(turnGroups).toHaveLength(2)
    expect(turnGroups[0].textContent).toContain('Background task finished: demo')
    expect(turnGroups[1].textContent).not.toContain('Background task finished: demo')
  })

  it('hides the latest copy button while the agent run is streaming', async () => {
    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 5, 11, 18, 25)),
          ]}
          agentRunEntries={[
            assistantRun('run-1', 0),
          ]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderAgentItem}
          visualStyle="inline-start"
          isStreaming
          suppressEmptyState
        />,
      )
    })

    const row = container.querySelector<HTMLElement>('[data-chat-agent-run-actions="true"]')
    expect(row).not.toBeNull()
    expect(row?.dataset.chatAgentRunActionsCurrent).toBe('true')
    expect(row?.className).toContain('opacity-0')
    expect(row?.className).toContain('pointer-events-none')
  })

  it.each([undefined, 'user', 'question-answer'] as const)('keeps %s steering bubbles ordered and only hides question-answer notices when Worked is collapsed or expanded', async (steeringSource) => {
    const renderStatusAwareAgentItem = (item: AgentEventItem): React.ReactNode => {
      if (item.kind === 'assistant') return <p>{item.text}</p>
      if (item.kind === 'system') return <SystemNoticeView item={item} />
      return null
    }

    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 5, 11, 18, 20)),
            {
              ...userEntry('steer-1', 0, Date.UTC(2026, 5, 11, 18, 21)),
              messageIndex: 1,
              text: 'Please steer this turn',
              delivery: 'steer',
            },
          ]}
          agentRunEntries={[
            assistantRun('run-before-steer', 0),
            steeringBoundaryRun('run-1', 0, steeringSource),
          ]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderStatusAwareAgentItem}
          visualStyle="inline-start"
          suppressEmptyState
        />,
      )
    })

    const disclosure = Array.from(container.querySelectorAll<HTMLElement>(
      '[data-streaming-style-part="worked-disclosure"]',
    )).find((candidate) => candidate.textContent?.includes('Please steer this turn'))
    const disclosureButton = disclosure?.querySelector<HTMLButtonElement>(
      '[data-streaming-style-part="worked-disclosure-button"]',
    )
    const pinnedSegments = disclosure?.querySelectorAll<HTMLElement>(
      '[data-streaming-style-part="worked-disclosure-pinned"]',
    )
    expect(disclosureButton?.getAttribute('aria-expanded')).toBe('false')
    const expectedPinnedContent = steeringSource === 'question-answer'
      ? ['Please steer this turn']
      : ['Please steer this turn', 'Steered conversation']
    expect(Array.from(pinnedSegments ?? []).map((segment) => segment.textContent)).toEqual(expectedPinnedContent)
    expect(pinnedSegments?.[0]?.className).not.toContain('-ml-3.5')
    expect(container.textContent?.includes('Steered conversation')).toBe(steeringSource !== 'question-answer')
    expect(pinnedSegments).toHaveLength(expectedPinnedContent.length)
    // Completed work separates the following answer without changing pinned replies.
    expect(disclosure?.classList.contains('border-b')).toBe(true)

    await act(async () => {
      disclosureButton?.click()
    })

    expect(disclosureButton?.getAttribute('aria-expanded')).toBe('true')
    expect(disclosure?.classList.contains('border-b')).toBe(true)
    expect(Array.from(disclosure?.querySelectorAll(
      '[data-streaming-style-part="worked-disclosure-pinned"]',
    ) ?? []).map((segment) => segment.textContent)).toEqual(expectedPinnedContent)
  })

  it('does not create an empty Worked disclosure or divider for a question answer alone', async () => {
    const run = steeringBoundaryRun('run-only-steer', 0, 'question-answer')
    run.items = run.items.filter((item) => item.kind === 'system' || item.kind === 'assistant')
    const entries = [userEntry('user-1', 0, 1_000), {
      ...userEntry('steer-1', 0, 2_000), messageIndex: 1, text: 'Ordered reply', delivery: 'steer' as const,
    }]
    const render = (agentRun: AgentRunEntry) => <ChatScrollableTranscript
      userMessageEntries={entries}
      agentRunEntries={[agentRun]}
      renderUserMessage={(entry) => <div>{entry.text}</div>}
      renderAgentItem={(item) => item.kind === 'assistant' ? <p>{item.text}</p> : null}
      suppressEmptyState
    />
    await act(async () => root.render(render(run)))
    expect(container.textContent).toContain('Ordered reply')
    expect(container.textContent).not.toContain('Steered conversation')
    expect(container.querySelector('[data-streaming-style-part="worked-disclosure"]')).toBeNull()
    expect(container.textContent!.indexOf('Ordered reply')).toBeLessThan(container.textContent!.indexOf('Reply after steer'))
    await act(async () => root.render(render({ ...run, items: [{
      kind: 'system', key: 'pending', runId: run.runId, level: 'info', message: 'Loading', display: 'status',
      details: { projectionPending: true, projectionPendingRenderManifest: buildChatTurnRenderManifest([run]) },
    }] })))
    expect(container.textContent).toContain('Ordered reply')
    expect(container.querySelector('[data-streaming-style-part="worked-disclosure"]')).toBeNull()
  })

  it.each([
    { isStreaming: true, questionSource: 'question-answer' as const },
    { isStreaming: false, questionSource: 'question-answer' as const },
    { isStreaming: false, questionSource: undefined },
  ])('shows both bubbles but only the ordinary steering notice in a mixed turn ($isStreaming, $questionSource)', async ({ isStreaming, questionSource }) => {
    const run = steeringBoundaryRun('mixed', 0, questionSource)
    const normalSteer = steeringBoundaryRun('normal', 0, 'user').items[1]
    run.items.splice(3, 0, normalSteer)
    await act(async () => root.render(<ChatScrollableTranscript
      userMessageEntries={[
        userEntry('user', 0, 1_000),
        { ...userEntry('answer', 0, 2_000), messageIndex: 1, text: 'Format? Markdown', delivery: 'steer',
          questionReplies: [{ questionItemId: 'format', question: 'Format?', answer: 'Markdown' }] },
        { ...userEntry('steer', 0, 3_000), messageIndex: 2, text: 'Also include examples', delivery: 'steer' },
      ]}
      agentRunEntries={[run]}
      renderUserMessage={(entry) => <div>{entry.text}</div>}
      renderAgentItem={(item, isLast) => <SharedAgentItemRenderer item={item} isStreaming={isLast} />}
      isStreaming={isStreaming}
      suppressEmptyState
    />))
    const pinned = Array.from(container.querySelectorAll('[data-streaming-style-part="worked-disclosure-pinned"]'))
    expect(pinned.map((node) => node.textContent)).toEqual([
      'Format? Markdown', 'Also include examples', 'Steered conversation',
    ])
    expect(container.querySelectorAll('[data-message-key="user-answer"]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-message-key="user-steer"]')).toHaveLength(1)
    expect(container.textContent?.match(/Steered conversation/g)).toHaveLength(1)
    const disclosure = container.querySelector('[data-streaming-style-part="worked-disclosure"]')
    expect(disclosure?.classList.contains('border-b')).toBe(!isStreaming)
    expect(pinned.at(-1)?.querySelector('.border-b')).toBeNull()
  })

  it.each([undefined, 'user', 'question-answer'] as const)('renders standalone %s steering notices through the shared renderer', async (source) => {
    await act(async () => root.render(<SharedAgentItemRenderer item={steeringBoundaryRun('standalone', 0, source).items[1]} />))
    expect(container.textContent).toBe(source === 'question-answer' ? '' : 'Steered conversation')
    expect(container.querySelector('.border-b')).toBeNull()
  })

  it('shows pending question activity without dimming it behind a Thinking placeholder', async () => {
    await act(async () => root.render(<ChatScrollableTranscript
      userMessageEntries={[userEntry('user', 0, 1_000)]}
      agentRunEntries={[{ key: 'run', runId: 'run', turnIndex: 0, items: [{
        kind: 'tool', key: 'question', runId: 'run', callId: 'question',
        toolName: 'CodexRequestUserInput', label: 'Asking question', status: 'pending',
        tool: { kind: 'question', protocol: 'native', isExploreLike: false },
      }] }]}
      isStreaming
      isAwaitingAgentEvent
      renderUserMessage={(entry) => <div>{entry.text}</div>}
      renderAgentItem={(item) => item.kind === 'tool' ? <span>{item.label}</span> : null}
      suppressEmptyState
    />))
    expect(container.textContent).toContain('Asking question')
    expect(container.textContent).not.toContain('Thinking')
  })

  it('preserves steering bubbles between pending skeletons without showing work controls', async () => {
    const richRun: AgentRunEntry = {
      key: 'rich-run',
      turnIndex: 0,
      runId: 'rich-run',
      items: [
        {
          kind: 'thinking',
          key: 'thinking',
          runId: 'rich-run',
          text: 'Working',
          isComplete: true,
          startedAtMs: 1_000,
          completedAtMs: 5_000,
        },
        {
          kind: 'system',
          key: 'steering',
          runId: 'rich-run',
          level: 'info',
          message: 'Steered conversation',
          display: 'status',
          presentation: 'steering',
        },
        {
          kind: 'assistant',
          key: 'answer',
          runId: 'rich-run',
          segmentId: 'answer',
          text: 'Final answer',
          isFinal: true,
        },
      ],
    }
    const manifest = buildChatTurnRenderManifest([richRun])
    const pendingRun: AgentRunEntry = {
      key: 'pending-run',
      turnIndex: 0,
      runId: 'pending-run',
      items: [{
        kind: 'system',
        key: 'pending',
        runId: 'pending-run',
        level: 'info',
        message: 'Loading earlier response…',
        display: 'status',
        details: {
          projectionPending: true,
          projectionPendingRenderManifest: manifest,
        },
      }],
    }

    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, 1_000),
            {
              ...userEntry('steer-1', 0, 2_000),
              messageIndex: 1,
              text: 'Please steer this turn',
              delivery: 'steer',
            },
          ]}
          agentRunEntries={[pendingRun]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={(item) => item.kind === 'system' ? <span>{item.message}</span> : null}
          visualStyle="inline-start"
          suppressEmptyState
        />,
      )
    })

    expect(container.querySelector('[data-streaming-style-part="worked-disclosure"]')).toBeNull()
    expect(container.textContent).not.toContain('Worked for')
    expect(container.textContent).not.toContain('Steered conversation')
    const bubble = container.querySelector('[data-message-key="user-steer-1"]')!
    expect(bubble.textContent).toBe('Please steer this turn')
    expect(bubble.previousElementSibling?.getAttribute('data-chat-projection-pending-block')).toBe('true')
    expect(bubble.nextElementSibling?.getAttribute('data-chat-projection-pending-block')).toBe('true')
    expect(container.querySelector('[data-chat-projection-pending="true"]')).not.toBeNull()
  })

  describe('final-answer work timing', () => {
    const startedAtMs = Date.UTC(2026, 9, 25, 23, 35, 7)
    const answerAtMs = startedAtMs + 374_000
    const work: AgentEventItem = {
      kind: 'tool', key: 'work', runId: 'run-1', callId: 'work', toolName: 'read',
      label: 'Read source', status: 'completed', startedAtMs, completedAtMs: startedAtMs + 373_000,
    }
    const answer: AgentEventItem = {
      kind: 'assistant', key: 'answer', runId: 'run-1', segmentId: 'answer', text: 'Here is the answer.',
      isFinal: false, phase: 'final_answer', startedAtMs: answerAtMs,
    }
    const render = async (items: AgentEventItem[], isStreaming = true) => {
      await act(async () => root.render(
        <ChatScrollableTranscript
          userMessageEntries={[userEntry('user-1', 0, startedAtMs)]}
          agentRunEntries={[{ key: 'run-1', turnIndex: 0, runId: 'run-1', items }]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={(item, isLast) => item.kind === 'assistant'
            ? <p data-answer-streaming={String(isLast)}>{item.text}</p>
            : item.kind === 'tool' ? <p>{item.label}</p> : null}
          visualStyle="inline-start" isStreaming={isStreaming} suppressEmptyState
        />,
      ))
    }
    beforeEach(() => {
      vi.useFakeTimers()
      vi.setSystemTime(answerAtMs)
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
        window.setTimeout(() => callback(performance.now()), 16))
      vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id))
    })

    it('settles at the first final-answer text and stays stable through hooks and completion', async () => {
      await render([work])
      expect(container.textContent).toContain('Working for 6m 14s')
      await render([work, answer])
      expect(container.textContent).toContain('Worked for 6m 14s')
      expect(container.querySelector('[data-streaming-style-part="worked-disclosure-button"]')).not.toBeNull()
      expect(container.querySelector('[data-answer-streaming="true"]')?.closest('[data-streaming-style-part="worked-disclosure"]')).toBeNull()
      expect(container.querySelector('[data-answer-streaming="true"]')).not.toBeNull()

      await act(async () => { vi.advanceTimersByTime(21_000) })
      await render([work, { ...answer, isFinal: true }])
      const button = container.querySelector<HTMLButtonElement>('[data-streaming-style-part="worked-disclosure-button"]')!
      expect(button.textContent).toContain('Worked for 6m 14s')
      expect(button.getAttribute('aria-expanded')).toBe('false')
      await act(async () => button.click())
      expect(button.getAttribute('aria-expanded')).toBe('true')
      await render([work, { ...answer, isFinal: true }, {
        kind: 'tool', key: 'diff', runId: 'run-1', callId: 'diff', toolName: 'TurnWorktreeDiff',
        label: 'Final diff', status: 'completed', startedAtMs: Date.now(), completedAtMs: Date.now(),
      }], false)
      expect(container.textContent).toContain('Worked for 6m 14s')
      expect(container.querySelector('[data-answer-streaming="false"]')).not.toBeNull()
      expect(container.textContent).not.toContain('Final diff')
    })

    it.each([
      { name: 'completed commentary', changes: { phase: 'commentary', isFinal: true } },
      { name: 'completed partial answer', changes: { phase: 'partial_answer', isFinal: true } },
      { name: 'untagged completed text', changes: { phase: undefined, isFinal: true } },
      { name: 'async delivery', changes: { delivery: 'async', isFinal: true } },
      { name: 'async question', changes: { asyncQuestions: [{ question: 'Which?', header: 'Choice', options: [] }] } },
      { name: 'empty final answer', changes: { text: '  ' } },
    ] as const)('does not settle for $name', async ({ changes }) => {
      await render([work, { ...answer, ...changes } as AgentEventItem])
      await act(async () => { vi.advanceTimersByTime(2_000) })
      expect(container.textContent).toContain('Working for 6m 16s')
      expect(container.querySelector('[data-streaming-style-part="worked-disclosure-button"]')).toBeNull()
    })

    it('keeps partial answers visible in order between collapsed work blocks', async () => {
      const partial: AgentEventItem = { ...answer, key: 'partial', segmentId: 'partial',
        phase: 'partial_answer', isFinal: true, text: 'An earlier stable answer.' }
      const laterTool: AgentEventItem = { ...work, key: 'later-work', callId: 'later-work',
        startedAtMs: answerAtMs + 1, completedAtMs: answerAtMs + 2 }
      await render([work, partial, laterTool, answer], false)
      expect(container.textContent).toContain('Here is the answer.')
      expect(container.textContent).toContain('An earlier stable answer.')
      const text = container.textContent!
      expect(text.indexOf('An earlier stable answer.')).toBeLessThan(text.indexOf('Here is the answer.'))
      expect(container.querySelectorAll('[data-streaming-style-part="worked-disclosure-button"]')).toHaveLength(2)
      // Returning to the live state keeps following work active; the partial
      // answer's timestamp never freezes the later tool's timer.
      await render([work, partial, { ...laterTool, status: 'streaming', completedAtMs: undefined }])
      await act(async () => { vi.advanceTimersByTime(2_000) })
      expect(container.textContent).toContain('An earlier stable answer.')
      expect(container.textContent).toContain('Working')
    })

    it('keeps a live tool active past the answer and settles at its actual completion', async () => {
      await render([{ ...work, status: 'streaming', completedAtMs: undefined }, answer])
      await act(async () => { vi.advanceTimersByTime(2_000) })
      expect(container.textContent).toContain('Working for 6m 16s')
      await render([{ ...work, completedAtMs: Date.now() }, answer])
      expect(container.textContent).toContain('Worked for 6m 16s')
    })

    it('keeps the latest grouped tool completion through final-answer hooks', async () => {
      const reducer = new RadiusAgentEventReducer()
      let seq = 0
      const apply = (
        kind: Parameters<typeof createCanonicalRadiusAgentEvent>[0]['kind'],
        payload: Record<string, unknown>,
        createdAt: number,
      ) => reducer.apply([createCanonicalRadiusAgentEvent({
        conversationId: 'grouped-timing', turnId: 'turn-1', runId: 'run-1', source: 'codex-bridge',
        seq: ++seq, kind, payload, createdAt,
      })])
      apply('turn.started', {}, startedAtMs)
      const tool = {
        toolId: 'child', toolName: 'Read', label: 'Read source', args: { path: 'example.ts' },
        tool: { kind: 'read', protocol: 'native', isExploreLike: true },
      }
      apply('tool.started', tool, startedAtMs)
      const finalAnswer = {
        itemId: 'answer', text: 'Here is the answer.', phase: 'final_answer', startedAtMs: answerAtMs,
      }
      const live = apply('message.delta', finalAnswer, answerAtMs)
      expect(live.agentItems.some((item) => item.kind === 'interleaved-explore')).toBe(true)
      await render(live.agentItems)
      await act(async () => { vi.advanceTimersByTime(2_000) })
      expect(container.textContent).toContain('Working for 6m 16s')

      const completed = apply('tool.completed', { ...tool, result: { success: 'done' } }, Date.now())
      await render(completed.agentItems)
      expect(container.textContent).toContain('Worked for 6m 16s')
      await act(async () => { vi.advanceTimersByTime(21_000) })
      apply('message.completed', finalAnswer, Date.now())
      const finished = apply('turn.completed', {}, Date.now())
      await render(finished.agentItems, false)
      expect(container.textContent).toContain('Worked for 6m 16s')
    })

    it.each(['explore', 'thinking'] as const)('uses nested tool timing in %s without counting finalization snapshots', async (kind) => {
      const child = { ...work, completedAtMs: answerAtMs + 2_000 }
      const snapshot = {
        ...work, key: 'diff', callId: 'diff', toolName: 'TurnWorktreeDiff',
        startedAtMs: answerAtMs + 20_000, completedAtMs: answerAtMs + 21_000,
      }
      const group: AgentEventItem = {
        kind: 'explore', key: 'group', runId: 'run-1', items: [child, snapshot], optimisticActive: false,
      }
      const wrapped: AgentEventItem = kind === 'explore' ? group : {
        kind: 'thinking', key: 'thinking', runId: 'run-1', text: 'Checking source', isComplete: true,
        completedAtMs: answerAtMs, children: [group],
      }
      await render([wrapped, answer], false)
      expect(container.textContent).toContain('Worked for 6m 16s')
    })

    it.each(['tool', 'steering'] as const)('resumes working if later %s activity arrives', async (kind) => {
      await render([work, answer])
      expect(container.textContent).toContain('Worked for 6m 14s')
      await act(async () => { vi.advanceTimersByTime(2_000) })
      const later: AgentEventItem = kind === 'tool'
        ? { ...work, key: 'later', callId: 'later', startedAtMs: Date.now(), completedAtMs: undefined, status: 'streaming' }
        : { kind: 'system', key: 'steer', runId: 'run-1', level: 'info', message: 'Steered conversation', display: 'status', presentation: 'steering' }
      await render([work, answer, later])
      expect(container.textContent).toContain('Working for 6m 16s')
      expect(container.querySelector('[data-streaming-style-part="worked-disclosure-button"]')).toBeNull()
    })
  })

  it('keeps reconnecting inside one shared Working disclosure', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.UTC(2026, 6, 28, 5, 28, 7))
    const renderStatusAwareAgentItem = (item: AgentEventItem): React.ReactNode => {
      if (item.kind === 'assistant') return <p>{item.text}</p>
      if (item.kind === 'system') return <span>{item.message}</span>
      if (item.kind === 'interleaved-explore') return <div>Running command</div>
      return null
    }
    const renderTranscript = (isStreaming: boolean) => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 6, 28, 5, 27)),
          ]}
          agentRunEntries={[
            reconnectingWorkRun('run-1', 0, isStreaming),
          ]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderStatusAwareAgentItem}
          visualStyle="inline-start"
          isStreaming={isStreaming}
          suppressEmptyState
        />,
      )
    }

    await act(async () => {
      renderTranscript(true)
    })

    expect(container.querySelectorAll(
      '[data-streaming-style-part="worked-disclosure"]',
    )).toHaveLength(1)
    expect(container.querySelectorAll(
      '[data-streaming-style-part="worked-disclosure-title"]',
    )).toHaveLength(1)
    expect(container.textContent).toContain('Working for 7s')
    expect(Array.from(container.querySelectorAll(
      '[data-streaming-style-part="worked-disclosure-pinned"]',
    )).map((segment) => segment.textContent)).toEqual([
      'Reconnecting... 1/5',
      'Reconnecting... 2/5',
    ])

    await act(async () => {
      renderTranscript(false)
    })

    expect(container.querySelectorAll(
      '[data-streaming-style-part="worked-disclosure"]',
    )).toHaveLength(1)
    expect(container.textContent).toContain('Worked for 4s')
    expect(container.textContent).toContain('Reconnecting... 1/5')
    expect(container.textContent).toContain('Reconnecting... 2/5')
  })

  it.each([
    { phase: 'hidden completion' },
    { phase: 'hide while collapse is pending' },
    { phase: 'hide while collapse is exiting' },
  ])('settles the completed work drawer before return ($phase)', async ({ phase }) => {
    let visibility: DocumentVisibilityState = 'visible'
    const frames = new Map<number, FrameRequestCallback>()
    let nextFrame = 0
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++nextFrame, callback)
      return nextFrame
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
    const runFrame = () => {
      const callbacks = [...frames.values()]
      frames.clear()
      callbacks.forEach((callback) => callback(performance.now()))
    }
    const renderStatusAwareAgentItem = (item: AgentEventItem): React.ReactNode => {
      if (item.kind === 'assistant') return <p>{item.text}</p>
      if (item.kind === 'system') return <span>{item.message}</span>
      if (item.kind === 'interleaved-explore') return <div>Running command</div>
      return null
    }
    const renderTranscript = (isStreaming: boolean) => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 6, 28, 5, 27)),
          ]}
          agentRunEntries={[
            reconnectingWorkRun('run-1', 0, isStreaming),
          ]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderStatusAwareAgentItem}
          visualStyle="inline-start"
          isStreaming={isStreaming}
          suppressEmptyState
        />,
      )
    }
    const disclosureBodies = () => container.querySelectorAll(
      '[data-streaming-style-part="worked-disclosure-body"]',
    )
    const disclosureButton = () => container.querySelector<HTMLButtonElement>(
      '[data-streaming-style-part="worked-disclosure-button"]',
    )

    await act(async () => { renderTranscript(true) })
    expect(disclosureBodies().length).toBeGreaterThan(0)
    frames.clear()

    if (phase === 'hidden completion') {
      visibility = 'hidden'
      await act(async () => { renderTranscript(false) })
    } else {
      await act(async () => { renderTranscript(false) })
      expect(disclosureBodies().length).toBeGreaterThan(0)

      if (phase === 'hide while collapse is exiting') {
        await act(async () => { runFrame() })
        await act(async () => { runFrame() })
        expect(disclosureButton()?.getAttribute('aria-expanded')).toBe('false')
        expect(disclosureBodies().length).toBeGreaterThan(0)
      }

      visibility = 'hidden'
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
    }

    expect(disclosureButton()?.getAttribute('aria-expanded')).toBe('false')
    expect(disclosureBodies()).toHaveLength(0)
  })

  it('animates a work drawer reopened after it settles hidden', async () => {
    let visibility: DocumentVisibilityState = 'visible'
    const frames = new Map<number, FrameRequestCallback>()
    let nextFrame = 0
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++nextFrame, callback)
      return nextFrame
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
    const renderStatusAwareAgentItem = (item: AgentEventItem): React.ReactNode => {
      if (item.kind === 'assistant') return <p>{item.text}</p>
      if (item.kind === 'system') return <span>{item.message}</span>
      if (item.kind === 'interleaved-explore') return <div>Running command</div>
      return null
    }
    const renderTranscript = (isStreaming: boolean) => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 6, 28, 5, 27)),
          ]}
          agentRunEntries={[
            reconnectingWorkRun('run-1', 0, isStreaming),
          ]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderStatusAwareAgentItem}
          visualStyle="inline-start"
          isStreaming={isStreaming}
          suppressEmptyState
        />,
      )
    }
    const disclosureButton = () => container.querySelector<HTMLButtonElement>(
      '[data-streaming-style-part="worked-disclosure-button"]',
    )
    const disclosureBodies = () => container.querySelectorAll<HTMLElement>(
      '[data-streaming-style-part="worked-disclosure-body"]',
    )

    await act(async () => { renderTranscript(true) })
    expect(disclosureBodies().length).toBeGreaterThan(0)

    visibility = 'hidden'
    await act(async () => { renderTranscript(false) })
    expect(disclosureBodies()).toHaveLength(0)

    visibility = 'visible'
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await act(async () => { disclosureButton()?.click() })

    expect(disclosureButton()?.getAttribute('aria-expanded')).toBe('true')
    expect(disclosureBodies().length).toBeGreaterThan(0)
    const reopenedStyles = [...disclosureBodies()].map((body) => ({
      height: body.style.height,
      opacity: body.style.opacity,
    }))
    expect(
      reopenedStyles.some(({ height, opacity }) => height === '0px' && opacity === '0'),
      `reopened styles: ${JSON.stringify(reopenedStyles)}`,
    ).toBe(true)
  })

  it('renders model change dividers before the message that switched models', async () => {
    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 5, 11, 18, 20)),
            userEntry('user-2', 1, Date.UTC(2026, 5, 11, 18, 25)),
          ]}
          agentRunEntries={[
            assistantRun('run-1', 0),
            assistantRun('run-2', 1),
          ]}
          modelChangeEvents={[
            {
              key: 'model-change-user-2',
              beforeUserMessageKey: 'user-2',
              fromModelLabel: 'GPT-5.5',
              toModelLabel: 'GPT-5.4',
            },
          ]}
          renderUserMessage={(entry) => <div data-user-entry={entry.key}>{entry.text}</div>}
          renderAgentItem={renderAgentItem}
          visualStyle="inline-start"
          suppressEmptyState
        />,
      )
    })

    const divider = container.querySelector<HTMLElement>('[data-chat-model-change-event="true"]')
    expect(divider).not.toBeNull()
    expect(divider?.textContent).toContain('Model changed from GPT-5.5 to GPT-5.4.')
    expect(divider?.querySelectorAll('svg')).toHaveLength(1)

    const orderedNodes = Array.from(container.querySelectorAll<HTMLElement>(
      '[data-chat-model-change-event="true"], [data-user-entry="user-2"]',
    ))
    expect(orderedNodes[0].dataset.chatModelChangeEvent).toBe('true')
    expect(orderedNodes[1].dataset.userEntry).toBe('user-2')
  })

  it('can render only a recent turn window for background chat surfaces', async () => {
    const renderUserMessageSpy = vi.fn((entry) => <div>{entry.text}</div>)
    const renderAgentItemSpy = vi.fn(renderAgentItem)

    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 5, 11, 18, 20)),
            userEntry('user-2', 1, Date.UTC(2026, 5, 11, 18, 21)),
            userEntry('user-3', 2, Date.UTC(2026, 5, 11, 18, 22)),
          ]}
          agentRunEntries={[
            assistantRun('run-1', 0),
            assistantRun('run-2', 1),
            assistantRun('run-3', 2),
          ]}
          renderUserMessage={renderUserMessageSpy}
          renderAgentItem={renderAgentItemSpy}
          visualStyle="inline-start"
          renderWindow={{ maxTurnGroups: 1 }}
          suppressEmptyState
        />,
      )
    })

    expect(container.textContent).toContain('2 older turns not mounted')
    expect(container.textContent).toContain('Prompt 2')
    expect(container.textContent).toContain('Reply 2')
    expect(container.textContent).not.toContain('Prompt 0')
    expect(container.textContent).not.toContain('Reply 0')
    expect(container.textContent).not.toContain('Prompt 1')
    expect(container.textContent).not.toContain('Reply 1')
    expect(renderUserMessageSpy).toHaveBeenCalledTimes(1)
    expect(renderUserMessageSpy.mock.calls[0][0].key).toBe('user-3')
    expect(renderAgentItemSpy).toHaveBeenCalledTimes(1)
    expect(renderAgentItemSpy.mock.calls[0][0].key).toBe('run-3-assistant')
  })

  it('restores suspended streaming rows without replaying fades, including unseen background arrivals', async () => {
    vi.useFakeTimers()
    const entries = [userEntry('user-1', 0, Date.UTC(2026, 8, 4, 15, 17))]
    const item = (segmentId: string): AgentEventItem => ({
      kind: 'assistant', key: segmentId, segmentId, runId: 'live-run', text: segmentId, isFinal: false,
    })
    const existing = item('Already visible')
    const hidden = item('Received while hidden')
    const fresh = item('New foreground text')
    const render = (visible: boolean, items: AgentEventItem[]) => (
      <ChatScrollableTranscript
        userMessageEntries={entries}
        agentRunEntries={[{ key: 'live-run', runId: 'live-run', turnIndex: 0, items }]}
        renderUserMessage={(entry) => <div>{entry.text}</div>}
        renderAgentItem={renderAgentItem}
        isStreaming={visible}
        visualStyle="inline-start"
        suspendAgentContent={visible ? undefined : { placeholderMinHeight: '9rem' }}
      />
    )

    await act(async () => root.render(render(true, [existing])))
    expect(container.textContent).toContain('Already visible')
    expect(container.querySelector('.agent-item-fade-in')).toBeNull()
    await act(async () => root.render(render(false, [existing])))
    expect(container.querySelector('[data-chat-suspended-agent-content="true"]')).not.toBeNull()
    expect(container.querySelector('[data-agent-event-kind]')).toBeNull()
    await act(async () => root.render(render(false, [existing, hidden])))
    expect(container.textContent).not.toContain('Received while hidden')
    await act(async () => root.render(render(true, [existing, hidden])))
    expect(container.textContent).toContain('Already visible')
    expect(container.textContent).toContain('Received while hidden')
    expect(container.querySelector('.agent-item-fade-in')).toBeNull()
    await act(async () => root.render(render(true, [existing, hidden, fresh])))
    const animations = container.querySelectorAll('.agent-item-fade-in')
    expect(animations).toHaveLength(1)
    expect(animations[0]?.textContent).toBe('New foreground text')
  })

  it('settles every projected row of an interleaved group received while suspended', async () => {
    const entries = [userEntry('user-1', 0, Date.UTC(2026, 8, 4, 15, 17))]
    const run: AgentRunEntry = {
      key: 'mixed', runId: 'mixed', turnIndex: 0,
      items: [{
        kind: 'interleaved-explore', key: 'mixed-group', runId: 'mixed', isActive: true,
        items: [
          { kind: 'tool', key: 'first-tool', callId: 'first-call', runId: 'mixed', label: 'First command', status: 'completed' },
          { kind: 'tool', key: 'second-tool', callId: 'second-call', runId: 'mixed', label: 'Second command', status: 'streaming' },
          { kind: 'thinking-segment', key: 'reasoning', text: 'Existing reasoning' },
        ],
      }],
    }
    const render = (visible: boolean) => (
      <ChatScrollableTranscript
        userMessageEntries={entries}
        agentRunEntries={[run]}
        renderUserMessage={(entry) => <div>{entry.text}</div>}
        renderAgentItem={(item) => <div>{item.kind === 'thinking' ? item.text : item.key}</div>}
        isStreaming={visible}
        visualStyle="inline-start"
        suspendAgentContent={visible ? undefined : { placeholderMinHeight: '9rem' }}
      />
    )
    await act(async () => root.render(render(false)))
    expect(container.querySelector('[data-agent-event-kind]')).toBeNull()
    await act(async () => root.render(render(true)))
    expect(container.querySelectorAll('[data-agent-event-kind]')).toHaveLength(2)
    expect(container.textContent).toContain('Existing reasoning')
    expect(container.querySelector('.agent-item-fade-in')).toBeNull()
  })

  it('can suspend agent bodies while keeping recent background turn structure mounted', async () => {
    const renderAgentItemSpy = vi.fn(renderAgentItem)

    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 5, 11, 18, 20)),
            userEntry('user-2', 1, Date.UTC(2026, 5, 11, 18, 21)),
            userEntry('user-3', 2, Date.UTC(2026, 5, 11, 18, 22)),
          ]}
          agentRunEntries={[
            assistantRun('run-1', 0),
            assistantRun('run-2', 1),
            assistantRun('run-3', 2),
          ]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderAgentItemSpy}
          visualStyle="inline-start"
          renderWindow={{ maxTurnGroups: 2 }}
          suspendAgentContent={{ placeholderMinHeight: '9rem' }}
          suppressEmptyState
        />,
      )
    })

    expect(container.textContent).toContain('1 older turns not mounted')
    expect(container.textContent).toContain('Prompt 1')
    expect(container.textContent).toContain('Prompt 2')
    expect(container.textContent).not.toContain('Reply 1')
    expect(container.textContent).not.toContain('Reply 2')
    expect(renderAgentItemSpy).not.toHaveBeenCalled()
    const placeholders = container.querySelectorAll<HTMLElement>('[data-chat-suspended-agent-content="true"]')
    expect(placeholders).toHaveLength(2)
    expect(placeholders[0]?.style.minHeight).toBe('67px')
  })

  it('contains measured historical non-sticky turn groups for offscreen layout and paint skipping', async () => {
    const restoreLayout = mockTurnGroupLayout({
      heightsByMessageKey: {
        'user-user-1': 240,
        'user-user-2': 120,
      },
    })

    try {
      await act(async () => {
        root.render(
          <ChatScrollableTranscript
            userMessageEntries={[
              userEntry('user-1', 0, Date.UTC(2026, 5, 11, 18, 20)),
              userEntry('user-2', 1, Date.UTC(2026, 5, 11, 18, 21)),
            ]}
            agentRunEntries={[
              assistantRun('run-1', 0),
              assistantRun('run-2', 1),
            ]}
            renderUserMessage={(entry) => <div>{entry.text}</div>}
            renderAgentItem={renderAgentItem}
            visualStyle="inline-start"
            suppressEmptyState
          />,
        )
      })
      await act(async () => {})
      await act(async () => {})

      const firstTurn = container.querySelector<HTMLElement>('[data-message-key="user-user-1"]')
      const lastTurn = container.querySelector<HTMLElement>('[data-message-key="user-user-2"]')

      expect(firstTurn?.dataset.chatTurnOffscreenContained).toBe('true')
      expect(firstTurn?.style.contentVisibility).toBe('auto')
      expect(firstTurn?.style.containIntrinsicSize).toContain('240px')
      expect(lastTurn?.dataset.chatTurnOffscreenContained).toBeUndefined()
      expect(lastTurn?.style.contentVisibility).toBe('')
    } finally {
      restoreLayout()
    }
  })

  it('keeps the measured height when the previous last turn becomes historical', async () => {
    const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get() {
        const element = this as HTMLElement
        return element.dataset.messageKey === 'user-user-2' ? 913 : 240
      },
    })
    try {
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
        const element = this as HTMLElement
        const height = element.dataset.messageKey === 'user-user-2' ? 913 : 240
        return {
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          right: 100,
          bottom: height,
          width: 100,
          height,
          toJSON: () => ({}),
        } as DOMRect
      })

      const renderTranscript = (turnCount: number) => {
        root.render(
          <ChatScrollableTranscript
            userMessageEntries={Array.from({ length: turnCount }, (_, index) =>
              userEntry(`user-${index + 1}`, index, Date.UTC(2026, 5, 11, 18, 20 + index)),
            )}
            agentRunEntries={Array.from({ length: turnCount }, (_, index) =>
              assistantRun(`run-${index + 1}`, index),
            )}
            renderUserMessage={(entry) => <div>{entry.text}</div>}
            renderAgentItem={renderAgentItem}
            visualStyle="inline-start"
            suppressEmptyState
          />,
        )
      }

      await act(async () => {
        renderTranscript(2)
      })
      await act(async () => {})

      const secondTurnBeforeAppend = container.querySelector<HTMLElement>('[data-message-key="user-user-2"]')
      expect(secondTurnBeforeAppend?.style.contentVisibility).toBe('')
      expect(secondTurnBeforeAppend?.offsetHeight).toBe(913)

      await act(async () => {
        renderTranscript(3)
      })

      const secondTurnAfterAppend = container.querySelector<HTMLElement>('[data-message-key="user-user-2"]')
      expect(secondTurnAfterAppend?.dataset.chatTurnOffscreenContained).toBe('true')
      expect(secondTurnAfterAppend?.style.contentVisibility).toBe('auto')
      expect(secondTurnAfterAppend?.style.containIntrinsicSize).toContain('913px')
    } finally {
      if (originalOffsetHeight) {
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight)
      }
    }
  })

  it('keeps measured layout height for turns hidden by a render window', async () => {
    const restoreLayout = mockTurnGroupLayout({
      heightsByMessageKey: {
        'user-user-1': 110,
        'user-user-2': 220,
        'user-user-3': 330,
        'user-user-4': 440,
      },
    })

    try {
      const renderTranscript = (windowed: boolean, turnCount = 4) => {
        root.render(
          <ChatScrollableTranscript
            userMessageEntries={Array.from({ length: turnCount }, (_, index) =>
              userEntry(`user-${index + 1}`, index, Date.UTC(2026, 5, 11, 18, 20 + index)),
            )}
            agentRunEntries={Array.from({ length: turnCount }, (_, index) =>
              assistantRun(`run-${index + 1}`, index),
            )}
            renderUserMessage={(entry) => <div>{entry.text}</div>}
            renderAgentItem={renderAgentItem}
            visualStyle="inline-start"
            suppressEmptyState
            renderWindow={windowed ? { maxTurnGroups: 2 } : undefined}
          />,
        )
      }

      await act(async () => {
        renderTranscript(false)
      })
      await act(async () => {})
      await act(async () => {})

      const scrollContainer = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')
      expect(scrollContainer).not.toBeNull()
      if (!scrollContainer) throw new Error('Expected chat scroll container to render')
      scrollContainer.scrollTop = 800
      await act(async () => {
        scrollContainer.dispatchEvent(new Event('scroll'))
      })

      await act(async () => {
        renderTranscript(true)
      })
      await act(async () => {})

      const renderWindow = container.querySelector<HTMLElement>('[data-chat-transcript-render-window="true"]')
      expect(renderWindow?.dataset.chatTranscriptHiddenTurnGroupCount).toBe('2')
      expect(renderWindow?.style.height).toBe('330px')
      expect(renderWindow?.dataset.chatTranscriptRenderWindowSpacerHeight).toBe('330')
    } finally {
      restoreLayout()
    }
  })

  it('virtualizes off-screen turns on the first render before they are measured', async () => {
    // Off-screen turns must get `content-visibility: auto` from the first render,
    // not only once a measured height exists. Gating containment on measurement
    // made a long chat lay out and paint every turn on first render (a large
    // scroll/first-paint cost), and — because contained turns are no longer
    // measured by the bootstrap pass — left `renderWindow`/suspend reserving the
    // fallback height and mis-placing the scroll anchor by thousands of px on
    // tab-switch restore. Real heights are recorded separately as turns pass the
    // viewport (the measurement IntersectionObserver), so immediate containment is
    // safe. No mocked layout here: offsetHeight is 0, so nothing is measured, and a
    // non-last turn must still be virtualized.
    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 5, 11, 18, 20)),
            userEntry('user-2', 1, Date.UTC(2026, 5, 11, 18, 21)),
            userEntry('user-3', 2, Date.UTC(2026, 5, 11, 18, 22)),
          ]}
          agentRunEntries={[
            assistantRun('run-1', 0),
            assistantRun('run-2', 1),
            assistantRun('run-3', 2),
          ]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderAgentItem}
          visualStyle="inline-start"
          suppressEmptyState
        />,
      )
    })
    await act(async () => {})

    const firstTurn = container.querySelector<HTMLElement>('[data-message-key="user-user-1"]')
    const lastTurn = container.querySelector<HTMLElement>('[data-message-key="user-user-3"]')
    expect(firstTurn?.dataset.chatTurnOffscreenContained).toBe('true')
    expect(firstTurn?.style.contentVisibility).toBe('auto')
    // The live last turn is never contained.
    expect(lastTurn?.dataset.chatTurnOffscreenContained).toBeUndefined()
    expect(lastTurn?.style.contentVisibility).toBe('')
  })

  it('mounts only the measured-height viewport window when turn virtualization is enabled', async () => {
    const onVisibleTurnIndexesChange = vi.fn()
    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={Array.from({ length: 50 }, (_, index) =>
            userEntry(`user-${index + 1}`, index, Date.UTC(2026, 5, 11, 18, 20 + index)),
          )}
          agentRunEntries={Array.from({ length: 50 }, (_, index) =>
            assistantRun(`run-${index + 1}`, index),
          )}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderAgentItem}
          visualStyle="inline-start"
          virtualizeTurnGroups={{ overscanPx: 200, onVisibleTurnIndexesChange }}
          suppressEmptyState
        />,
      )
    })

    const mountedRows = container.querySelectorAll<HTMLElement>('[data-chat-virtual-row="true"]')
    expect(mountedRows.length).toBeGreaterThan(0)
    expect(mountedRows.length).toBeLessThan(10)
    expect(onVisibleTurnIndexesChange).toHaveBeenCalled()
    const intent = onVisibleTurnIndexesChange.mock.calls.at(-1)?.[0] as {
      visibleTurnIndexes: number[]
      prefetchTurnIndexes: number[]
      direction: string
      isScrolling: boolean
    }
    const reportedTurnIndexes = intent.prefetchTurnIndexes
    const mountedTurnIndexes = Array.from(
      mountedRows,
      (row) => Number(row.textContent?.match(/Prompt (\d+)/)?.[1]),
    )
    expect(mountedTurnIndexes.every((turnIndex) => reportedTurnIndexes.includes(turnIndex))).toBe(true)
    expect(reportedTurnIndexes.length).toBeGreaterThanOrEqual(mountedTurnIndexes.length)
    expect(intent.visibleTurnIndexes.every((turnIndex) => reportedTurnIndexes.includes(turnIndex))).toBe(true)
    expect(intent.direction).toBe('idle')
    expect(intent.isScrolling).toBe(false)
    expect(container.querySelector('[data-chat-virtual-bottom-spacer="true"]')).not.toBeNull()
    for (const row of mountedRows) {
      const turn = row.querySelector<HTMLElement>('[data-chat-turn-group="true"]')
      expect(turn).not.toBeNull()
      expect(turn?.style.contentVisibility).toBe('')
      expect(row.textContent).toContain('Prompt')
      expect(row.textContent).toContain('Reply')
    }
  })

  it('reports active scroll intent separately from the settled projection window', async () => {
    const onVisibleTurnIndexesChange = vi.fn()
    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={Array.from({ length: 20 }, (_, index) =>
            userEntry(`user-${index}`, index, Date.UTC(2026, 5, 11, 18, 20 + index)),
          )}
          agentRunEntries={Array.from({ length: 20 }, (_, index) =>
            assistantRun(`run-${index}`, index),
          )}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderAgentItem}
          visualStyle="inline-start"
          virtualizeTurnGroups={{ onVisibleTurnIndexesChange }}
          suppressEmptyState
        />,
      )
    })

    const scrollContainer = container.querySelector<HTMLElement>(
      '[data-streaming-style-part="chat-scroll-container"]',
    )
    expect(scrollContainer).not.toBeNull()
    if (!scrollContainer) throw new Error('Expected chat scroll container to render')

    await act(async () => {
      scrollContainer.dispatchEvent(new WheelEvent('wheel', { deltaY: -240 }))
    })
    expect(onVisibleTurnIndexesChange.mock.calls.at(-1)?.[0]).toMatchObject({
      direction: 'up',
      isScrolling: true,
    })

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 140))
    })
    expect(onVisibleTurnIndexesChange.mock.calls.at(-1)?.[0]).toMatchObject({
      direction: 'idle',
      isScrolling: false,
    })
  })

  it.each([
    { initialHeight: undefined, nextHeight: 900, scrolling: true },
    { initialHeight: 900, nextHeight: 901, scrolling: true },
    { initialHeight: 900, nextHeight: 899, scrolling: true },
    { initialHeight: 900, nextHeight: 901, scrolling: false },
    { initialHeight: 900, nextHeight: 899, scrolling: false },
  ])('publishes measured row heights after active scrolling settles ($initialHeight -> $nextHeight, scrolling=$scrolling)', async ({ initialHeight, nextHeight, scrolling }) => {
    const resizeObservations: Array<{
      callback: ResizeObserverCallback
      element: Element
    }> = []
    const originalResizeObserver = globalThis.ResizeObserver
    class ControlledResizeObserver implements ResizeObserver {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(element: Element) {
        resizeObservations.push({ callback: this.callback, element })
      }
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = ControlledResizeObserver

    try {
      await act(async () => {
        root.render(
          <ChatScrollableTranscript
            userMessageEntries={Array.from({ length: 20 }, (_, index) =>
              userEntry(`user-${index}`, index, Date.UTC(2026, 5, 11, 18, 20 + index)),
            )}
            agentRunEntries={Array.from({ length: 20 }, (_, index) =>
              assistantRun(`run-${index}`, index),
            )}
            renderUserMessage={(entry) => <div>{entry.text}</div>}
            renderAgentItem={renderAgentItem}
            visualStyle="inline-start"
            virtualizeTurnGroups={{}}
            suppressEmptyState
          />,
        )
      })

      const scrollContainer = container.querySelector<HTMLElement>(
        '[data-streaming-style-part="chat-scroll-container"]',
      )
      const row = container.querySelector<HTMLElement>('[data-chat-virtual-row="true"]')
      expect(scrollContainer).not.toBeNull()
      expect(row).not.toBeNull()
      const rowObservation = resizeObservations.find(({ element }) => (
        element.matches('[data-chat-virtual-row-measurement="true"]')
      ))
      expect(rowObservation).toBeDefined()
      if (!scrollContainer || !row) throw new Error('Expected virtual transcript elements')
      if (initialHeight !== undefined) {
        await act(async () => {
          rowObservation?.callback(
            [testResizeObserverEntry(rowObservation.element, initialHeight)],
            {} as ResizeObserver,
          )
        })
      }
      const reservedHeightBeforeGesture = row.style.height

      await act(async () => {
        if (scrolling) scrollContainer.dispatchEvent(new WheelEvent('wheel', { deltaY: -240 }))
        rowObservation?.callback(
          [testResizeObserverEntry(rowObservation.element, nextHeight)],
          {} as ResizeObserver,
        )
      })
      if (scrolling) {
        expect(row.style.height).toBe(reservedHeightBeforeGesture)
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 140))
        })
      }
      expect(row.style.height).toBe(`${nextHeight}px`)
    } finally {
      globalThis.ResizeObserver = originalResizeObserver
    }
  })

  it('tracks the actual disclosure collapse height instead of clipping to the final height immediately', async () => {
    const originalResizeObserver = globalThis.ResizeObserver
    const resizeCallbacks = new Map<Element, ResizeObserverCallback>()
    class ControlledResizeObserver implements ResizeObserver {
      private observedElements = new Set<Element>()
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(element: Element) {
        this.observedElements.add(element)
        resizeCallbacks.set(element, this.callback)
      }
      unobserve(element: Element) {
        this.observedElements.delete(element)
        resizeCallbacks.delete(element)
      }
      disconnect() {
        for (const element of this.observedElements) resizeCallbacks.delete(element)
        this.observedElements.clear()
      }
    }
    globalThis.ResizeObserver = ControlledResizeObserver

    try {
      await act(async () => {
        root.render(
          <ChatScrollableTranscript
            userMessageEntries={[
              userEntry('user-0', 0, Date.UTC(2026, 5, 11, 18, 20)),
              {
                ...userEntry('steer-0', 0, Date.UTC(2026, 5, 11, 18, 21)),
                messageIndex: 1,
                text: 'Steer this work',
                delivery: 'steer',
              },
            ]}
            agentRunEntries={[steeringBoundaryRun('run-0', 0)]}
            renderUserMessage={(entry) => <div>{entry.text}</div>}
            renderAgentItem={renderAgentItem}
            visualStyle="inline-start"
            virtualizeTurnGroups={{}}
            suppressEmptyState
          />,
        )
      })

      const scrollContainer = container.querySelector<HTMLElement>(
        '[data-streaming-style-part="chat-scroll-container"]',
      )
      const row = container.querySelector<HTMLElement>('[data-chat-virtual-row="true"]')
      const measurement = row?.querySelector<HTMLElement>('[data-chat-virtual-row-measurement="true"]')
      const disclosureButton = row?.querySelector<HTMLButtonElement>(
        '[data-streaming-style-part="worked-disclosure-button"]',
      )
      expect(scrollContainer).not.toBeNull()
      expect(row).not.toBeNull()
      expect(measurement).not.toBeNull()
      expect(disclosureButton).not.toBeNull()
      if (!scrollContainer || !row || !measurement || !disclosureButton) {
        throw new Error('Expected virtual transcript disclosure elements')
      }

      await act(async () => {
        disclosureButton.click()
      })
      const disclosureBody = row.querySelector<HTMLElement>(
        '[data-streaming-style-part="worked-disclosure-body"]',
      )
      expect(disclosureBody).not.toBeNull()
      if (!disclosureBody) throw new Error('Expected expanded disclosure body')
      Object.defineProperty(measurement, 'offsetHeight', { configurable: true, value: 500 })
      Object.defineProperty(disclosureBody, 'offsetHeight', { configurable: true, value: 300 })

      await act(async () => {
        resizeCallbacks.get(measurement)?.(
          [{ target: measurement, borderBoxSize: [{ blockSize: 500 }] } as unknown as ResizeObserverEntry],
          {} as ResizeObserver,
        )
      })
      const expandedRowHeight = row.style.height
      expect(expandedRowHeight).toBe('500px')

      await act(async () => {
        scrollContainer.dispatchEvent(new WheelEvent('wheel', { deltaY: -240 }))
        disclosureButton.click()
      })

      expect(row.style.height).toBe(expandedRowHeight)

      await act(async () => {
        resizeCallbacks.get(measurement)?.(
          [{ target: measurement, borderBoxSize: [{ blockSize: 350 }] } as unknown as ResizeObserverEntry],
          {} as ResizeObserver,
        )
      })
      expect(row.style.height).toBe('350px')
    } finally {
      globalThis.ResizeObserver = originalResizeObserver
    }
  })

  it.each([
    { transition: 'manual collapse', collapsedHeight: 200, initiallyActive: false },
    { transition: 'one-pixel decrease', collapsedHeight: 499, initiallyActive: false },
    { transition: 'one-pixel increase', collapsedHeight: 501, initiallyActive: false },
    { transition: 'unchanged measurement', collapsedHeight: 500, initiallyActive: false },
    { transition: 'turn completion', collapsedHeight: 200, initiallyActive: true },
  ])('keeps the authoritative height after $transition and scroll settlement', async ({ collapsedHeight, initiallyActive }) => {
    vi.useFakeTimers()
    const originalResizeObserver = globalThis.ResizeObserver
    const resizeCallbacks = new Map<Element, ResizeObserverCallback>()
    class ControlledResizeObserver implements ResizeObserver {
      private observedElements = new Set<Element>()
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(element: Element) {
        this.observedElements.add(element)
        resizeCallbacks.set(element, this.callback)
      }
      unobserve(element: Element) {
        this.observedElements.delete(element)
        resizeCallbacks.delete(element)
      }
      disconnect() {
        for (const element of this.observedElements) resizeCallbacks.delete(element)
        this.observedElements.clear()
      }
    }
    globalThis.ResizeObserver = ControlledResizeObserver

    try {
      const userMessageEntries = [userEntry('user-0', 0, Date.UTC(2026, 5, 11, 18, 20))]
      const agentRunEntries = [steeringBoundaryRun('run-0', 0)]
      const renderTranscript = (isStreaming: boolean) => root.render(
        <ChatScrollableTranscript
          userMessageEntries={userMessageEntries}
          agentRunEntries={agentRunEntries}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderAgentItem}
          visualStyle="inline-start"
          virtualizeTurnGroups={{}}
          isStreaming={isStreaming}
          suppressEmptyState
        />,
      )
      await act(async () => { renderTranscript(initiallyActive) })
      const scrollContainer = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')
      const row = container.querySelector<HTMLElement>('[data-chat-virtual-row="true"]')
      const measurement = row?.querySelector<HTMLElement>('[data-chat-virtual-row-measurement="true"]')
      const disclosureButton = row?.querySelector<HTMLButtonElement>('[data-streaming-style-part="worked-disclosure-button"]')
      if (!scrollContainer || !row || !measurement || (!initiallyActive && !disclosureButton)) {
        throw new Error('Expected virtual transcript disclosure elements')
      }
      const reportHeight = (height: number) => {
        Object.defineProperty(measurement, 'offsetHeight', { configurable: true, value: height })
        resizeCallbacks.get(measurement)?.(
          [testResizeObserverEntry(measurement, height)],
          {} as ResizeObserver,
        )
      }

      if (!initiallyActive) {
        await act(async () => { disclosureButton?.click() })
      }
      await act(async () => { reportHeight(500) })
      await act(async () => { vi.advanceTimersByTime(700) })
      expect(row.style.height).toBe('500px')

      await act(async () => {
        scrollContainer.dispatchEvent(new WheelEvent('wheel', { deltaY: -240 }))
        reportHeight(900)
      })
      expect(row.style.height).toBe('500px')

      if (initiallyActive) {
        let frames: FrameRequestCallback[] = []
        const frameSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
          frames.push(callback)
          return frames.length
        })
        try {
          await act(async () => { renderTranscript(false) })
          for (let frameIndex = 0; frameIndex < 2; frameIndex += 1) {
            await act(async () => {
              const currentFrames = frames
              frames = []
              currentFrames.forEach((callback) => callback(frameIndex * 16))
            })
          }
        } finally {
          frameSpy.mockRestore()
        }
      } else {
        await act(async () => { disclosureButton?.click() })
      }
      await act(async () => { reportHeight(collapsedHeight) })
      expect(row.querySelector('[data-streaming-style-part="worked-disclosure-button"]')?.getAttribute('aria-expanded')).toBe('false')
      expect(row.style.height).toBe(`${collapsedHeight}px`)

      await act(async () => { vi.advanceTimersByTime(140) })
      expect(row.style.height).toBe(`${collapsedHeight}px`)
      await act(async () => { vi.advanceTimersByTime(1_000) })
      expect(row.style.height).toBe(`${collapsedHeight}px`)
    } finally {
      globalThis.ResizeObserver = originalResizeObserver
      vi.useRealTimers()
    }
  })

  it('remounts culled sibling work items for the full nested disclosure transition', async () => {
    vi.useFakeTimers()
    const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get: () => 100,
    })

    const intersectionObservers: SelectiveIntersectionObserver[] = []
    class SelectiveIntersectionObserver implements IntersectionObserver {
      readonly root = null
      readonly rootMargin = '1200px 0px 1200px 0px'
      readonly thresholds = [0]
      private disconnected = false
      private element: Element | null = null
      constructor(private readonly callback: IntersectionObserverCallback) {
        intersectionObservers.push(this)
      }
      observe(element: Element) {
        this.element = element
      }
      flush() {
        if (this.disconnected || !this.element) return
        this.callback(
          [{
            target: this.element,
            isIntersecting: this.element.getAttribute('data-chat-agent-item-key') !== 'second-work',
          } as IntersectionObserverEntry],
          this,
        )
      }
      get itemKey() {
        return this.element?.getAttribute('data-chat-agent-item-key') ?? null
      }
      get isActive() {
        return !this.disconnected && this.element !== null
      }
      unobserve(element: Element) {
        if (this.element === element) this.element = null
      }
      disconnect() {
        this.disconnected = true
      }
      takeRecords(): IntersectionObserverEntry[] {
        return []
      }
    }
    ;(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver =
      SelectiveIntersectionObserver

    const commandWorkItem = (key: string, commands: string[]): AgentEventItem => ({
      kind: 'interleaved-explore',
      key,
      runId: 'run-disclosures',
      isActive: false,
      items: commands.map((command, index) => ({
        kind: 'tool',
        key: `${key}-tool-${index}`,
        runId: 'run-disclosures',
        callId: `${key}-call-${index}`,
        label: `Ran ${command}`,
        status: 'completed',
        toolName: 'CodexCommandExec',
        tool: {
          kind: 'terminal',
          protocol: 'bash',
          isExploreLike: true,
          command,
        },
        payload: {
          args: { command },
          result: { success: { stdout: `${command} output` } },
        },
      })),
    })
    const run: AgentRunEntry = {
      key: 'run-disclosures',
      turnIndex: 0,
      runId: 'run-disclosures',
      items: [
        commandWorkItem('first-work', ['printf first', 'printf nested']),
        commandWorkItem('second-work', ['printf sibling']),
        {
          kind: 'error',
          key: 'run-disclosures-error',
          runId: 'run-disclosures',
          message: 'Command failed',
        },
        {
          kind: 'assistant',
          key: 'run-disclosures-assistant',
          runId: 'run-disclosures',
          segmentId: 'run-disclosures-segment',
          text: 'Done',
          isFinal: true,
        },
      ],
    }

    try {
      await act(async () => {
        root.render(
          <ChatScrollableTranscript
            userMessageEntries={[userEntry('user-disclosures', 0, Date.UTC(2026, 5, 11, 18, 20))]}
            agentRunEntries={[run]}
            renderUserMessage={(entry) => <div>{entry.text}</div>}
            renderAgentItem={(item) => item.kind === 'interleaved-explore' ? (
              <SharedInterleavedExploreView item={item} isStreaming={false} renderTool={() => null} />
            ) : item.kind === 'assistant' ? <p>{item.text}</p> : null}
            visualStyle="inline-start"
            virtualizeTurnGroups={{}}
            suppressEmptyState
          />,
        )
      })

      await act(async () => {
        vi.advanceTimersByTime(651)
      })
      await act(async () => {})
      expect(
        container.querySelector('[data-chat-virtual-row="true"]')?.getAttribute('data-chat-virtual-row-culling-suspended'),
      ).toBeNull()
      expect(
        Array.from(container.querySelectorAll('[data-chat-agent-item-key]')).map((element) => (
          element.getAttribute('data-chat-agent-item-key')
        )),
      ).toEqual(expect.arrayContaining(['first-work', 'second-work']))
      await act(async () => {
        intersectionObservers.forEach((observer) => observer.flush())
      })

      expect(
        intersectionObservers.filter((observer) => observer.isActive).map((observer) => observer.itemKey),
      ).toContain('second-work')
      expect(container.querySelectorAll('[data-chat-agent-item-culled="true"]')).toHaveLength(1)
      expect(
        container.querySelector('[data-chat-agent-item-key="second-work"] [data-streaming-style-part="interleaved-button"]'),
      ).toBeNull()

      const firstSummary = container.querySelector<HTMLButtonElement>(
        '[data-streaming-style-part="interleaved-button"]',
      )
      await act(async () => {
        firstSummary?.click()
      })

      expect(container.querySelector('[data-chat-agent-item-culled="true"]')).toBeNull()
      expect(
        container.querySelector('[data-chat-agent-item-key="second-work"] [data-streaming-style-part="interleaved-button"]'),
      ).not.toBeNull()

      await act(async () => {
        vi.advanceTimersByTime(651)
      })
      await act(async () => {
        intersectionObservers.forEach((observer) => observer.flush())
      })
      expect(container.querySelectorAll('[data-chat-agent-item-culled="true"]')).toHaveLength(1)

      const nestedCommand = container.querySelector<HTMLButtonElement>(
        '[data-streaming-style-part="interleaved-command-title"]',
      )
      expect(nestedCommand).not.toBeNull()
      await act(async () => {
        nestedCommand?.click()
      })

      expect(container.querySelector('[data-chat-agent-item-culled="true"]')).toBeNull()
      expect(
        container.querySelector('[data-chat-agent-item-key="second-work"] [data-streaming-style-part="interleaved-button"]'),
      ).not.toBeNull()

      await act(async () => {
        vi.advanceTimersByTime(651)
      })
      await act(async () => {
        intersectionObservers.forEach((observer) => observer.flush())
      })
      expect(container.querySelectorAll('[data-chat-agent-item-culled="true"]')).toHaveLength(1)
    } finally {
      restorePropertyDescriptor(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight)
      vi.useRealTimers()
    }
  })

  it('keeps a final response mounted on the first frame of a virtual row', async () => {
    class OffscreenIntersectionObserver {
      private disconnected = false
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(element: Element) {
        queueMicrotask(() => {
          if (this.disconnected) return
          this.callback(
            [{ target: element, isIntersecting: false } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          )
        })
      }
      unobserve() {}
      disconnect() {
        this.disconnected = true
      }
      takeRecords(): IntersectionObserverEntry[] {
        return []
      }
    }
    ;(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver =
      OffscreenIntersectionObserver
    const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get: () => 100,
    })

    try {
      await act(async () => {
        root.render(
          <ChatScrollableTranscript
            userMessageEntries={[userEntry('user-1', 0, Date.UTC(2026, 5, 11, 18, 20))]}
            agentRunEntries={[assistantRun('run-1', 0)]}
            renderUserMessage={(entry) => <div>{entry.text}</div>}
            renderAgentItem={renderAgentItem}
            visualStyle="inline-start"
            virtualizeTurnGroups={{ overscanPx: 200 }}
            suppressEmptyState
          />,
        )
      })
      await act(async () => {})

      expect(container.textContent).toContain('Reply 0')
      expect(container.querySelector('[data-chat-agent-item-culled="true"]')).toBeNull()
    } finally {
      restorePropertyDescriptor(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight)
    }
  })

  it('orders sparse turns and attaches continuations to the last message of their parent turn', async () => {
    const users = [
      userEntry('later', 24, 3),
      { ...userEntry('parent', 3, 2), messageIndex: 1 },
      { ...userEntry('earlier', 3, 1), messageIndex: 0 },
    ]
    const runs: AgentRunEntry[] = [
      { ...assistantRun('continued', 17), origin: 'agent', parentTurnIndex: 3 },
      assistantRun('first', 3),
      assistantRun('second', 3),
      assistantRun('later', 24),
    ]
    await act(async () => {
      root.render(<ChatScrollableTranscript
        userMessageEntries={users}
        agentRunEntries={runs}
        renderUserMessage={user => <p>{user.key}</p>}
        renderAgentItem={item => <p data-reply={item.key} />}
        containOffscreenTurnGroups={false}
      />)
    })
    const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-chat-turn-group]'))
    expect(rows.map(row => row.dataset.messageKey)).toEqual(['user-earlier', 'user-parent', 'user-later'])
    expect(rows.map(row => Array.from(row.querySelectorAll<HTMLElement>('[data-reply]'), reply => reply.dataset.reply)))
      .toEqual([[], ['first-assistant', 'second-assistant', 'continued-assistant'], ['later-assistant']])
    expect(runs[0].turnIndex).toBe(17)
    expect(users[0].key).toBe('later')
  })

  it('preserves the live in-row offset when history resolves before the passive scroll listener', async () => {
    const restoreLayout = mockTurnGroupLayout({
      heightsByMessageKey: {},
      scrollHeight: 10_000,
      clientHeight: 400,
    })

    try {
      const renderTranscript = (loadedTurns: number) => {
        root.render(
          <ChatScrollableTranscript
            userMessageEntries={Array.from({ length: 6 }, (_, index) =>
              userEntry(`user-${index + 1}`, index, Date.UTC(2026, 5, 11, 18, 20 + index)),
            ).slice(-loadedTurns)}
            agentRunEntries={Array.from({ length: 6 }, (_, index) =>
              assistantRun(`run-${index + 1}`, index),
            ).slice(-loadedTurns)}
            renderUserMessage={(entry) => <div>{entry.text}</div>}
            renderAgentItem={renderAgentItem}
            visualStyle="inline-start"
            virtualizeTurnGroups={{ overscanPx: 0 }}
            suppressEmptyState
          />,
        )
      }

      await act(async () => {
        renderTranscript(3)
      })

      const scrollContainer = container.querySelector<HTMLElement>(
        '[data-streaming-style-part="chat-scroll-container"]',
      )
      expect(scrollContainer).not.toBeNull()
      if (!scrollContainer) throw new Error('Expected chat scroll container to render')

      // Establish a non-following viewport, then prepend one equal-height turn.
      scrollContainer.scrollTop = 100
      await act(async () => {
        scrollContainer.dispatchEvent(new Event('scroll'))
      })
      await act(async () => {
        renderTranscript(4)
      })
      const firstPrependScrollTop = scrollContainer.scrollTop
      const prependedTurnHeight = firstPrependScrollTop - 100
      expect(prependedTurnHeight).toBeGreaterThan(0)

      // Model the browser applying another wheel delta immediately before the
      // next history page commits. No scroll event has reached React yet.
      const liveScrollTop = firstPrependScrollTop + 25
      scrollContainer.scrollTop = liveScrollTop
      await act(async () => {
        renderTranscript(5)
      })

      expect(scrollContainer.scrollTop).toBeCloseTo(
        liveScrollTop + prependedTurnHeight,
        5,
      )

      // The browser shortens the scroll range before layout effects run.
      // Keep the last observed in-row position when the DOM clamps to the new end.
      const beforeShrink = scrollContainer.scrollTop
      const clamped = beforeShrink - prependedTurnHeight + 25
      Object.defineProperty(scrollContainer, 'scrollHeight', { configurable: true, value: clamped + 400 })
      scrollContainer.scrollTop = clamped
      await act(async () => renderTranscript(4))
      expect(scrollContainer.scrollTop).toBeCloseTo(beforeShrink - prependedTurnHeight, 5)
    } finally {
      restoreLayout()
    }
  })

  it('keeps the saved anchor turn mounted when a background render window opens', async () => {
    const restoreLayout = mockTurnGroupLayout({
      heightsByMessageKey: {
        'user-user-1': 100,
        'user-user-2': 100,
        'user-user-3': 100,
        'user-user-4': 100,
        'user-user-5': 100,
      },
      offsetsByMessageKey: {
        'user-user-1': 0,
        'user-user-2': 100,
        'user-user-3': 200,
        'user-user-4': 300,
        'user-user-5': 400,
      },
      scrollHeight: 500,
      clientHeight: 300,
    })

    try {
      const renderTranscript = (windowed: boolean) => {
        root.render(
          <ChatScrollableTranscript
            userMessageEntries={Array.from({ length: 5 }, (_, index) =>
              userEntry(`user-${index + 1}`, index, Date.UTC(2026, 5, 11, 18, 20 + index)),
            )}
            agentRunEntries={Array.from({ length: 5 }, (_, index) =>
              assistantRun(`run-${index + 1}`, index),
            )}
            renderUserMessage={(entry) => <div>{entry.text}</div>}
            renderAgentItem={renderAgentItem}
            visualStyle="inline-start"
            suppressEmptyState
            renderWindow={windowed ? { maxTurnGroups: 2 } : undefined}
          />,
        )
      }

      await act(async () => {
        renderTranscript(false)
      })
      await act(async () => {})

      const scrollContainer = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')
      expect(scrollContainer).not.toBeNull()
      if (!scrollContainer) throw new Error('Expected chat scroll container to render')

      scrollContainer.scrollTop = 120
      await act(async () => {
        scrollContainer.dispatchEvent(new Event('scroll'))
      })

      await act(async () => {
        renderTranscript(true)
      })

      const renderWindow = container.querySelector<HTMLElement>('[data-chat-transcript-render-window="true"]')
      expect(renderWindow?.dataset.chatTranscriptHiddenTurnGroupCount).toBe('1')
      expect(renderWindow?.style.height).toBe('100px')
      expect(container.querySelector('[data-message-key="user-user-1"]')).toBeNull()
      expect(container.querySelector('[data-message-key="user-user-2"]')).not.toBeNull()
      expect(container.querySelector('[data-message-key="user-user-5"]')).not.toBeNull()
    } finally {
      restoreLayout()
    }
  })

  it('captures the visible anchor before opening a background render window', async () => {
    const restoreLayout = mockTurnGroupLayout({
      heightsByMessageKey: {
        'user-user-1': 100,
        'user-user-2': 100,
        'user-user-3': 100,
        'user-user-4': 100,
        'user-user-5': 100,
      },
      offsetsByMessageKey: {
        'user-user-1': 0,
        'user-user-2': 100,
        'user-user-3': 200,
        'user-user-4': 300,
        'user-user-5': 400,
      },
      scrollHeight: 500,
      clientHeight: 300,
    })

    try {
      const renderTranscript = (windowed: boolean) => {
        root.render(
          <ChatScrollableTranscript
            userMessageEntries={Array.from({ length: 5 }, (_, index) =>
              userEntry(`user-${index + 1}`, index, Date.UTC(2026, 5, 11, 18, 20 + index)),
            )}
            agentRunEntries={Array.from({ length: 5 }, (_, index) =>
              assistantRun(`run-${index + 1}`, index),
            )}
            renderUserMessage={(entry) => <div>{entry.text}</div>}
            renderAgentItem={renderAgentItem}
            visualStyle="inline-start"
            suppressEmptyState
            renderWindow={windowed ? { maxTurnGroups: 2 } : undefined}
          />,
        )
      }

      await act(async () => {
        renderTranscript(false)
      })
      await act(async () => {})

      const scrollContainer = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')
      expect(scrollContainer).not.toBeNull()
      if (!scrollContainer) throw new Error('Expected chat scroll container to render')

      scrollContainer.scrollTop = 120

      await act(async () => {
        renderTranscript(true)
      })

      const renderWindow = container.querySelector<HTMLElement>('[data-chat-transcript-render-window="true"]')
      expect(renderWindow?.dataset.chatTranscriptHiddenTurnGroupCount).toBe('1')
      expect(container.querySelector('[data-message-key="user-user-2"]')).not.toBeNull()
    } finally {
      restoreLayout()
    }
  })

  it('restores the visible turn anchor after a render window expands', async () => {
    const restoreLayout = mockTurnGroupLayout({
      heightsByMessageKey: {
        'user-user-1': 100,
        'user-user-2': 100,
        'user-user-3': 100,
        'user-user-4': 100,
        'user-user-5': 100,
      },
      offsetsByMessageKey: {
        'user-user-1': 0,
        'user-user-2': 100,
        'user-user-3': 200,
        'user-user-4': 300,
        'user-user-5': 400,
      },
      scrollHeight: 500,
      clientHeight: 300,
    })

    try {
      const renderTranscript = (windowed: boolean) => {
        root.render(
          <ChatScrollableTranscript
            userMessageEntries={Array.from({ length: 5 }, (_, index) =>
              userEntry(`user-${index + 1}`, index, Date.UTC(2026, 5, 11, 18, 20 + index)),
            )}
            agentRunEntries={Array.from({ length: 5 }, (_, index) =>
              assistantRun(`run-${index + 1}`, index),
            )}
            renderUserMessage={(entry) => <div>{entry.text}</div>}
            renderAgentItem={renderAgentItem}
            visualStyle="inline-start"
            suppressEmptyState
            renderWindow={windowed ? { maxTurnGroups: 2 } : undefined}
          />,
        )
      }

      await act(async () => {
        renderTranscript(false)
      })
      await act(async () => {})

      const scrollContainer = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')
      expect(scrollContainer).not.toBeNull()
      if (!scrollContainer) throw new Error('Expected chat scroll container to render')
      scrollContainer.scrollTop = 120
      await act(async () => {
        scrollContainer.dispatchEvent(new Event('scroll'))
      })

      await act(async () => {
        renderTranscript(true)
      })
      scrollContainer.scrollTop = 0

      await act(async () => {
        renderTranscript(false)
      })

      expect(scrollContainer.scrollTop).toBe(120)
    } finally {
      restoreLayout()
    }
  })

  it('restores scroll inside a tall anchored turn after a render window expands', async () => {
    const restoreLayout = mockTurnGroupLayout({
      heightsByMessageKey: {
        'user-user-1': 1600,
        'user-user-2': 160,
        'user-user-3': 160,
      },
      offsetsByMessageKey: {
        'user-user-1': 0,
        'user-user-2': 1600,
        'user-user-3': 1760,
      },
      scrollHeight: 1920,
      clientHeight: 500,
    })

    try {
      const renderTranscript = (windowed: boolean) => {
        root.render(
          <ChatScrollableTranscript
            userMessageEntries={Array.from({ length: 3 }, (_, index) =>
              userEntry(`user-${index + 1}`, index, Date.UTC(2026, 5, 11, 18, 20 + index)),
            )}
            agentRunEntries={Array.from({ length: 3 }, (_, index) =>
              assistantRun(`run-${index + 1}`, index),
            )}
            renderUserMessage={(entry) => <div>{entry.text}</div>}
            renderAgentItem={renderAgentItem}
            visualStyle="inline-start"
            suppressEmptyState
            renderWindow={windowed ? { maxTurnGroups: 2 } : undefined}
          />,
        )
      }

      await act(async () => {
        renderTranscript(false)
      })
      await act(async () => {})

      const scrollContainer = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')
      expect(scrollContainer).not.toBeNull()
      if (!scrollContainer) throw new Error('Expected chat scroll container to render')

      scrollContainer.scrollTop = 700
      await act(async () => {
        scrollContainer.dispatchEvent(new Event('scroll'))
      })

      await act(async () => {
        renderTranscript(true)
      })
      scrollContainer.scrollTop = 0

      await act(async () => {
        renderTranscript(false)
      })

      expect(scrollContainer.scrollTop).toBe(700)
    } finally {
      restoreLayout()
    }
  })

  it('reserves measured turn height when background agent bodies suspend so the transcript cannot collapse', async () => {
    // In the real browser, `suspendAgentContent` replaces each agent body with a
    // tiny placeholder. For on-screen turns `content-visibility: auto` does NOT
    // reserve height, so the transcript collapses, `scrollTop` is clamped, and the
    // saved scroll anchor is corrupted (you teleport to the bottom/top on the next
    // tab switch). The fix reserves each turn's measured height with a real
    // `min-height` so suspending is height-stable. This test pins that contract:
    // suspended turns stay mounted as placeholders yet keep their measured height.
    const restoreLayout = mockTurnGroupLayout({
      heightsByMessageKey: {
        'user-user-1': 100,
        'user-user-2': 100,
        'user-user-3': 100,
        'user-user-4': 100,
        'user-user-5': 100,
      },
      offsetsByMessageKey: {
        'user-user-1': 0,
        'user-user-2': 100,
        'user-user-3': 200,
        'user-user-4': 300,
        'user-user-5': 400,
      },
      scrollHeight: 500,
      clientHeight: 300,
    })

    try {
      const renderTranscript = (visible: boolean) => {
        root.render(
          <ChatScrollableTranscript
            userMessageEntries={Array.from({ length: 5 }, (_, index) =>
              userEntry(`user-${index + 1}`, index, Date.UTC(2026, 5, 11, 18, 20 + index)),
            )}
            agentRunEntries={Array.from({ length: 5 }, (_, index) =>
              assistantRun(`run-${index + 1}`, index),
            )}
            renderUserMessage={(entry) => <div>{entry.text}</div>}
            renderAgentItem={renderAgentItem}
            visualStyle="inline-start"
            suppressEmptyState
            renderWindow={visible ? undefined : { maxTurnGroups: 2 }}
            suspendAgentContent={visible ? undefined : { placeholderMinHeight: '9rem' }}
          />,
        )
      }

      await act(async () => {
        renderTranscript(true)
      })
      // Flush the layout-effect measurement so each turn's real height is recorded.
      await act(async () => {})
      await act(async () => {})

      await act(async () => {
        renderTranscript(false)
      })

      // Bodies are genuinely suspended (placeholders, not real agent content)...
      const placeholders = container.querySelectorAll<HTMLElement>('[data-chat-suspended-agent-content="true"]')
      expect(placeholders.length).toBeGreaterThan(0)

      // ...but every mounted suspended turn reserves its measured height, so the
      // turn group cannot collapse beneath the placeholder.
      for (const key of ['user-user-4', 'user-user-5']) {
        const turn = container.querySelector<HTMLElement>(`[data-message-key="${key}"]`)
        expect(turn).not.toBeNull()
        expect(Number.parseInt(turn?.style.minHeight ?? '', 10)).toBeGreaterThanOrEqual(100)
      }
    } finally {
      restoreLayout()
    }
  })

  it('provides turn copy history lazily to user messages', async () => {
    const copyGetters: Array<(() => string | undefined) | undefined> = []
    const renderUserMessageSpy = vi.fn((entry, args) => {
      copyGetters.push(args.getCopyText)
      return <div>{entry.text}</div>
    })

    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 5, 11, 18, 20)),
          ]}
          agentRunEntries={[
            assistantRun('run-1', 0),
          ]}
          renderUserMessage={renderUserMessageSpy}
          renderAgentItem={renderAgentItem}
          visualStyle="inline-start"
          suppressEmptyState
        />,
      )
    })

    expect(renderUserMessageSpy).toHaveBeenCalledTimes(1)
    expect(renderUserMessageSpy.mock.calls[0][1].copyText).toBeUndefined()
    expect(copyGetters[0]).toBeTypeOf('function')
    expect(copyGetters[0]?.()).toContain('Reply 0')
  })

  it('keeps a visible historical reply mounted through appends and restores it after suspension', async () => {
    const users = Array.from({ length: 4 }, (_, i) => userEntry('user-' + i, i, Date.UTC(2026, 5, 11, 18, i)))
    const runs = users.map((_, i) => assistantRun('run-' + i, i))
    const render = async (count: number, hidden = false) => {
      await act(async () => {
        root.render(
          <ChatScrollableTranscript
            userMessageEntries={users.slice(0, count)}
            agentRunEntries={runs.slice(0, count)}
            renderUserMessage={(entry) => <div>{entry.text}</div>}
            renderAgentItem={renderAgentItem}
            visualStyle="inline-start"
            suppressEmptyState
            scrollToBottomOnMount
            virtualizeTurnGroups={hidden ? undefined : { overscanPx: 2000 }}
            renderWindow={hidden ? { maxTurnGroups: 1 } : undefined}
            suspendAgentContent={hidden ? { placeholderMinHeight: '9rem' } : undefined}
          />,
        )
      })
    }
    const rows = () => container.querySelectorAll('[data-chat-virtual-row="true"]')
    await render(3)
    const first = rows()[0]
    expect(first?.textContent).toContain('Reply 0')
    await render(4)
    expect(rows()).toHaveLength(4)
    expect(rows()[0]).toBe(first)
    expect(rows()[3]?.textContent).toContain('Reply 3')
    await render(4, true)
    expect(container.querySelectorAll('[data-chat-suspended-agent-content="true"]')).toHaveLength(1)
    await render(4)
    expect(rows()).toHaveLength(4)
    for (let i = 0; i < 4; i++) expect(rows()[i]?.textContent).toContain('Reply ' + i)
  })

  it('defers rendering completed work item bodies until their disclosure opens', async () => {
    const renderedKinds: string[] = []
    const renderAgentItemSpy = vi.fn((item: AgentEventItem) => {
      renderedKinds.push(item.kind)
      if (item.kind === 'assistant') return <p>{item.text}</p>
      return <div data-work-item-rendered="true">Deferred work rendered</div>
    })

    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 5, 11, 18, 25)),
          ]}
          agentRunEntries={[
            assistantRunWithPiEditDetails('run-1', 0),
          ]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderAgentItemSpy}
          visualStyle="inline-start"
          suppressEmptyState
        />,
      )
    })

    expect(renderedKinds).toEqual(['assistant'])
    expect(container.textContent).toContain('Worked')
    expect(container.textContent).not.toContain('Deferred work rendered')

    const disclosureButton = container.querySelector<HTMLButtonElement>(
      '[data-streaming-style-part="worked-disclosure-button"]',
    )
    expect(disclosureButton).not.toBeNull()

    await act(async () => {
      disclosureButton?.click()
    })

    expect(renderedKinds).toContain('interleaved-explore')
    expect(container.textContent).toContain('Deferred work rendered')
  })

  it('keeps the active work duration from stepping backward when the turn completes', async () => {
    vi.useFakeTimers()
    const startedAtMs = Date.UTC(2026, 5, 22, 21, 20)
    const completedAtMs = startedAtMs + 3200
    vi.setSystemTime(completedAtMs)
    const renderWorkItem = (item: AgentEventItem): React.ReactNode => (
      item.kind === 'assistant' ? <p>{item.text}</p> : <div data-work-item="true">{item.kind}</div>
    )

    const renderTranscript = (isStreaming: boolean) => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 5, 22, 21, 19)),
          ]}
          agentRunEntries={[
            timedInterleavedWorkRun('run-1', 0, startedAtMs, isStreaming ? undefined : completedAtMs),
          ]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderWorkItem}
          visualStyle="inline-start"
          isStreaming={isStreaming}
          suppressEmptyState
        />,
      )
    }

    await act(async () => {
      renderTranscript(true)
    })

    expect(container.textContent).toContain('Working for 3s')
    expect(container.textContent).not.toContain('Working for 4s')

    await act(async () => {
      renderTranscript(false)
    })

    expect(container.textContent).toContain('Worked for 3s')
  })

  it('reports hour-long active and completed work in hours', async () => {
    vi.useFakeTimers()
    const startedAtMs = Date.UTC(2026, 5, 22, 20)
    const completedAtMs = startedAtMs + (60 * 60 + 16) * 1000
    vi.setSystemTime(completedAtMs)
    const renderWorkItem = (item: AgentEventItem): React.ReactNode => (
      item.kind === 'assistant' ? <p>{item.text}</p> : <div data-work-item="true">{item.kind}</div>
    )

    const renderTranscript = (isStreaming: boolean) => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, startedAtMs - 60_000),
          ]}
          agentRunEntries={[
            timedInterleavedWorkRun('run-1', 0, startedAtMs, isStreaming ? undefined : completedAtMs),
          ]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderWorkItem}
          visualStyle="inline-start"
          isStreaming={isStreaming}
          suppressEmptyState
        />,
      )
    }

    await act(async () => {
      renderTranscript(true)
    })

    expect(container.textContent).toContain('Working for 1h 16s')
    expect(container.textContent).not.toContain('Working for 60m 16s')

    await act(async () => {
      renderTranscript(false)
    })

    expect(container.textContent).toContain('Worked for 1h 16s')
  })

  it('renders compaction dividers with the model change divider chrome', async () => {
    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 5, 11, 18, 20)),
          ]}
          agentRunEntries={[
            compactionRun('run-1', 0),
          ]}
          renderUserMessage={(entry) => <div data-user-entry={entry.key}>{entry.text}</div>}
          renderAgentItem={renderAgentItem}
          visualStyle="inline-start"
          suppressEmptyState
        />,
      )
    })

    const divider = container.querySelector<HTMLElement>('[data-streaming-style-part="context-compaction-divider"]')
    expect(divider).not.toBeNull()
    expect(divider?.textContent).toContain('Context automatically compacted.')
    expect(divider?.className).toContain('gap-3')
    expect(divider?.className).toContain('text-[13px]')
    expect(divider?.querySelectorAll('svg')).toHaveLength(1)

    const shell = divider?.parentElement
    expect(shell?.className).toContain('py-4')
  })

  it('hides zero-change counts in the summary and individual rows while retaining one-sided counts', async () => {
    const run = assistantRunWithPiEditFileList('run-1', 0, 2)
    const image = { path: 'overview.png', additions: 0, deletions: 0 }
    const onReviewFileChanges = vi.fn()
    await act(async () => root.render(
      <FileChangesSummaryCard run={run} files={[image]} onReviewFileChanges={onReviewFileChanges} />,
    ))

    expect(container.textContent).toContain('Edited 1 file')
    expect(container.textContent).toContain(image.path)
    expect(container.querySelector('.chat-diff-stat-values')).toBeNull()

    const text = { path: 'notes.md', additions: 2, deletions: 0 }
    await act(async () => root.render(
      <FileChangesSummaryCard run={run} files={[image, text]} onReviewFileChanges={onReviewFileChanges} />,
    ))

    expect(container.querySelector('[aria-label="Review changes in overview.png"]')?.textContent).toBe(image.path)
    expect(Array.from(
      container.querySelectorAll('.chat-diff-stat-rolling-number'),
      (element) => element.getAttribute('aria-label'),
    )).toEqual(['2', '0', '2', '0'])
  })

  it('opens files with no line changes in the viewer and keeps diff review for other rows and the card', async () => {
    const openInEditor = vi.fn()
    const onReviewFileChanges = vi.fn()
    const image = { path: 'designs/overview.png', projectPath: '/worktree///', additions: 0, deletions: 0 }
    const text = { path: 'notes.md', additions: 0, deletions: 1 }
    await act(async () => root.render(
      <ToolHostProvider value={{
        isGlobalStreaming: false, pendingMcpToolCalls: [], approvalMode: 'run_everything',
        workspacePath: '/repo', openInEditor,
      }}>
        <FileChangesSummaryCard
          run={assistantRunWithPiEditFileList('run-1', 0, 2)}
          files={[image, text]}
          onReviewFileChanges={onReviewFileChanges}
        />
      </ToolHostProvider>,
    ))

    const [imageRow, textRow] = container.querySelectorAll<HTMLButtonElement>('[data-streaming-style-part="files-changed-row"]')
    await act(async () => imageRow.click())
    expect(openInEditor).toHaveBeenCalledWith('/worktree/designs/overview.png', { workspacePath: image.projectPath })
    expect(onReviewFileChanges).not.toHaveBeenCalled()
    expect(imageRow.getAttribute('aria-label')).toBe('Open designs/overview.png')

    await act(async () => textRow.click())
    expect(onReviewFileChanges.mock.calls[0][0].selectedFile).toEqual(text)
    await act(async () => container.querySelector<HTMLButtonElement>('[data-streaming-style-part="files-changed-review"]')?.click())
    expect(onReviewFileChanges.mock.calls[1][0].selectedFile).toBeUndefined()
    expect(openInEditor).toHaveBeenCalledTimes(1)
  })

  it('uses Pi edit details for file summary diff totals', async () => {
    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 5, 11, 18, 25)),
          ]}
          agentRunEntries={[
            assistantRunWithPiEditDetails('run-1', 0),
          ]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderAgentItem}
          visualStyle="inline-start"
          suppressEmptyState
        />,
      )
    })

    const summary = container.querySelector<HTMLElement>('[data-streaming-style-part="files-changed-summary"]')
    expect(summary).not.toBeNull()
    expect(summary?.className).not.toMatch(/\bshadow-/)
    expect(summary?.textContent).toContain('Edited 1 file')
    expect(summary?.querySelector('[aria-label="8"]')).not.toBeNull()
    expect(summary?.querySelector('[aria-label="3"]')).not.toBeNull()
    expect(summary?.querySelector('[aria-label="0"]')).toBeNull()
  })

  it('renders the review summary for Codex file changes', async () => {
    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 5, 11, 18, 25)),
          ]}
          agentRunEntries={[
            assistantRunWithCodexEdit('run-1', 0),
          ]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderAgentItem}
          visualStyle="inline-start"
          suppressEmptyState
        />,
      )
    })

    const summary = container.querySelector<HTMLElement>('[data-streaming-style-part="files-changed-summary"]')
    expect(summary).not.toBeNull()
    expect(summary?.textContent).toContain('Edited 1 file')
    expect(summary?.querySelector('[aria-label="8"]')).not.toBeNull()
    expect(summary?.querySelector('[aria-label="3"]')).not.toBeNull()
  })

  it('does not report a file change when a write tool fails', async () => {
    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 6, 22, 21, 31)),
          ]}
          agentRunEntries={[
            assistantRunWithFailedWrite('run-1', 0),
          ]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderAgentItem}
          visualStyle="inline-start"
          suppressEmptyState
        />,
      )
    })

    expect(container.textContent).toContain('The file already exists, so nothing changed.')
    expect(container.querySelector('[data-streaming-style-part="files-changed-summary"]')).toBeNull()
    expect(container.textContent).not.toContain('Edited 1 file')
    expect(container.textContent).not.toContain('+0-0')
  })

  it('keeps the final reply visible when TurnWorktreeDiff arrives after it', async () => {
    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 6, 22, 18, 7)),
          ]}
          agentRunEntries={[
            assistantRunWithTrailingWorktreeDiff('run-1', 0),
          ]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderAgentItem}
          visualStyle="inline-start"
          suppressEmptyState
        />,
      )
    })

    const transcriptText = container.textContent ?? ''
    const workedIndex = transcriptText.indexOf('Worked')
    const finalReplyIndex = transcriptText.indexOf('Deleted test.md.')
    const summaryIndex = transcriptText.indexOf('Edited 1 file')

    expect(workedIndex).toBeGreaterThanOrEqual(0)
    expect(finalReplyIndex).toBeGreaterThan(workedIndex)
    expect(summaryIndex).toBeGreaterThan(finalReplyIndex)
    expect(container.querySelectorAll('[data-streaming-style-part="worked-disclosure-button"]')).toHaveLength(1)

    const summary = container.querySelector<HTMLElement>('[data-streaming-style-part="files-changed-summary"]')
    expect(summary).not.toBeNull()
    expect(summary?.textContent).toContain('Edited 1 file')
    expect(summary?.textContent).toContain('test.md')
    // Rolling digits contain all ten glyphs; their accessible labels carry
    // the displayed values, including an explicit zero additions count.
    const totals = summary?.querySelector('[data-streaming-style-part="files-changed-summary-header"]')
    expect([...totals!.querySelectorAll('.chat-diff-stat-rolling-number')]
      .map((number) => number.getAttribute('aria-label'))).toEqual(['0', '3'])
    expect(summary?.textContent).not.toContain('/Users/test/')
    expect(summary?.textContent).not.toContain('+3-0')
  })

  it('uses the complete final turn snapshot instead of transcript edit subsets', () => {
    const items: AgentEventItem[] = [
      {
        kind: 'tool',
        key: 'direct-edit',
        runId: 'run-1',
        callId: 'direct-edit-call',
        label: 'Applying patch',
        status: 'completed',
        toolName: 'apply_patch',
        tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
        payload: {
          projectPath: '/tmp/project',
          args: { path: 'tests/direct.test.ts' },
          result: {
            success: {
              path: 'tests/direct.test.ts',
              linesAdded: 12,
              linesRemoved: 4,
            },
          },
        },
      },
      {
        kind: 'tool',
        key: 'final-turn-snapshot',
        runId: 'run-1',
        callId: 'turn-worktree:turn-1',
        label: 'Edited 2 files',
        status: 'completed',
        toolName: 'TurnWorktreeDiff',
        tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
        payload: {
          projectPath: '/tmp/project',
          args: {},
          result: {
            success: {
              snapshotScope: 'turn',
              files: [
                {
                  path: 'conflict.md',
                  linesAdded: 3,
                  linesRemoved: 11,
                  patch: '@@ -1,11 +1,3 @@',
                },
                {
                  path: 'tests/direct.test.ts',
                  linesAdded: 13,
                  linesRemoved: 5,
                  patch: '@@ -1,5 +1,13 @@',
                },
              ],
            },
          },
        },
      },
    ]

    expect(collectChatFileChanges(items).map((file) => ({
      path: file.path,
      additions: file.additions,
      deletions: file.deletions,
    }))).toEqual([
      { path: 'conflict.md', additions: 3, deletions: 11 },
      { path: 'tests/direct.test.ts', additions: 13, deletions: 5 },
    ])
  })

  it('rejects absolute turn snapshot files outside the declared project', () => {
    const items: AgentEventItem[] = [
      {
        kind: 'tool',
        key: 'final-turn-snapshot',
        runId: 'run-1',
        callId: 'turn-worktree:turn-1',
        label: 'Edited 2 files',
        status: 'completed',
        toolName: 'TurnWorktreeDiff',
        tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
        payload: {
          projectPath: '/tmp/project',
          args: {},
          result: {
            success: {
              snapshotScope: 'turn',
              files: [
                { path: '/tmp/project/src/inside.ts', linesAdded: 2, linesRemoved: 0 },
                { path: '/Users/test/.agents/skills/ATTEMPTS.md', linesAdded: 32, linesRemoved: 0 },
              ],
            },
          },
        },
      },
    ]

    expect(collectChatFileChanges(items).map((file) => file.path)).toEqual(['src/inside.ts'])
  })

  it('refreshes the last turn card after an authoritative snapshot mutates in place', async () => {
    const snapshotFiles = [
      { path: 'src/first.ts', linesAdded: 2, linesRemoved: 0 },
    ]
    const run: AgentRunEntry = {
      key: 'run-1',
      turnIndex: 0,
      runId: 'run-1',
      turnId: 'turn-1',
      items: [
        {
          kind: 'assistant',
          key: 'run-1-assistant',
          runId: 'run-1',
          segmentId: 'run-1-assistant-segment',
          text: 'Finished.',
          isFinal: true,
        },
        {
          kind: 'tool',
          key: 'final-turn-snapshot',
          runId: 'run-1',
          callId: 'turn-worktree:turn-1',
          label: 'Edited files',
          status: 'completed',
          toolName: 'TurnWorktreeDiff',
          tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
          payload: {
            projectPath: '/tmp/project',
            args: {},
            result: {
              success: {
                snapshotScope: 'turn',
                files: snapshotFiles,
              },
            },
          },
        },
      ],
    }
    const renderTranscript = () => (
      <ChatScrollableTranscript
        userMessageEntries={[userEntry('user-1', 0, Date.UTC(2026, 7, 28, 10, 7))]}
        agentRunEntries={[run]}
        renderUserMessage={(entry) => <div>{entry.text}</div>}
        renderAgentItem={renderAgentItem}
        visualStyle="inline-start"
        suppressEmptyState
      />
    )

    await act(async () => root.render(renderTranscript()))
    expect(container.textContent).toContain('Edited 1 file')
    expect(Array.from(
      container.querySelectorAll<HTMLElement>('[data-streaming-style-part="files-changed-summary"] .chat-diff-stat-rolling-number'),
      (element) => element.getAttribute('aria-label'),
    ).slice(0, 2)).toEqual(['2', '0'])

    snapshotFiles.push({ path: 'src/second.ts', linesAdded: 3, linesRemoved: 1 })
    await act(async () => root.render(renderTranscript()))

    expect(container.textContent).toContain('Edited 2 files')
    expect(container.textContent).toContain('src/second.ts')
    expect(Array.from(
      container.querySelectorAll<HTMLElement>('[data-streaming-style-part="files-changed-summary"] .chat-diff-stat-rolling-number'),
      (element) => element.getAttribute('aria-label'),
    ).slice(0, 2)).toEqual(['5', '1'])
  })

  it('limits changed file summary rows to three until expanded', async () => {
    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 5, 11, 18, 25)),
          ]}
          agentRunEntries={[
            assistantRunWithPiEditFileList('run-1', 0, 5),
          ]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderAgentItem}
          visualStyle="inline-start"
          suppressEmptyState
        />,
      )
    })

    const initialRows = Array.from(
      container.querySelectorAll<HTMLElement>('[data-streaming-style-part="files-changed-row"]'),
    )
    expect(initialRows).toHaveLength(3)
    expect(container.textContent).toContain('src/file-1.ts')
    expect(container.textContent).toContain('src/file-3.ts')
    expect(container.textContent).not.toContain('src/file-4.ts')

    const toggle = container.querySelector<HTMLButtonElement>('[data-streaming-style-part="files-changed-more-toggle"]')
    expect(toggle).not.toBeNull()
    expect(toggle?.textContent).toContain('Show 2 more files')

    await act(async () => {
      toggle?.click()
    })

    const expandedRows = Array.from(
      container.querySelectorAll<HTMLElement>('[data-streaming-style-part="files-changed-row"]'),
    )
    expect(expandedRows).toHaveLength(5)
    expect(container.textContent).toContain('src/file-5.ts')
    expect(container.querySelector('[data-streaming-style-part="files-changed-overflow"]')).not.toBeNull()
    expect(container.querySelector('[data-streaming-style-part="files-changed-more-toggle"]')?.textContent)
      .toContain('Collapse files')

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-streaming-style-part="files-changed-more-toggle"]')?.click()
    })

    const collapsedRows = Array.from(
      container.querySelectorAll<HTMLElement>('[data-streaming-style-part="files-changed-row"]'),
    )
    expect(collapsedRows).toHaveLength(3)
    expect(container.textContent).not.toContain('src/file-5.ts')
  })

  it('passes Pi edit summary files to review actions', async () => {
    const onReviewFileChanges = vi.fn()
    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 5, 11, 18, 25)),
          ]}
          agentRunEntries={[
            {
              ...assistantRunWithPiEditDetails('run-1', 0),
              turnId: 'turn-1',
            },
          ]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={renderAgentItem}
          visualStyle="inline-start"
          suppressEmptyState
          onReviewFileChanges={onReviewFileChanges}
        />,
      )
    })

    const reviewButton = container.querySelector<HTMLButtonElement>('[data-streaming-style-part="files-changed-review"]')
    expect(reviewButton).not.toBeNull()
    await act(async () => {
      reviewButton?.click()
    })

    expect(onReviewFileChanges).toHaveBeenCalledTimes(1)
    expect(onReviewFileChanges.mock.calls[0][0]).toMatchObject({
      turnId: 'turn-1',
      files: [{
        path: 'src/renderer/features/agents/components/agent-send-button.tsx',
        additions: 8,
        deletions: 3,
        diffContent: [
          'diff --git a/src/renderer/features/agents/components/agent-send-button.tsx b/src/renderer/features/agents/components/agent-send-button.tsx',
          '--- a/src/renderer/features/agents/components/agent-send-button.tsx',
          '+++ b/src/renderer/features/agents/components/agent-send-button.tsx',
          '@@ -20,1 +20,1 @@',
          '-  const oldClass = "bg-violet-500"',
          '+  const newClass = "bg-blue-500"',
        ].join('\n'),
        displayDiffContent: [
          '-20   const oldClass = "bg-violet-500"',
          '+20   const newClass = "bg-blue-500"',
        ].join('\n'),
        firstChangedLine: 20,
      }],
    })
  })

  const backgroundSubagentRun = (key: string, turnIndex: number, toolStatus: 'started' | 'completed'): AgentRunEntry => ({
    key,
    turnIndex,
    runId: key,
    items: [
      {
        kind: 'tool',
        key: `${key}-agent-tool`,
        runId: key,
        callId: `${key}-agent-call`,
        label: 'Running subagent: survey repo',
        status: toolStatus,
        toolName: 'Agent',
      },
      {
        kind: 'assistant',
        key: `${key}-assistant`,
        runId: key,
        segmentId: `${key}-segment`,
        text: 'Background agent launched — I will relay the report.',
        isFinal: true,
      },
    ],
  })

  const renderSubagentTranscript = async (toolStatus: 'started' | 'completed') => {
    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={[
            userEntry('user-1', 0, Date.UTC(2026, 6, 3, 16, 50)),
            userEntry('user-2', 1, Date.UTC(2026, 6, 3, 16, 51)),
          ]}
          agentRunEntries={[
            backgroundSubagentRun('run-1', 0, toolStatus),
            {
              key: 'run-2',
              turnIndex: 1,
              runId: 'run-2',
              items: [
                {
                  kind: 'assistant',
                  key: 'run-2-assistant',
                  runId: 'run-2',
                  segmentId: 'run-2-segment',
                  text: 'Looking into it.',
                  isFinal: false,
                },
              ],
            },
          ]}
          renderUserMessage={(entry) => <div>{entry.text}</div>}
          renderAgentItem={(item) => (
            item.kind === 'assistant' ? <p>{item.text}</p> : <div data-work-item="true">{item.kind}</div>
          )}
          visualStyle="inline-start"
          isStreaming
          suppressEmptyState
        />,
      )
    })
  }

  it('does not re-expand a prior run with a stale started tool when a later run streams', async () => {
    await renderSubagentTranscript('started')
    // Upstream 6922386e7 fences activity to the last run: a cancelled or
    // restored run can retain a started tool without still being live.
    expect(container.textContent).toContain('Working')
    expect(container.textContent).toContain('Worked')
    const disclosures = container.querySelectorAll('[data-streaming-style-part="worked-disclosure-button"]')
    expect(disclosures[0]?.textContent).toContain('Worked')
    expect(disclosures).toHaveLength(1)
  })

  it('collapses the prior work block to "Worked" once the subagent completed', async () => {
    await renderSubagentTranscript('completed')
    expect(container.textContent).toContain('Worked')
  })
})
