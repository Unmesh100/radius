// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Editor } from '@tiptap/react'
import { Editor as CoreEditor, type AnyExtension } from '@tiptap/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createChatInputExtensions } from '../createChatInputExtensions'
import {
  composerFileLinkFromHref,
  getEditorTextWithMarkdownLinks,
  parsePastedLinkContent,
} from '../pastedLinks'
import { ComposerLinkMenu, positionComposerLinkMenu } from '../ComposerLinkMenu'
import { TipTapEditor } from '../TipTapEditor'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

const mockEditor = vi.hoisted(() => ({
  isDestroyed: false,
  state: { doc: {} },
  view: { dom: { isConnected: true, addEventListener: vi.fn(), removeEventListener: vi.fn() } },
  on: vi.fn(),
  off: vi.fn(),
  commands: {
    setContent: vi.fn(),
    setHardBreak: vi.fn(),
  },
  getHTML: vi.fn(() => '<p></p>'),
  getText: vi.fn(() => ''),
  options: {
    editorProps: {},
  },
  setEditable: vi.fn(),
  setOptions: vi.fn(),
  storage: {},
}))

const mockUseEditor = vi.hoisted(() => vi.fn<(options: unknown) => typeof mockEditor>(() => mockEditor))

vi.mock('@tiptap/react', () => ({
  EditorContent: () => null,
  ReactNodeViewRenderer: vi.fn(),
  useEditor: mockUseEditor,
}))

describe('TipTapEditor', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    mockUseEditor.mockClear()
    mockEditor.commands.setContent.mockClear()
    mockEditor.commands.setHardBreak.mockClear()
    mockEditor.getHTML.mockClear()
    mockEditor.getText.mockClear()
    mockEditor.getText.mockReturnValue('')
    mockEditor.getHTML.mockReturnValue('<p></p>')
    mockEditor.state.doc = {}
    mockEditor.isDestroyed = false
    mockEditor.setEditable.mockClear()
    mockEditor.setOptions.mockClear()
  })

  it('turns pasted Markdown file links into linked labels', () => {
    const firstHref = '/Users/example/inspector/radius/src/main/index.ts:6192'
    const secondHref = '/Users/example/inspector/radius/test/newtab-commands.test.ts:89'
    const content = parsePastedLinkContent(
      `Implemented the New Folder button in [index.ts](${firstHref}) and added a contract test in [newtab-commands.test.ts](${secondHref}).`,
    )

    expect(content.text).toBe(
      'Implemented the New Folder button in index.ts and added a contract test in newtab-commands.test.ts.',
    )
    expect(content.ranges).toEqual([
      {
        from: content.text.indexOf('index.ts'),
        to: content.text.indexOf('index.ts') + 'index.ts'.length,
        href: firstHref,
      },
      {
        from: content.text.indexOf('newtab-commands.test.ts'),
        to: content.text.indexOf('newtab-commands.test.ts') + 'newtab-commands.test.ts'.length,
        href: secondHref,
      },
    ])
  })

  it('preserves raw URL linkification alongside Markdown links', () => {
    const content = parsePastedLinkContent(
      'See [the docs](https://example.com/docs) or https://radius.dev.',
    )

    expect(content.text).toBe('See the docs or https://radius.dev.')
    expect(content.ranges).toEqual([
      { from: 4, to: 12, href: 'https://example.com/docs' },
      { from: 16, to: 34, href: 'https://radius.dev/' },
    ])
  })

  it('keeps balanced closing parens in pasted raw URLs', () => {
    const url = 'https://en.wikipedia.org/wiki/Rust_(programming_language)'

    expect(parsePastedLinkContent(url).ranges).toEqual([
      { from: 0, to: url.length, href: url },
    ])
    expect(parsePastedLinkContent(`Read ${url}.`).ranges).toEqual([
      { from: 5, to: 5 + url.length, href: url },
    ])
  })

  it('drops unbalanced trailing parens and punctuation from pasted raw URLs', () => {
    const wrapped = parsePastedLinkContent('(see https://radius.dev/docs).')
    expect(wrapped.ranges).toEqual([
      { from: 5, to: 28, href: 'https://radius.dev/docs' },
    ])

    const nested = parsePastedLinkContent('(https://en.wikipedia.org/wiki/Rust_(programming_language))')
    expect(nested.ranges).toEqual([
      {
        from: 1,
        to: 58,
        href: 'https://en.wikipedia.org/wiki/Rust_(programming_language)',
      },
    ])
  })

  it('drops a trailing backtick, bracket or brace that wraps a pasted raw URL', () => {
    expect(parsePastedLinkContent('Check `https://radius.dev/docs` for the steps').ranges).toEqual([
      { from: 7, to: 30, href: 'https://radius.dev/docs' },
    ])
    expect(parsePastedLinkContent('[https://radius.dev/docs]').ranges).toEqual([
      { from: 1, to: 24, href: 'https://radius.dev/docs' },
    ])
    expect(parsePastedLinkContent('{https://radius.dev/docs}').ranges).toEqual([
      { from: 1, to: 24, href: 'https://radius.dev/docs' },
    ])
  })

  it('keeps balanced closing brackets and braces in pasted raw URLs', () => {
    for (const url of ['https://radius.dev/docs?ids[]=1', 'https://radius.dev/docs?q={id}']) {
      expect(parsePastedLinkContent(url).ranges).toEqual([
        { from: 0, to: url.length, href: new URL(url).href },
      ])
    }
  })

  it('keeps a URL\'s own final closing bracket and drops only the wrapping brackets', () => {
    const url = 'https://radius.dev/docs?ids[]'
    expect(parsePastedLinkContent(url).ranges).toEqual([
      { from: 0, to: url.length, href: new URL(url).href },
    ])
    expect(parsePastedLinkContent(`[${url}]`).ranges).toEqual([
      { from: 1, to: 1 + url.length, href: new URL(url).href },
    ])
  })

  it('trims a long run of trailing parens from a pasted URL in linear time', () => {
    const url = 'https://radius.dev/docs'
    const content = parsePastedLinkContent(`${url}${')'.repeat(100_000)}`)

    expect(content.ranges).toEqual([{ from: 0, to: url.length, href: url }])
  })

  it('does not create links for unsafe Markdown destinations', () => {
    const value = '[run this](javascript:alert(1))'

    expect(parsePastedLinkContent(value)).toEqual({ text: value, ranges: [] })
  })

  it('derives file icon and line metadata from local deep links', () => {
    expect(composerFileLinkFromHref('/repo/src/index.ts:6192')).toEqual({
      filePath: '/repo/src/index.ts',
      line: 6192,
    })
    expect(
      composerFileLinkFromHref('radius://files/?path=%2Frepo%2Fsrc%2Findex.ts&line=42'),
    ).toEqual({
      filePath: '/repo/src/index.ts',
      line: 42,
    })
  })

  it('retains linked destinations in the text sent to the agent', () => {
    const textSerializerEditor = {
      getText: ({ textSerializers }: Parameters<Editor['getText']>[0] = {}) => {
        const serializeText = textSerializers?.text
        if (!serializeText) return ''
        return [
          serializeText({
            node: {
              text: 'index.ts',
              marks: [{ type: { name: 'link' }, attrs: { href: '/repo/src/index.ts:42' } }],
            },
          } as never),
          serializeText({
            node: {
              text: 'https://radius.dev',
              marks: [{ type: { name: 'link' }, attrs: { href: 'https://radius.dev/' } }],
            },
          } as never),
        ].join(' ')
      },
    }

    expect(getEditorTextWithMarkdownLinks(textSerializerEditor as unknown as Editor)).toBe(
      '[index.ts](/repo/src/index.ts:42) https://radius.dev',
    )
  })

  it('opens composer links through the chat host navigation handler', async () => {
    const onOpenLink = vi.fn(() => true)
    const editorRoot = document.createElement('div')
    const link = document.createElement('a')
    link.href = '/repo/src/index.ts:42'
    link.dataset.chatComposerLink = ''
    link.textContent = 'index.ts'
    editorRoot.append(link)
    document.body.append(editorRoot)
    const linkEditor = {
      state: {
        doc: {
          nodesBetween: (_from: number, _to: number, visit: (node: unknown) => void) => visit({
            isText: true,
            marks: [{ type: { name: 'link' }, attrs: { href: '/repo/src/index.ts:42' } }],
          }),
        },
      },
      view: {
        dom: editorRoot,
        posAtDOM: (_node: Node, offset: number) => offset === 0 ? 1 : 9,
      },
    } as unknown as Editor

    await act(async () => {
      root.render(<ComposerLinkMenu editor={linkEditor} onOpenLink={onOpenLink} />)
    })

    const pointerDown = new MouseEvent('pointerdown', {
      bubbles: true,
      button: 0,
      cancelable: true,
    })
    await act(async () => {
      link.dispatchEvent(pointerDown)
    })

    expect(pointerDown.defaultPrevented).toBe(true)
    expect(link.getAttribute('data-chat-composer-link-active')).toBe('')
    const openButton = Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Open link',
    )
    expect(openButton).toBeDefined()

    await act(async () => {
      openButton?.click()
    })

    expect(onOpenLink).toHaveBeenCalledWith('/repo/src/index.ts:42')
    expect(link.hasAttribute('data-chat-composer-link-active')).toBe(false)
    editorRoot.remove()
  })

  it('does not treat unrelated editor anchors as composer links', async () => {
    const onOpenLink = vi.fn(() => true)
    const editorRoot = document.createElement('div')
    const unrelatedLink = document.createElement('a')
    unrelatedLink.href = 'https://example.com'
    unrelatedLink.className = 'mention browser-shell-tab-mention'
    unrelatedLink.textContent = 'Mentioned tab'
    editorRoot.append(unrelatedLink)
    document.body.append(editorRoot)
    const linkEditor = {
      view: {
        dom: editorRoot,
        posAtDOM: vi.fn(),
      },
    } as unknown as Editor

    await act(async () => {
      root.render(<ComposerLinkMenu editor={linkEditor} onOpenLink={onOpenLink} />)
    })

    const pointerDown = new MouseEvent('pointerdown', {
      bubbles: true,
      button: 0,
      cancelable: true,
    })
    await act(async () => {
      unrelatedLink.dispatchEvent(pointerDown)
    })

    expect(pointerDown.defaultPrevented).toBe(false)
    expect(document.querySelector('[data-chat-composer-link-menu]')).toBeNull()
    expect(onOpenLink).not.toHaveBeenCalled()
    expect(linkEditor.view.posAtDOM).not.toHaveBeenCalled()
    editorRoot.remove()
  })

  it('lets Esc cancel an input method composition instead of closing the link editor', async () => {
    const editorRoot = document.createElement('div')
    const link = document.createElement('a')
    link.href = 'https://example.com'
    link.setAttribute('data-chat-composer-link', '')
    link.textContent = '示例'
    editorRoot.append(link)
    document.body.append(editorRoot)

    const linkEditor = {
      state: {
        doc: {
          textBetween: () => '示例',
          nodesBetween: (_from: number, _to: number, visit: (node: unknown) => void) => visit({
            isText: true,
            marks: [{ type: { name: 'link' }, attrs: { href: 'https://example.com' } }],
          }),
        },
      },
      view: {
        dom: editorRoot,
        posAtDOM: (_node: Node, offset: number) => offset === 0 ? 1 : 5,
      },
    } as unknown as Editor

    await act(async () => {
      root.render(<ComposerLinkMenu editor={linkEditor} />)
    })
    await act(async () => {
      link.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, cancelable: true }))
    })
    const editTextButton = Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Edit text'))
    expect(editTextButton).toBeDefined()
    await act(async () => {
      editTextButton!.click()
    })

    const input = document.querySelector<HTMLInputElement>('input[aria-label="Link text"]')!
    expect(input).not.toBeNull()

    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape',
        isComposing: true,
        keyCode: 229,
        bubbles: true,
        cancelable: true,
      }))
    })
    expect(document.querySelector('input[aria-label="Link text"]')).not.toBeNull()

    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape',
        isComposing: false,
        bubbles: true,
        cancelable: true,
      }))
    })
    expect(document.querySelector('input[aria-label="Link text"]')).toBeNull()
    editorRoot.remove()
  })

  it('centers the link menu before it becomes visible', () => {
    expect(positionComposerLinkMenu(
      { left: 100, right: 200, top: 100, bottom: 120 },
      { width: 120, height: 30 },
      { width: 500, height: 500 },
    )).toEqual({ left: 90, top: 63 })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('does not report the same editor instance ready again when the callback changes', async () => {
    const onChange = vi.fn()
    const firstReady = vi.fn()
    const secondReady = vi.fn()

    await act(async () => {
      root.render(
        <TipTapEditor
          value=""
          onChange={onChange}
          onEditorReady={firstReady}
        />,
      )
    })

    expect(firstReady).toHaveBeenCalledTimes(1)
    expect(secondReady).not.toHaveBeenCalled()

    await act(async () => {
      root.render(
        <TipTapEditor
          value=""
          onChange={onChange}
          onEditorReady={secondReady}
        />,
      )
    })

    expect(firstReady).toHaveBeenCalledTimes(1)
    expect(secondReady).not.toHaveBeenCalled()
  })

  for (const html of [false, true]) it(`does not let queued props erase a newer boot/user edit (html=${html})`, async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await act(async () => {
      root.render(<TipTapEditor value="" htmlValue={html ? '' : undefined} onChange={() => {}} />)
    })
    // The actual boot handoff runs in a microtask, after mount effects schedule
    // their initial empty props but before the deferred controlled sync runs.
    mockEditor.state.doc = {}
    mockEditor.getText.mockReturnValue('typed before hydration')
    mockEditor.getHTML.mockReturnValue('<p>typed before hydration</p>')
    await act(async () => { vi.runAllTimers() })
    expect(mockEditor.commands.setContent).not.toHaveBeenCalled()
    // A later deliberate external change still applies, including empty clears.
    for (const value of ['external draft', '']) {
      await act(async () => { root.render(<TipTapEditor value={value} htmlValue={html ? value : undefined} onChange={() => {}} />) })
      await act(async () => { vi.runAllTimers() })
      expect(mockEditor.commands.setContent).toHaveBeenLastCalledWith(value, { emitUpdate: false })
    }
  })

  it('retires deferred content synchronization when its editor is destroyed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await act(async () => { root.render(<TipTapEditor value="restored" onChange={() => {}} />) })
    mockEditor.isDestroyed = true
    await act(async () => { vi.runAllTimers() })
    expect(mockEditor.commands.setContent).not.toHaveBeenCalled()
  })

  it('does not publish an empty editor when a restored draft mounts or editable state changes', async () => {
    const onChange = vi.fn()
    const onContentChange = vi.fn()
    // Match TipTap's real default: setEditable emits update unless explicitly
    // suppressed. The editor is still empty until the deferred prop sync.
    mockEditor.setEditable.mockImplementation((_editable: boolean, emitUpdate = true) => {
      if (emitUpdate) {
        const options = mockUseEditor.mock.calls.at(-1)?.[0] as {
          onUpdate: (event: { editor: typeof mockEditor }) => void
        }
        options.onUpdate({ editor: mockEditor })
      }
    })
    for (const disabled of [false, true, false]) {
      await act(async () => {
        root.render(
          <TipTapEditor
            value="restored surface-local draft"
            disabled={disabled}
            onChange={onChange}
            onContentChange={onContentChange}
          />,
        )
      })
      expect(mockEditor.setEditable).toHaveBeenLastCalledWith(!disabled, false)
      expect(onChange).not.toHaveBeenCalled()
      expect(onContentChange).not.toHaveBeenCalled()
    }
    // Content edits still flow through the normal update callback, including
    // intentional clearing; do not fix this by ignoring empty user input.
    const options = mockUseEditor.mock.calls.at(-1)?.[0] as {
      onUpdate: (event: { editor: typeof mockEditor }) => void
    }
    options.onUpdate({ editor: mockEditor })
    expect(onChange).toHaveBeenCalledWith('')
    expect(onContentChange).toHaveBeenCalledWith({ text: '', html: '<p></p>' })
  })

  it('does not autolink typed filenames while still autolinking explicit web URLs', async () => {
    await act(async () => {
      root.render(<TipTapEditor value="" onChange={() => {}} />)
    })
    const defaultOptions = mockUseEditor.mock.calls.at(-1)?.[0] as {
      extensions: AnyExtension[]
    }

    const extensionConfigs = [
      { label: 'TipTapEditor default extensions', extensions: defaultOptions.extensions },
      { label: 'createChatInputExtensions', extensions: createChatInputExtensions() },
    ]

    for (const { label, extensions } of extensionConfigs) {
      const element = document.createElement('div')
      document.body.append(element)
      const coreEditor = new CoreEditor({ element, extensions })
      try {
        const typeOneCharacterAtATime = (text: string) => {
          for (const character of text) {
            coreEditor.view.dispatch(coreEditor.state.tr.insertText(character))
          }
        }
        const collectLinks = () => {
          const links: Array<{ text: string; href: string }> = []
          coreEditor.state.doc.descendants((node) => {
            if (!node.isText || !node.text) return
            const linkMark = node.marks.find((mark) => mark.type.name === 'link')
            if (linkMark && typeof linkMark.attrs.href === 'string') {
              links.push({ text: node.text, href: linkMark.attrs.href })
            }
          })
          return links
        }

        const typedPlainText = 'fix README.md setup.py main.rs open example.com '
        typeOneCharacterAtATime(typedPlainText)
        expect(collectLinks(), label).toEqual([])
        expect(getEditorTextWithMarkdownLinks(coreEditor as unknown as Editor), label).toBe(typedPlainText)

        coreEditor.commands.clearContent()
        const typedUrls = 'visit https://example.com/x and www.example.com '
        typeOneCharacterAtATime(typedUrls)
        expect(collectLinks(), label).toEqual([
          { text: 'https://example.com/x', href: 'https://example.com/x' },
          { text: 'www.example.com', href: 'http://www.example.com' },
        ])
      } finally {
        coreEditor.destroy()
        element.remove()
      }
    }
  })
})
