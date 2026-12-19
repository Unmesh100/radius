import { readChatPageSource } from '../helpers/chat-page-source.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

import {
  ChatTextSelectionToolbar,
  normalizeChatTextSelection,
  positionChatTextSelectionToolbar,
} from '../../src/renderer/features/chat/components/chat-text-selection-toolbar.tsx'
import {
  buildChatQuoteContext,
  mergeQuoteAttachmentsIntoFeature,
  resetChatSurfaceQuoteAttachmentsForTests,
} from '../../src/renderer/features/chat/host/chat-surface-quote-attachments.ts'

test.afterEach(() => {
  resetChatSurfaceQuoteAttachmentsForTests()
})

test('chat selections are trimmed and bounded', () => {
  assert.equal(normalizeChatTextSelection('  selected text  '), 'selected text')
  assert.equal(normalizeChatTextSelection('x'.repeat(20_010)).length, 20_000)
})

test('selection toolbar prefers above the selection and stays in the viewport', () => {
  assert.deepEqual(
    positionChatTextSelectionToolbar(
      { left: 40, top: 100, bottom: 120 },
      { width: 200, height: 32 },
      { width: 800, height: 600 },
    ),
    { left: 40, top: 61 },
  )
  assert.deepEqual(
    positionChatTextSelectionToolbar(
      { left: 760, top: 10, bottom: 30 },
      { width: 200, height: 32 },
      { width: 800, height: 600 },
    ),
    { left: 592, top: 37 },
  )
})

async function withSelectionToolbar(
  props: { onAddToChat: (text: string) => void; onAskInSideChat?: (text: string) => void },
  run: (dom: JSDOM, selectText: () => Promise<void>) => Promise<void>,
): Promise<void> {
  const dom = new JSDOM('<!doctype html><div id="root"></div>')
  const previousWindow = globalThis.window
  const previousDocument = globalThis.document
  const previousNode = globalThis.Node
  const previousActEnvironment = (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: unknown }
  ).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as { window?: unknown }).window = dom.window
  ;(globalThis as { document?: unknown }).document = dom.window.document
  ;(globalThis as { Node?: unknown }).Node = dom.window.Node
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
    .IS_REACT_ACT_ENVIRONMENT = true
  dom.window.requestAnimationFrame = (callback) => dom.window.setTimeout(callback, 0)
  dom.window.cancelAnimationFrame = (id) => dom.window.clearTimeout(id)
  const rect = {
    left: 40,
    top: 100,
    right: 140,
    bottom: 120,
    width: 100,
    height: 20,
    x: 40,
    y: 100,
    toJSON: () => ({}),
  }
  dom.window.Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList
  dom.window.Range.prototype.getBoundingClientRect = () => rect

  const rootElement = dom.window.document.getElementById('root')
  assert.ok(rootElement)
  const root = createRoot(rootElement)
  try {
    await act(async () => {
      root.render(React.createElement(
        ChatTextSelectionToolbar,
        props,
        React.createElement('p', null, 'select me'),
      ))
    })
    const region = dom.window.document.querySelector('[data-chat-text-selection-region]')
    const textNode = region?.querySelector('p')?.firstChild
    assert.ok(region)
    assert.ok(textNode)
    await run(dom, async () => {
      region.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }))
      const range = dom.window.document.createRange()
      range.selectNodeContents(textNode)
      dom.window.getSelection()?.removeAllRanges()
      dom.window.getSelection()?.addRange(range)
      await act(async () => {
        await new Promise((resolve) => dom.window.setTimeout(resolve, 0))
      })
    })
  } finally {
    await act(async () => root.unmount())
    if (previousWindow === undefined) delete (globalThis as { window?: unknown }).window
    else (globalThis as { window?: unknown }).window = previousWindow
    if (previousDocument === undefined) delete (globalThis as { document?: unknown }).document
    else (globalThis as { document?: unknown }).document = previousDocument
    if (previousNode === undefined) delete (globalThis as { Node?: unknown }).Node
    else (globalThis as { Node?: unknown }).Node = previousNode
    if (previousActEnvironment === undefined) {
      delete (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: unknown })
        .IS_REACT_ACT_ENVIRONMENT
    } else {
      ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: unknown })
        .IS_REACT_ACT_ENVIRONMENT = previousActEnvironment
    }
    dom.window.close()
  }
}

async function releasePointer(dom: JSDOM): Promise<void> {
  await act(async () => {
    dom.window.document.dispatchEvent(new dom.window.Event('pointerup', { bubbles: true }))
    await new Promise((resolve) => dom.window.setTimeout(resolve, 0))
  })
}

function toolbarButtons(dom: JSDOM): HTMLButtonElement[] {
  return Array.from(dom.window.document.querySelectorAll<HTMLButtonElement>(
    '[data-chat-text-selection-toolbar] button',
  ))
}

test('selection toolbar waits for pointerup before appearing', async () => {
  await withSelectionToolbar({ onAddToChat: () => {} }, async (dom, selectText) => {
    await selectText()
    assert.equal(dom.window.document.querySelector('[data-chat-text-selection-toolbar]'), null)

    await releasePointer(dom)
    assert.ok(dom.window.document.querySelector('[data-chat-text-selection-toolbar]'))
    // A surface that cannot open a side chat offers only the in-place action.
    assert.deepEqual(toolbarButtons(dom).map(button => button.textContent), ['Add to chat'])
  })
})

test('selection toolbar offers the side chat next to add-to-chat and hands it the selection', async () => {
  const added: string[] = []
  const asked: string[] = []
  await withSelectionToolbar({
    onAddToChat: text => added.push(text),
    onAskInSideChat: text => asked.push(text),
  }, async (dom, selectText) => {
    await selectText()
    await releasePointer(dom)
    const buttons = toolbarButtons(dom)
    assert.deepEqual(buttons.map(button => button.textContent), ['Add to chat', 'Ask in side chat'])

    await act(async () => buttons[1]!.click())
    assert.deepEqual(asked, ['select me'])
    assert.deepEqual(added, [])
    assert.equal(dom.window.document.querySelector('[data-chat-text-selection-toolbar]'), null)
    assert.equal(dom.window.getSelection()?.isCollapsed, true)
  })
})

test('selected text renders as removable chat context cards', () => {
  const removed: string[] = []
  const feature = mergeQuoteAttachmentsIntoFeature(
    false,
    [{ id: 'quote-1', text: 'selected context' }],
    (id) => removed.push(id),
  )
  assert.notEqual(feature, false)
  if (feature) {
    assert.deepEqual(feature.items, [{
      id: 'quote-1',
      kind: 'quote',
      title: 'selected context',
      countsForSubmit: true,
    }])
    feature.onRemove?.('quote-1')
  }
  assert.deepEqual(removed, ['quote-1'])
  assert.equal(
    buildChatQuoteContext([{ id: 'quote-1', text: 'selected context' }]),
    '<selected_text_context>\nselected context\n</selected_text_context>',
  )
})

test('selected text uses the compact shared attachment card', () => {
  const source = readFileSync(
    new URL('../../../packages/chat-ui/src/components/QuoteReferenceCard.tsx', import.meta.url),
    'utf8',
  )

  assert.match(source, /import \{ LetterText as TextInitial \} from 'lucide-react'/)
  assert.match(source, /import \{ AttachmentCard \} from '\.\/AttachmentCard'/)
  assert.match(source, /<TextInitial className="h-4 w-4" strokeWidth=\{1\.6\} \/>/)
  assert.match(source, /subtitle="Selected Text"/)
  assert.match(source, /removeLabel="Remove selected text"/)
  assert.match(source, /MAX_DISPLAY_TEXT_LENGTH = 20/)
  assert.match(source, /const words = normalized\.split\(' '\)/)
  assert.match(source, /words\.slice\(0, Math\.min\(2, words\.length - 1\)\)/)
  assert.match(source, /return `\$\{start\}…\$\{words\.at\(-1\)\}`/)
  assert.match(source, /title=\{displayText\}/)
  assert.doesNotMatch(source, /subtitle="Quote"/)
})

test('the shared chat shell owns the selection toolbar for host and internal chat surfaces', () => {
  const chatInputSource = readFileSync(
    new URL('../../../packages/chat-ui/src/composer/ChatInput.tsx', import.meta.url),
    'utf8',
  )
  const surfaceSource = readFileSync(
    new URL('../../src/renderer/features/chat/components/chat-surface.tsx', import.meta.url),
    'utf8',
  )
  const internalChatSource = readChatPageSource(
    'use-chat-transcript.tsx', 'use-chat-attachments.tsx', 'use-chat-composer-state.ts',
    'use-chat-session.ts', 'use-chat-composer.tsx', 'use-chat-submission.ts',
    'use-chat-queue.ts', 'chat-message-content.ts', 'main.tsx',
  )
  const preloadSource = readFileSync(
    new URL('../../src/preload/contentview-keybindings.ts', import.meta.url),
    'utf8',
  )

  assert.match(
    surfaceSource,
    /export function ChatSurfaceCore[\s\S]*<ChatTextSelectionToolbar[\s\S]*messagesContent=\{\([\s\S]*<ChatLinkNavigationBoundary>[\s\S]*\{messagesContent\}/,
  )
  assert.match(
    chatInputSource,
    /attachmentItem\.kind === 'quote'[\s\S]*<QuoteReferenceCard/,
  )
  assert.match(internalChatSource, /<ChatScrollableTranscript/)
  assert.match(internalChatSource, /loadChatPageState\(nextChatId, surfaceId\)/)
  assert.match(internalChatSource, /setQuoteAttachments\(stored\?\.composer\.quoteAttachments/)
  assert.match(internalChatSource, /handleAddSelectionToChat[\s\S]*addQuoteAttachment\(text\)/)
  assert.match(
    surfaceSource,
    /onAskInSideChat=\{controller\.textSelectionActions\.onAskInSideChat\}/,
  )
  assert.match(
    internalChatSource,
    /handleAskSelectionInSideChat[\s\S]*saveSideChatSelectionDraft\(text\)[\s\S]*sendChatSurfaceOpenSideChat\(post, sideChatId\)/,
  )
  assert.match(internalChatSource, /onAskInSideChat: handleAskSelectionInSideChat/)
  // A side chat is born as an inherited split, which skips the stored-state
  // restore; the composer must still pick up the quote saved for it.
  assert.match(
    internalChatSource,
    /useState<ChatSurfaceQuoteAttachment\[\]>\(\s*\(\) => loadChatPageState\(chatId, surfaceId\)\?\.composer\.quoteAttachments \?\? \[\],/,
  )
  assert.match(internalChatSource, /mergeQuoteAttachmentsIntoFeature/)
  assert.match(internalChatSource, /buildChatQuoteContext/)
  assert.doesNotMatch(internalChatSource, /appendChatTextSelectionToDraft/)
  assert.doesNotMatch(preloadSource, /text.selection|TextSelection/)
})

interface SelectionRectMock {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
  x: number
  y: number
  toJSON: () => Record<string, never>
}

function makeRect(left: number, top: number, width = 100, height = 20): SelectionRectMock {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  }
}

async function withControlledSelectionHarness(
  options: { strictMode?: boolean; onAddToChat?: (text: string) => void; onAskInSideChat?: (text: string) => void },
  run: (ctx: {
    dom: JSDOM
    setCurrentRect: (rect: SelectionRectMock | null) => void
    setToolbarSize: (size: { width: number; height: number }) => void
    setViewportSize: (size: { width: number; height: number }) => void
    getRectReads: () => number
    resetRectReads: () => void
    getPendingFrameCount: () => number
    getCancelledFrameCount: () => number
    getRenderCount: () => number
    counts: {
      resizeAdd: number
      resizeRemove: number
      scrollAdd: number
      scrollRemove: number
      keydownAdd: number
      keydownRemove: number
    }
    flushFrames: () => Promise<void>
    selectElementText: (element: Element) => void
    root: ReturnType<typeof createRoot>
  }) => Promise<void>,
): Promise<void> {
  const dom = new JSDOM('<!doctype html><div id="root"></div>')
  const previousWindow = globalThis.window
  const previousDocument = globalThis.document
  const previousNode = globalThis.Node
  const previousActEnvironment = (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: unknown }
  ).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as { window?: unknown }).window = dom.window
  ;(globalThis as { document?: unknown }).document = dom.window.document
  ;(globalThis as { Node?: unknown }).Node = dom.window.Node
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
    .IS_REACT_ACT_ENVIRONMENT = true

  let viewport = { width: 800, height: 600 }
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, get: () => viewport.width })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, get: () => viewport.height })

  let nextFrameId = 0
  const frames = new Map<number, FrameRequestCallback>()
  let cancelledFrameCount = 0
  dom.window.requestAnimationFrame = (callback) => {
    const id = ++nextFrameId
    frames.set(id, callback)
    return id
  }
  dom.window.cancelAnimationFrame = (id) => {
    if (frames.delete(id)) cancelledFrameCount += 1
  }

  let currentRect: SelectionRectMock | null = makeRect(40, 100)
  let rectReads = 0
  dom.window.Range.prototype.getClientRects = () => {
    rectReads += 1
    return (currentRect ? [currentRect] : []) as unknown as DOMRectList
  }
  dom.window.Range.prototype.getBoundingClientRect = () => (currentRect ?? makeRect(0, 0, 0, 0))

  let toolbarSize = { width: 200, height: 32 }
  const origGetBCR = dom.window.HTMLElement.prototype.getBoundingClientRect
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.hasAttribute('data-chat-text-selection-toolbar')) {
      return makeRect(0, 0, toolbarSize.width, toolbarSize.height)
    }
    return origGetBCR.call(this)
  }

  const counts = {
    resizeAdd: 0, resizeRemove: 0,
    scrollAdd: 0, scrollRemove: 0,
    keydownAdd: 0, keydownRemove: 0,
  }
  const origWindowAdd = dom.window.addEventListener.bind(dom.window)
  const origWindowRemove = dom.window.removeEventListener.bind(dom.window)
  const origDocAdd = dom.window.document.addEventListener.bind(dom.window.document)
  const origDocRemove = dom.window.document.removeEventListener.bind(dom.window.document)
  dom.window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
    if (type === 'resize') counts.resizeAdd += 1
    return origWindowAdd(type, listener, opts)
  }) as typeof dom.window.addEventListener
  dom.window.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | EventListenerOptions) => {
    if (type === 'resize') counts.resizeRemove += 1
    return origWindowRemove(type, listener, opts)
  }) as typeof dom.window.removeEventListener
  dom.window.document.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
    if (type === 'scroll') counts.scrollAdd += 1
    if (type === 'keydown') counts.keydownAdd += 1
    return origDocAdd(type, listener, opts)
  }) as typeof dom.window.document.addEventListener
  dom.window.document.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | EventListenerOptions) => {
    if (type === 'scroll') counts.scrollRemove += 1
    if (type === 'keydown') counts.keydownRemove += 1
    return origDocRemove(type, listener, opts)
  }) as typeof dom.window.document.removeEventListener

  let renderCount = 0
  let unmounted = false
  const flushFrames = async () => {
    const pending = [...frames.values()]
    frames.clear()
    await act(async () => {
      pending.forEach((callback) => callback(0))
    })
  }

  const rootElement = dom.window.document.getElementById('root')!
  const root = createRoot(rootElement)
  const wrappedRoot = {
    render: root.render.bind(root),
    unmount: () => {
      unmounted = true
      return root.unmount()
    },
  } as ReturnType<typeof createRoot>

  const tree = React.createElement(
    React.Profiler,
    { id: 'selection-toolbar', onRender: () => { renderCount += 1 } },
    React.createElement(
      ChatTextSelectionToolbar,
      {
        onAddToChat: options.onAddToChat ?? (() => {}),
        ...(options.onAskInSideChat ? { onAskInSideChat: options.onAskInSideChat } : {}),
      },
      React.createElement(
        'div',
        { 'data-scroll-container': '' },
        React.createElement('p', { id: 'p1' }, 'select me'),
        React.createElement('p', { id: 'p2' }, 'second line'),
      ),
    ),
  )

  try {
    await act(async () => {
      root.render(options.strictMode ? React.createElement(React.StrictMode, null, tree) : tree)
    })

    const selectElementText = (element: Element) => {
      const textNode = element.firstChild!
      const range = dom.window.document.createRange()
      range.selectNodeContents(textNode)
      dom.window.getSelection()?.removeAllRanges()
      dom.window.getSelection()?.addRange(range)
    }

    await run({
      dom,
      setCurrentRect: (next) => { currentRect = next },
      setToolbarSize: (next) => { toolbarSize = next },
      setViewportSize: (next) => { viewport = next },
      getRectReads: () => rectReads,
      resetRectReads: () => { rectReads = 0 },
      getPendingFrameCount: () => frames.size,
      getCancelledFrameCount: () => cancelledFrameCount,
      getRenderCount: () => renderCount,
      counts,
      flushFrames,
      selectElementText,
      root: wrappedRoot,
    })
  } finally {
    if (!unmounted) {
      await act(async () => root.unmount())
    }
    if (previousWindow === undefined) delete (globalThis as { window?: unknown }).window
    else (globalThis as { window?: unknown }).window = previousWindow
    if (previousDocument === undefined) delete (globalThis as { document?: unknown }).document
    else (globalThis as { document?: unknown }).document = previousDocument
    if (previousNode === undefined) delete (globalThis as { Node?: unknown }).Node
    else (globalThis as { Node?: unknown }).Node = previousNode
    if (previousActEnvironment === undefined) {
      delete (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: unknown })
        .IS_REACT_ACT_ENVIRONMENT
    } else {
      ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: unknown })
        .IS_REACT_ACT_ENVIRONMENT = previousActEnvironment
    }
    dom.window.close()
  }
}

test('selection toolbar attaches listeners once per selection, coalesces scroll updates via rAF, and skips unchanged rects', async () => {
  await withControlledSelectionHarness({}, async ({
    dom, setCurrentRect, getRectReads, resetRectReads, getPendingFrameCount,
    getCancelledFrameCount, getRenderCount, counts, flushFrames, selectElementText,
  }) => {
    const region = dom.window.document.querySelector('[data-chat-text-selection-region]')!
    const scroller = region.querySelector('[data-scroll-container]')!
    region.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }))
    selectElementText(region.querySelector('#p1')!)
    dom.window.document.dispatchEvent(new dom.window.Event('pointerup', { bubbles: true }))
    await flushFrames()

    const toolbar = dom.window.document.querySelector<HTMLElement>('[data-chat-text-selection-toolbar]')
    assert.ok(toolbar)
    assert.equal(toolbar.style.left, '40px')
    assert.equal(toolbar.style.top, '61px')
    assert.deepEqual(counts, {
      resizeAdd: 1, resizeRemove: 0,
      scrollAdd: 1, scrollRemove: 0,
      keydownAdd: 1, keydownRemove: 0,
    })

    // Non-bubbling scroll events from nested scroll containers coalesce into a single rAF read and move the toolbar.
    setCurrentRect(makeRect(40, 150))
    resetRectReads()
    const rendersBeforeMovedScroll = getRenderCount()
    scroller.dispatchEvent(new dom.window.Event('scroll', { bubbles: false }))
    scroller.dispatchEvent(new dom.window.Event('scroll', { bubbles: false }))
    dom.window.dispatchEvent(new dom.window.Event('resize'))
    assert.equal(getPendingFrameCount(), 1)
    assert.equal(getRectReads(), 0)
    await flushFrames()

    assert.equal(getRectReads(), 1)
    assert.ok(getRenderCount() > rendersBeforeMovedScroll)
    assert.equal(toolbar.style.top, '111px')
    assert.deepEqual(counts, {
      resizeAdd: 1, resizeRemove: 0,
      scrollAdd: 1, scrollRemove: 0,
      keydownAdd: 1, keydownRemove: 0,
    })

    // Scroll with an unchanged rect skips re-render and keeps the same listeners.
    const rendersBeforeNoopScroll = getRenderCount()
    scroller.dispatchEvent(new dom.window.Event('scroll', { bubbles: false }))
    await flushFrames()
    assert.equal(getRenderCount(), rendersBeforeNoopScroll)
    assert.deepEqual(counts, {
      resizeAdd: 1, resizeRemove: 0,
      scrollAdd: 1, scrollRemove: 0,
      keydownAdd: 1, keydownRemove: 0,
    })

    // Escape while a rect frame is pending cancels the frame and cleans up listeners.
    scroller.dispatchEvent(new dom.window.Event('scroll', { bubbles: false }))
    assert.equal(getPendingFrameCount(), 1)
    await act(async () => {
      dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    assert.equal(getCancelledFrameCount(), 1)
    assert.equal(dom.window.document.querySelector('[data-chat-text-selection-toolbar]'), null)
    assert.deepEqual(counts, {
      resizeAdd: 1, resizeRemove: 1,
      scrollAdd: 1, scrollRemove: 1,
      keydownAdd: 1, keydownRemove: 1,
    })
  })
})

test('selection toolbar re-clamps on viewport resize even when selection rect is unchanged', async () => {
  await withControlledSelectionHarness({}, async ({
    dom, setCurrentRect, setViewportSize, getRenderCount, counts, flushFrames, selectElementText,
  }) => {
    setCurrentRect(makeRect(500, 100))
    const region = dom.window.document.querySelector('[data-chat-text-selection-region]')!
    region.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }))
    selectElementText(region.querySelector('#p1')!)
    dom.window.document.dispatchEvent(new dom.window.Event('pointerup', { bubbles: true }))
    await flushFrames()

    const toolbar = dom.window.document.querySelector<HTMLElement>('[data-chat-text-selection-toolbar]')!
    assert.equal(toolbar.style.left, '500px')
    assert.equal(toolbar.style.top, '61px')

    // Shrinking viewport width must re-clamp toolbar horizontally even though the text rect is unchanged.
    setViewportSize({ width: 500, height: 600 })
    dom.window.dispatchEvent(new dom.window.Event('resize'))
    await flushFrames()
    assert.equal(toolbar.style.left, '292px')
    assert.deepEqual(counts, {
      resizeAdd: 1, resizeRemove: 0,
      scrollAdd: 1, scrollRemove: 0,
      keydownAdd: 1, keydownRemove: 0,
    })

    // Resizing when clamped position stays identical skips re-renders.
    const rendersBeforeNoopResize = getRenderCount()
    setViewportSize({ width: 500, height: 590 })
    dom.window.dispatchEvent(new dom.window.Event('resize'))
    await flushFrames()
    assert.equal(getRenderCount(), rendersBeforeNoopResize)
  })
})

test('selection toolbar cancels pending Shift selection read on pointerdown and handles replacement/action/detached node', async () => {
  const added: string[] = []
  await withControlledSelectionHarness({ onAddToChat: text => added.push(text) }, async ({
    dom, getPendingFrameCount, getCancelledFrameCount, counts, flushFrames, selectElementText,
  }) => {
    const region = dom.window.document.querySelector('[data-chat-text-selection-region]')!
    selectElementText(region.querySelector('#p1')!)
    region.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key: 'Shift', shiftKey: true, bubbles: true }))
    assert.equal(getPendingFrameCount(), 1)

    // Starting a pointer drag must cancel the pending Shift read so the toolbar doesn't appear before pointerup.
    await act(async () => {
      region.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }))
    })
    assert.equal(getCancelledFrameCount(), 1)
    assert.equal(getPendingFrameCount(), 0)
    await flushFrames()
    assert.equal(dom.window.document.querySelector('[data-chat-text-selection-toolbar]'), null)

    // Release pointer -> toolbar opens once; replacing with a second selection swaps listeners cleanly.
    selectElementText(region.querySelector('#p1')!)
    dom.window.document.dispatchEvent(new dom.window.Event('pointerup', { bubbles: true }))
    await flushFrames()
    assert.equal(counts.scrollAdd, 1)

    await act(async () => {
      region.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }))
    })
    selectElementText(region.querySelector('#p2')!)
    dom.window.document.dispatchEvent(new dom.window.Event('pointerup', { bubbles: true }))
    await flushFrames()
    assert.deepEqual(counts, {
      resizeAdd: 2, resizeRemove: 1,
      scrollAdd: 2, scrollRemove: 1,
      keydownAdd: 2, keydownRemove: 1,
    })

    // Clicking an action button while a scroll rect frame is pending cancels that frame and cleans up listeners.
    dom.window.document.dispatchEvent(new dom.window.Event('scroll'))
    assert.equal(getPendingFrameCount(), 1)
    await act(async () => {
      dom.window.document.querySelector<HTMLButtonElement>('[data-chat-text-selection-toolbar] button')!.click()
    })
    assert.deepEqual(added, ['second line'])
    assert.equal(getCancelledFrameCount(), 2)
    assert.equal(counts.scrollRemove, 2)

    // Re-select and remove the selected DOM node before scrolling -> dismisses toolbar and removes listeners.
    const p2 = region.querySelector('#p2')!
    await act(async () => {
      region.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }))
    })
    selectElementText(p2)
    dom.window.document.dispatchEvent(new dom.window.Event('pointerup', { bubbles: true }))
    await flushFrames()
    assert.ok(dom.window.document.querySelector('[data-chat-text-selection-toolbar]'))

    p2.remove()
    dom.window.document.dispatchEvent(new dom.window.Event('scroll'))
    assert.equal(getPendingFrameCount(), 1, 'scroll should schedule rectFrame before flush')
    await flushFrames()
    assert.equal(counts.scrollRemove, counts.scrollAdd, 'scrollRemove should equal scrollAdd after p2.remove()')
    assert.equal(Boolean(dom.window.document.querySelector('[data-chat-text-selection-toolbar]')), false)
  })
})

test('selection toolbar handles zero-rect dismissal and pending-frame unmount under React.StrictMode', async () => {
  await withControlledSelectionHarness({ strictMode: true }, async ({
    dom, setCurrentRect, getPendingFrameCount, getCancelledFrameCount, counts, flushFrames, selectElementText, root,
  }) => {
    const region = dom.window.document.querySelector('[data-chat-text-selection-region]')!
    await act(async () => {
      region.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }))
    })
    selectElementText(region.querySelector('#p1')!)
    dom.window.document.dispatchEvent(new dom.window.Event('pointerup', { bubbles: true }))
    await flushFrames()
    assert.ok(dom.window.document.querySelector('[data-chat-text-selection-toolbar]'))
    assert.equal(counts.scrollAdd - counts.scrollRemove, 1)

    // Zero/empty range rect during scroll dismisses the toolbar and cleans up listeners.
    setCurrentRect(null)
    dom.window.document.dispatchEvent(new dom.window.Event('scroll'))
    await flushFrames()
    assert.equal(dom.window.document.querySelector('[data-chat-text-selection-toolbar]'), null)
    assert.equal(counts.scrollAdd, counts.scrollRemove)

    // Restore visible rect, re-select, and confirm pending scroll frame is cancelled on unmount.
    setCurrentRect(makeRect(40, 100))
    await act(async () => {
      region.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }))
    })
    selectElementText(region.querySelector('#p1')!)
    dom.window.document.dispatchEvent(new dom.window.Event('pointerup', { bubbles: true }))
    await flushFrames()
    dom.window.document.dispatchEvent(new dom.window.Event('scroll'))
    assert.equal(getPendingFrameCount(), 1)
    await act(async () => root.unmount())
    assert.ok(getCancelledFrameCount() >= 1)
    assert.equal(counts.resizeAdd, counts.resizeRemove)
    assert.equal(counts.scrollAdd, counts.scrollRemove)
    assert.equal(counts.keydownAdd, counts.keydownRemove)
  })
})
