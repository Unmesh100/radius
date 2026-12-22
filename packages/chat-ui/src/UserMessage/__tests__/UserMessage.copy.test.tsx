// @vitest-environment jsdom

import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { UserMessage } from '../UserMessage'
import { ChatMessageEditingContext } from '../../contexts/ChatMessageEditingContext'

const resizeObserverCallbacks: Array<() => void> = []

class ResizeObserverMock {
  constructor(callback: () => void) {
    resizeObserverCallbacks.push(callback)
  }
  observe = vi.fn()
  unobserve = vi.fn()
  disconnect = vi.fn()
}

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

function mockEditorRange() {
  const createRange = document.createRange.bind(document)
  vi.spyOn(document, 'createRange').mockImplementation(() => {
    const range = createRange()
    range.getClientRects = () => [] as unknown as DOMRectList
    range.getBoundingClientRect = () => new DOMRect()
    return range
  })
}

describe('UserMessage copy button', () => {
  const writeText = vi.fn()
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers()
    resizeObserverCallbacks.length = 0
    // Run rAF synchronously so the editor's overflow measurement is deterministic.
    window.requestAnimationFrame = ((callback: FrameRequestCallback) => {
      callback(0)
      return 0
    }) as typeof window.requestAnimationFrame
    window.cancelAnimationFrame = (() => {}) as typeof window.cancelAnimationFrame
    Object.defineProperty(window, 'ResizeObserver', {
      configurable: true,
      writable: true,
      value: ResizeObserverMock,
    })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    writeText.mockResolvedValue(undefined)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    vi.useRealTimers()
    vi.restoreAllMocks()
    writeText.mockReset()
  })

  it('restores the original prompt in the editor when a refusal requests editing', async () => {
    const acknowledged: number[] = []
    mockEditorRange()
    await act(async () => {
      root.render(
        <ChatMessageEditingContext.Provider value={{
          editingKey: null, editingIndex: null, setEditingState() {},
          requestedEdit: { key: 'user-original', nonce: 1 },
          acknowledgeEditRequest: (nonce) => acknowledged.push(nonce),
        }}>
          <UserMessage text="Original refused question" messageKey="user-original" messageIndex={0}
            enableEditing providerOptions={[]} modelOptions={[]} turnIndex={0} />
        </ChatMessageEditingContext.Provider>,
      )
    })
    expect(container.querySelector('[contenteditable="true"]')?.textContent).toContain('Original refused question')
    expect(acknowledged).toEqual([1])
  })

  it('names the icon-only buttons in the edit toolbar', async () => {
    mockEditorRange()
    const onRequestElementSelector = vi.fn()
    const onRequestScreenshotSelector = vi.fn()
    await act(async () => {
      root.render(
        <ChatMessageEditingContext.Provider value={{
          editingKey: null, editingIndex: null, setEditingState() {},
          requestedEdit: { key: 'user-toolbar', nonce: 1 },
          acknowledgeEditRequest() {},
        }}>
          <UserMessage text="Fix the header" messageKey="user-toolbar" messageIndex={0}
            enableEditing providerOptions={[]} modelOptions={[]} turnIndex={0}
            onRequestElementSelector={onRequestElementSelector}
            onRequestScreenshotSelector={onRequestScreenshotSelector}
            consoleLogs={{ entries: ['log'] }} />
        </ChatMessageEditingContext.Provider>,
      )
    })

    const button = (name: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)
    for (const name of ['Select element', 'Attach console logs', 'Take screenshot', 'Resubmit message']) {
      expect(button(name), name).not.toBeNull()
      expect(button(name)?.title).toBe(name)
    }

    await act(async () => {
      button('Select element')?.click()
      button('Take screenshot')?.click()
    })
    expect(onRequestElementSelector).toHaveBeenCalledTimes(1)
    expect(onRequestScreenshotSelector).toHaveBeenCalledTimes(1)
  })

  it('keeps editing when Esc cancels an input method composition', async () => {
    mockEditorRange()
    await act(async () => {
      root.render(
        <ChatMessageEditingContext.Provider value={{
          editingKey: null, editingIndex: null, setEditingState() {},
          requestedEdit: { key: 'user-ime', nonce: 1 },
          acknowledgeEditRequest() {},
        }}>
          <UserMessage text="にほん" messageKey="user-ime" messageIndex={0}
            enableEditing providerOptions={[]} modelOptions={[]} turnIndex={0} />
        </ChatMessageEditingContext.Provider>,
      )
    })
    const isEditing = () => container.querySelector('[contenteditable="true"]') !== null
    expect(isEditing()).toBe(true)

    const pressEscape = (isComposing: boolean) => act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing, bubbles: true }))
    })
    await pressEscape(true)
    expect(isEditing()).toBe(true)
    await pressEscape(false)
    expect(isEditing()).toBe(false)
  })

  it('copies the host-provided full turn text instead of only the user bubble text', async () => {
    await act(async () => {
      root.render(
        <UserMessage
          text="User prompt only"
          copyText={'User: User prompt only\n\nAssistant: [Tool: browser_run]\nStatus: completed'}
          visualStyle="inline-start"
          providerOptions={[]}
          modelOptions={[]}
          turnIndex={0}
        />,
      )
    })

    const copyButton = container.querySelector<HTMLButtonElement>('button[aria-label="Copy message"]')
    expect(copyButton?.classList).toContain('size-6')
    expect(copyButton?.parentElement?.classList).toContain('h-3')
    await act(async () => {
      copyButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(writeText).toHaveBeenCalledWith(
      'User: User prompt only\n\nAssistant: [Tool: browser_run]\nStatus: completed',
    )
  })

  it.each(['Original prompt', '<p>Original prompt</p>'])('copies and edits %s without a resting editor', async (text) => {
    mockEditorRange()
    await act(async () => {
      root.render(
        <UserMessage
          text={text}
          contentAsHTML={text.startsWith('<')}
          visualStyle="inline-start"
          enableEditing
          providerOptions={[]}
          modelOptions={[]}
          turnIndex={0}
        />,
      )
    })
    const plain = () => container.querySelector('[data-chat-plain-message]')?.textContent
    expect(plain()).toBe('Original prompt')
    expect(container.querySelector('.ProseMirror')).toBeNull()
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Copy message"]')!.click()
    })
    expect(writeText).toHaveBeenCalledWith('Original prompt')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Edit message"]')!.click()
    })
    const editor = container.querySelector('[contenteditable="true"]')
    expect(editor?.textContent).toBe('Original prompt')
    expect(document.activeElement).toBe(editor)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(container.querySelector('.ProseMirror')).toBeNull()
    expect(plain()).toBe('Original prompt')
  })

  it.each([
    ['<p>1 &amp; 2</p>', '1 & 2'],
    ['<p>See <a href="https://example.org">this page</a></p>', 'See this page'],
    ['<p>Multiple</p><p>paragraphs</p>', 'Multipleparagraphs'],
    ['<p>Keep  spacing</p>', 'Keep  spacing'],
  ])('preserves editor parsing of %s', async (text, expected) => {
    await act(async () => {
      root.render(
        <UserMessage text={text} contentAsHTML visualStyle="inline-start"
          providerOptions={[]} modelOptions={[]} turnIndex={0} />,
      )
    })
    expect(container.querySelector('.ProseMirror')?.textContent).toBe(expected)
  })

  it('keeps an active edit through a history update and restores the latest rich message on Escape', async () => {
    mockEditorRange()
    const show = async (text: string) => {
      await act(async () => {
        root.render(
          <UserMessage text={text} contentAsHTML visualStyle="inline-start"
            providerOptions={[]} modelOptions={[]} turnIndex={0} />,
        )
      })
      await act(async () => { vi.runOnlyPendingTimers() })
    }
    await show('<p>Original</p>')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Edit message"]')!.click()
    })
    await show('<p>New <a href="https://example.org">answer</a></p>')
    expect(container.querySelector('[contenteditable="true"]')?.textContent).toBe('Original')
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await act(async () => { vi.runOnlyPendingTimers() })
    expect(container.querySelector('.ProseMirror a')?.textContent).toBe('answer')
    await show('<p>Updated <a href="https://example.com">again</a></p>')
    expect(container.querySelector('.ProseMirror a')?.textContent).toBe('again')
    await show('<p>Back to plain</p>')
    expect(container.querySelector('[data-chat-plain-message]')?.textContent).toBe('Back to plain')
  })

  it.each([
    ['Long user prompt', '[data-chat-plain-message]'],
    ['<p>Long <a href="https://example.org">user</a> prompt</p>', '.ProseMirror'],
  ])('collapses %s at 20 lines and toggles expansion', async (text, selector) => {
    await act(async () => {
      root.render(
        <UserMessage
          text={text}
          contentAsHTML={text.startsWith('<')}
          visualStyle="inline-start"
          providerOptions={[]}
          modelOptions={[]}
          turnIndex={0}
        />,
      )
    })

    await act(async () => {
      await Promise.resolve()
      vi.runOnlyPendingTimers()
      await Promise.resolve()
    })

    const editorEl = container.querySelector<HTMLElement>(selector)
    expect(editorEl).not.toBeNull()
    expect(editorEl?.style.maxHeight).toBe('480px')

    // Content clearly taller than the 480px clamp (beyond the sub-line tolerance).
    Object.defineProperty(editorEl, 'scrollHeight', {
      configurable: true,
      value: 600,
    })

    // Simulate a size change on the mounted message.
    await act(async () => {
      resizeObserverCallbacks.forEach((callback) => callback())
      await Promise.resolve()
    })

    const showMoreButton = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.includes('Show more'))
    expect(showMoreButton).not.toBeNull()

    await act(async () => {
      showMoreButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await Promise.resolve()
      vi.runOnlyPendingTimers()
      await Promise.resolve()
    })

    const showLessButton = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.includes('Show less'))
    expect(editorEl?.style.maxHeight).toBe('none')
    expect(showLessButton).not.toBeNull()
  })

  it('renders sent attachments outside the read-only bubble', async () => {
    await act(async () => {
      root.render(
        <UserMessage
          text="what should i work on?"
          visualStyle="inline-start"
          providerOptions={[]}
          modelOptions={[]}
          turnIndex={0}
          attachments={[{ id: 'capture-1', originalName: 'screenshot.png' }]}
          resolveAttachmentUrl={() => 'data:image/png;base64,preview'}
        />,
      )
    })

    const previewButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Preview screenshot.png"]',
    )
    const bubble = container.querySelector<HTMLElement>('[data-chat-user-message-bubble="true"]')

    expect(previewButton).not.toBeNull()
    expect(previewButton?.textContent).toContain('Image attachment')
    expect(bubble?.textContent).toContain('what should i work on?')
    expect(bubble?.textContent).not.toContain('screenshot.png')
  })

  it('renders sent videos with the composer thumbnail treatment and sent chip elevation', async () => {
    const thumbnailDataUrl = 'data:image/jpeg;base64,video-thumbnail'
    const mediaUrl = 'blob:sent-video'

    await act(async () => {
      root.render(
        <UserMessage
          text="review this recording"
          visualStyle="inline-start"
          providerOptions={[]}
          modelOptions={[]}
          turnIndex={0}
          attachments={[{
            id: 'recording-1',
            attachmentKind: 'video',
            originalName: 'Screen Recording.mov',
            mimeType: 'video/quicktime',
            thumbnailDataUrl,
          }]}
          resolveAttachmentUrl={() => mediaUrl}
        />,
      )
    })

    const previewButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Preview Screen Recording.mov"]',
    )
    const card = previewButton?.closest<HTMLElement>('[data-attachment-card="true"]')
    const thumbnail = previewButton?.querySelector<HTMLImageElement>('img')

    expect(previewButton).not.toBeNull()
    expect(previewButton?.textContent).toContain('Video attachment')
    expect(thumbnail?.getAttribute('src')).toBe(thumbnailDataUrl)
    expect(previewButton?.querySelector('svg.lucide-video')).not.toBeNull()
    expect(card?.className).toContain('shadow-[0_2px_8px_rgba(15,23,42,0.13)]')
    expect(card?.className).toContain('ring-black/[0.03]')

    await act(async () => {
      previewButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    const video = document.body.querySelector<HTMLVideoElement>('video')
    expect(video?.getAttribute('src')).toBe(mediaUrl)
    expect(video?.getAttribute('poster')).toBe(thumbnailDataUrl)
  })

  it('renders sent videos as media cards in the compact chat surface', async () => {
    await act(async () => {
      root.render(
        <UserMessage
          text="review this recording"
          providerOptions={[]}
          modelOptions={[]}
          turnIndex={0}
          attachments={[{
            id: 'recording-1',
            attachmentKind: 'video',
            originalName: 'Screen Recording.mov',
            mimeType: 'video/quicktime',
            thumbnailDataUrl: 'data:image/jpeg;base64,video-thumbnail',
          }]}
          resolveAttachmentUrl={() => 'blob:sent-video'}
        />,
      )
    })

    const previewButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Preview Screen Recording.mov"]',
    )
    expect(previewButton).not.toBeNull()
    expect(container.textContent).toContain('Video attachment')
    expect(container.textContent).not.toContain('File attachment')
    expect(previewButton?.querySelector('svg.lucide-video')).not.toBeNull()
  })

  it('uses the sent screenshot elevation for pasted text attachments', async () => {
    await act(async () => {
      root.render(
        <UserMessage
          text="summarize this"
          visualStyle="inline-start"
          providerOptions={[]}
          modelOptions={[]}
          turnIndex={0}
          attachments={[{
            id: 'pasted-text-1',
            attachmentKind: 'file',
            originalName: 'pasted-text.txt',
            mimeType: 'text/plain',
          }]}
        />,
      )
    })

    const pastedTextCard = Array.from(container.querySelectorAll<HTMLElement>('div'))
      .find((element) => element.textContent?.includes('pasted-text.txt')
        && element.classList.contains('group/reference'))

    expect(pastedTextCard).not.toBeNull()
    expect(pastedTextCard?.className).toContain('w-[220px]')
    expect(pastedTextCard?.className).toContain('max-w-full')
    expect(pastedTextCard?.parentElement?.className).toContain('w-[220px]')
    expect(pastedTextCard?.className).toContain('shadow-[0_2px_8px_rgba(15,23,42,0.13)]')
    expect(pastedTextCard?.className).toContain('ring-black/[0.03]')
    expect(pastedTextCard?.className).not.toContain('shadow-[0_1px_2px_rgba(15,23,42,0.06)]')
  })

  it('renders sent selected text outside the read-only bubble', async () => {
    await act(async () => {
      root.render(
        <UserMessage
          text="Explain this"
          visualStyle="inline-start"
          providerOptions={[]}
          modelOptions={[]}
          turnIndex={0}
          quoteAttachments={[{ id: 'quote-1', text: 'the selected passage' }]}
        />,
      )
    })

    const bubble = container.querySelector<HTMLElement>('[data-chat-user-message-bubble="true"]')
    const quoteCard = Array.from(container.querySelectorAll<HTMLElement>('div'))
      .find((element) => element.textContent?.includes('the selected passage')
        && element.classList.contains('group/reference'))
    expect(container.textContent).toContain('Selected Text')
    expect(container.textContent).toContain('the selected passage')
    expect(quoteCard?.className).toContain('shadow-[0_2px_8px_rgba(15,23,42,0.13)]')
    expect(quoteCard?.className).toContain('ring-black/[0.03]')
    expect(bubble?.textContent).toContain('Explain this')
    expect(bubble?.textContent).not.toContain('the selected passage')
  })

  it('preserves the full sent selected text in the truncated card tooltip', async () => {
    const selectedText = 'the complete selected passage should remain available in the tooltip'

    await act(async () => {
      root.render(
        <UserMessage
          text="Explain this"
          visualStyle="inline-start"
          providerOptions={[]}
          modelOptions={[]}
          turnIndex={0}
          quoteAttachments={[{ id: 'quote-1', text: selectedText }]}
        />,
      )
    })

    const title = container.querySelector<HTMLElement>('[data-attachment-card-title="true"]')
    expect(title?.textContent).not.toBe(selectedText)
    expect(title?.getAttribute('title')).toBe(selectedText)
  })

  it('stacks sent selected text with screenshot attachments', async () => {
    await act(async () => {
      root.render(
        <UserMessage
          text="Explain these"
          visualStyle="inline-start"
          providerOptions={[]}
          modelOptions={[]}
          turnIndex={0}
          quoteAttachments={[{ id: 'quote-1', text: 'the selected passage' }]}
          attachments={[{ id: 'capture-1', originalName: 'screenshot.png' }]}
          resolveAttachmentUrl={() => 'data:image/png;base64,preview'}
        />,
      )
    })

    const stack = container.querySelector<HTMLElement>('[data-sent-attachment-stack="true"]')
    expect(stack).not.toBeNull()
    expect(stack?.className).toContain('w-[268px]')
    expect(stack?.querySelector('[data-sent-attachment-item="quote"]')).not.toBeNull()
    expect(stack?.querySelector('[data-sent-attachment-item="image"]')).not.toBeNull()
    expect(stack?.textContent).toContain('Selected Text')
    expect(stack?.textContent).toContain('screenshot.png')

    const quoteCard = stack?.querySelector<HTMLElement>(
      '[data-sent-attachment-item="quote"] [data-attachment-card="true"]',
    )
    const imageCard = stack?.querySelector<HTMLElement>(
      '[data-sent-attachment-item="image"] [data-attachment-card="true"]',
    )
    for (const card of [quoteCard, imageCard]) {
      expect(card?.className).toContain('w-[220px]')
      expect(card?.className).toContain('max-w-full')
      expect(card?.parentElement?.className).toContain('w-[220px]')
      expect(card?.className).not.toContain('min-h-14')
      expect(card?.className).toContain('gap-3')
      expect(card?.className).toContain('rounded-2xl')
      expect(card?.className).toContain('bg-[var(--chat-attachment-card-bg,#f5f5f5)]')
      expect(card?.className).not.toContain('bg-[var(--chat-surface-muted,#f5f5f5)]')
      expect(card?.className).not.toContain('bg-neutral-100')
      expect(card?.className).not.toContain('dark:bg-neutral-800')
      expect(card?.className).toContain('px-3')
      expect(card?.className).toContain('py-2')
      expect(card?.className).toContain('shadow-[0_2px_8px_rgba(15,23,42,0.13)]')
      expect(card?.querySelector('[data-attachment-card-leading="true"]')?.className)
        .toContain('h-10 w-10')
      expect(card?.querySelector('[data-attachment-card-leading="true"]')?.className)
        .toContain('bg-[var(--chat-attachment-icon-bg,#fff)]')
      expect(card?.querySelector('[data-attachment-card-title="true"]')?.className)
        .toContain('text-[15px]')
      expect(card?.querySelector('[data-attachment-card-title="true"]')?.className)
        .not.toContain('leading-5')
      expect(card?.querySelector('[data-attachment-card-subtitle="true"]')?.className)
        .toContain('text-sm')
      expect(card?.querySelector('[data-attachment-card-subtitle="true"]')?.className)
        .not.toContain('leading-5')
    }
  })

  it('uses the roomier shared chip in the composer for selected text and screenshots', async () => {
    await act(async () => {
      root.render(
        <UserMessage
          text="Explain these"
          providerOptions={[]}
          modelOptions={[]}
          turnIndex={0}
          quoteAttachments={[{ id: 'quote-1', text: 'the selected passage' }]}
          attachments={[{ id: 'capture-1', originalName: 'screenshot.png' }]}
          resolveAttachmentUrl={() => 'data:image/png;base64,preview'}
        />,
      )
    })

    const cards = Array.from(container.querySelectorAll<HTMLElement>('[data-attachment-card="true"]'))
    const quoteCard = cards.find((card) => card.textContent?.includes('Selected Text'))
    const imageCard = cards.find((card) => card.textContent?.includes('Image attachment'))
    expect(quoteCard).toBeDefined()
    expect(imageCard).toBeDefined()

    for (const card of [quoteCard, imageCard]) {
      expect(card?.className).toContain('w-[220px]')
      expect(card?.className).toContain('max-w-full')
      expect(card?.className).not.toContain('min-h-14')
      expect(card?.className).toContain('gap-3')
      expect(card?.className).toContain('bg-[var(--chat-attachment-card-bg,#f5f5f5)]')
      expect(card?.className).not.toContain('bg-[var(--chat-surface-muted,#f5f5f5)]')
      expect(card?.className).not.toContain('bg-neutral-100')
      expect(card?.className).not.toContain('dark:bg-neutral-800')
      expect(card?.className).toContain('px-3')
      expect(card?.className).toContain('py-2')
      expect(card?.className).toContain('shadow-none')
      expect(card?.className).not.toContain('shadow-[0_2px_8px_rgba(15,23,42,0.13)]')
      expect(card?.querySelector('[data-attachment-card-leading="true"]')?.className)
        .toContain('h-10 w-10')
      expect(card?.querySelector('[data-attachment-card-leading="true"]')?.className)
        .toContain('bg-[var(--chat-attachment-icon-bg,#fff)]')
      expect(card?.querySelector('[data-attachment-card-title="true"]')?.className)
        .toContain('text-[15px]')
      expect(card?.querySelector('[data-attachment-card-title="true"]')?.className)
        .not.toContain('leading-5')
      expect(card?.querySelector('[data-attachment-card-subtitle="true"]')?.className)
        .toContain('text-sm')
      expect(card?.querySelector('[data-attachment-card-subtitle="true"]')?.className)
        .not.toContain('leading-5')
    }
  })

  it('renders sent website references outside the read-only bubble', async () => {
    await act(async () => {
      root.render(
        <UserMessage
          text="what is happening here?"
          visualStyle="inline-start"
          providerOptions={[]}
          modelOptions={[]}
          turnIndex={0}
          pageReferences={[
            {
              id: 'tab:4',
              path: 'browser-tab',
              kind: 'browser-tab',
              tabId: 'tab:4',
              label: 'X Home',
              url: 'https://x.com/home',
            },
          ]}
        />,
      )
    })

    const bubble = container.querySelector<HTMLElement>('[data-chat-user-message-bubble="true"]')

    expect(container.textContent).toContain('X Home')
    expect(container.textContent).toContain('https://x.com/home')
    expect(bubble?.textContent).toContain('what is happening here?')
    expect(bubble?.textContent).not.toContain('X Home')
    expect(bubble?.textContent).not.toContain('https://x.com/home')
  })

  it('uses attachment data URLs for sent image previews by default', async () => {
    await act(async () => {
      root.render(
        <UserMessage
          text="look at this"
          visualStyle="inline-start"
          providerOptions={[]}
          modelOptions={[]}
          turnIndex={0}
          attachments={[{
            id: 'capture-1',
            originalName: 'screenshot.png',
            dataUrl: 'data:image/png;base64,preview',
          }]}
        />,
      )
    })

    const previewImage = container.querySelector<HTMLImageElement>(
      'button[aria-label="Preview screenshot.png"] img',
    )

    expect(previewImage?.getAttribute('src')).toBe('data:image/png;base64,preview')
  })

  it('renders sent page references outside the read-only bubble with attachments', async () => {
    await act(async () => {
      root.render(
        <UserMessage
          text="what is this"
          visualStyle="inline-start"
          providerOptions={[]}
          modelOptions={[]}
          turnIndex={0}
          pageReferences={[{
            id: 'tab:2',
            path: 'browser-tab',
            label: 'Radius Custom Functions',
            url: 'https://docs.google.com/document/d/abc',
            favicon: 'data:image/png;base64,page',
          }]}
        />,
      )
    })

    const pageCard = Array.from(
      container.querySelectorAll<HTMLElement>('[data-attachment-card="true"]'),
    ).find((card) => card.textContent?.includes('Radius Custom Functions'))
    const bubble = container.querySelector<HTMLElement>('[data-chat-user-message-bubble="true"]')

    expect(pageCard).toBeDefined()
    expect(pageCard?.textContent).toContain('Radius Custom Functions')
    expect(pageCard?.className).toContain('shadow-[0_2px_8px_rgba(15,23,42,0.13)]')
    expect(pageCard?.className).toContain('ring-black/[0.03]')
    expect(pageCard?.className).not.toContain('shadow-none')
    expect(pageCard?.className).toContain('bg-[var(--chat-attachment-card-bg,#f5f5f5)]')
    expect(pageCard?.className).not.toContain('bg-[var(--chat-surface-muted,#f5f5f5)]')
    expect(pageCard?.className).not.toContain('dark:bg-neutral-800')
    expect(bubble?.textContent).toContain('what is this')
    expect(bubble?.textContent).not.toContain('Radius Custom Functions')
  })

  it('expands stacked sent attachments with the see all button', async () => {
    await act(async () => {
      root.render(
        <UserMessage
          text="hmmm"
          visualStyle="inline-start"
          providerOptions={[]}
          modelOptions={[]}
          turnIndex={0}
          attachments={[
            { id: 'capture-1', originalName: 'one.png' },
            { id: 'capture-2', originalName: 'two.png' },
            { id: 'capture-3', originalName: 'three.png' },
            { id: 'capture-4', originalName: 'four.png' },
          ]}
          resolveAttachmentUrl={(attachment) => `data:image/png;base64,${attachment.id}`}
        />,
      )
    })

    expect(container.querySelector('button[aria-label="Preview four.png"]')).toBeNull()

    const seeAllButton = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.toLowerCase().includes('see all'))
    expect(seeAllButton).not.toBeNull()

    await act(async () => {
      seeAllButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(container.querySelector('button[aria-label="Preview one.png"]')).not.toBeNull()
    expect(container.querySelector('button[aria-label="Preview two.png"]')).not.toBeNull()
    expect(container.querySelector('button[aria-label="Preview three.png"]')).not.toBeNull()
    expect(container.querySelector('button[aria-label="Preview four.png"]')).not.toBeNull()
    expect(container.textContent?.toLowerCase()).not.toContain('see all')
  })

  it('right-aligns the trailing item in an odd expanded sent attachment grid', async () => {
    await act(async () => {
      root.render(
        <UserMessage
          text="three"
          visualStyle="inline-start"
          providerOptions={[]}
          modelOptions={[]}
          turnIndex={0}
          attachments={[
            { id: 'capture-1', originalName: 'one.png' },
            { id: 'capture-2', originalName: 'two.png' },
            { id: 'capture-3', originalName: 'three.png' },
          ]}
          resolveAttachmentUrl={(attachment) => `data:image/png;base64,${attachment.id}`}
        />,
      )
    })

    const seeAllButton = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.toLowerCase().includes('see all'))
    await act(async () => {
      seeAllButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    const firstPreview = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Preview one.png"]',
    )
    const secondPreview = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Preview two.png"]',
    )
    const thirdPreview = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Preview three.png"]',
    )
    const expandedGrid = thirdPreview?.parentElement

    expect(expandedGrid?.className).toContain('self-end')
    expect(firstPreview?.className).not.toContain('col-start-2')
    expect(secondPreview?.className).not.toContain('col-start-2')
    expect(thirdPreview?.className).toContain('col-start-2')
  })

  it('keeps the first sent attachment in the front stack position', async () => {
    await act(async () => {
      root.render(
        <UserMessage
          text="this?"
          visualStyle="inline-start"
          providerOptions={[]}
          modelOptions={[]}
          turnIndex={0}
          attachments={[
            { id: 'capture-1', originalName: 'first.png' },
            { id: 'capture-2', originalName: 'second.png' },
          ]}
          resolveAttachmentUrl={(attachment) => `data:image/png;base64,${attachment.id}`}
        />,
      )
    })

    const firstPreview = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Preview first.png"]',
    )
    const secondPreview = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Preview second.png"]',
    )
    const seeAllButton = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.toLowerCase().includes('see all'))
    const firstStackItem = firstPreview?.closest<HTMLDivElement>('div.absolute')
    const secondStackItem = secondPreview?.closest<HTMLDivElement>('div.absolute')

    expect(seeAllButton?.style.top).toBe('6px')
    expect(firstStackItem?.style.zIndex).toBe('2')
    expect(firstStackItem?.style.top).toBe('38px')
    expect(firstStackItem?.style.right).toBe('0px')
    expect(secondStackItem?.style.zIndex).toBe('1')
    expect(secondStackItem?.style.top).toBe('19px')
    expect(secondStackItem?.style.right).toBe('-8px')
    expect(secondStackItem?.style.opacity).toBe('1')
    expect(secondStackItem?.style.transform).toContain('scale(0.92)')
    expect(secondStackItem?.style.transform).toContain('translateY(0px)')
    expect(secondStackItem?.style.transform).toContain('rotate(3deg)')

    await act(async () => {
      secondStackItem?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })

    expect(secondStackItem?.style.transform).toContain('translateY(-3px)')
    expect(secondStackItem?.style.transform).toContain('rotate(6deg)')

    await act(async () => {
      secondStackItem?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    })

    expect(secondStackItem?.style.transform).toContain('translateY(0px)')
    expect(secondStackItem?.style.transform).toContain('rotate(3deg)')
  })

  it('places the third sent attachment farther right, smaller, and more angled', async () => {
    await act(async () => {
      root.render(
        <UserMessage
          text="three"
          visualStyle="inline-start"
          providerOptions={[]}
          modelOptions={[]}
          turnIndex={0}
          attachments={[
            { id: 'capture-1', originalName: 'first.png' },
            { id: 'capture-2', originalName: 'second.png' },
            { id: 'capture-3', originalName: 'third.png' },
          ]}
          resolveAttachmentUrl={(attachment) => `data:image/png;base64,${attachment.id}`}
        />,
      )
    })

    const thirdPreview = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Preview third.png"]',
    )
    const thirdStackItem = thirdPreview?.closest<HTMLDivElement>('div.absolute')

    expect(thirdStackItem?.style.zIndex).toBe('1')
    expect(thirdStackItem?.style.top).toBe('0px')
    expect(thirdStackItem?.style.right).toBe('-14px')
    expect(thirdStackItem?.style.opacity).toBe('1')
    expect(thirdStackItem?.style.transform).toContain('scale(0.84)')
    expect(thirdStackItem?.style.transform).toContain('rotate(8deg)')
  })

  it('asks before resubmitting and honors the chosen action', async () => {
    mockEditorRange()
    window.localStorage.clear()
    const onResubmitMessage = vi.fn().mockResolvedValue(undefined)

    await act(async () => {
      root.render(
        <UserMessage
          text="Original prompt"
          visualStyle="inline-start"
          enableEditing
          providerOptions={[]}
          modelOptions={[]}
          turnIndex={0}
          historyIndex={0}
          onResubmitMessage={onResubmitMessage}
        />,
      )
    })

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Edit message"]')!.click()
    })

    const resubmitButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Resubmit message"]',
    )
    expect(resubmitButton).not.toBeNull()
    expect(resubmitButton?.disabled).toBe(false)

    await act(async () => {
      resubmitButton!.click()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(onResubmitMessage).not.toHaveBeenCalled()
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog?.textContent).toContain('Submit from a previous message?')

    const continueWithoutRevert = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [],
    ).find((button) => button.textContent?.includes('Continue without reverting'))
    expect(continueWithoutRevert).not.toBeUndefined()

    await act(async () => {
      continueWithoutRevert!.click()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(onResubmitMessage).toHaveBeenCalledTimes(1)
    expect(onResubmitMessage).toHaveBeenCalledWith(expect.objectContaining({
      action: 'continueWithoutRevert',
      combinedMessage: 'Original prompt',
      messageIndex: 0,
    }))
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  })
})
