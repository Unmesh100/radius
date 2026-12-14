// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@inspector/ui', async () => {
  const ReactModule = await import('react')
  const Icon = (props: React.HTMLAttributes<HTMLSpanElement>) => ReactModule.createElement('span', props)
  return {
    Button: ReactModule.forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement>>(
      (props, ref) => ReactModule.createElement('button', { ...props, ref }),
    ),
    Claude: Icon,
    Cursor: Icon,
    OpenAI: Icon,
    Radius: Icon,
    ZLM: Icon,
    cn: (...values: unknown[]) => values.flat(Infinity).filter((value) => typeof value === 'string').join(' '),
  }
})

vi.mock('../TipTapEditor', async () => {
  const ReactModule = await import('react')
  return {
    TipTapEditor: ({ value, htmlValue, onChange, onContentChange, onEditorReady, onKeyDown }: {
      value: string
      htmlValue?: string
      onChange: (value: string) => void
      onContentChange?: (content: { text: string; html: string }) => void
      onEditorReady?: (editor: unknown) => void
      onKeyDown?: (event: KeyboardEvent) => void
    }) => {
      const valueRef = ReactModule.useRef(value)
      const htmlRef = ReactModule.useRef(htmlValue ?? '')
      const textareaRef = ReactModule.useRef<HTMLTextAreaElement | null>(null)
      const callbacksRef = ReactModule.useRef({ onChange, onContentChange })
      valueRef.current = value
      htmlRef.current = htmlValue ?? htmlRef.current
      callbacksRef.current = { onChange, onContentChange }

      const editor = ReactModule.useMemo(() => ({
        state: {
          selection: {
            get empty() {
              const textarea = textareaRef.current
              return !textarea || textarea.selectionStart === textarea.selectionEnd
            },
          },
        },
        view: {
          endOfTextblock: (direction: 'up' | 'down') => {
            const textarea = textareaRef.current
            const text = valueRef.current
            const position = textarea?.selectionStart ?? text.length
            return direction === 'up'
              ? !text.slice(0, position).includes('\n')
              : !text.slice(position).includes('\n')
          },
        },
        getText: () => valueRef.current,
        getHTML: () => htmlRef.current,
        commands: {
          setContent: (content: string, options?: { emitUpdate?: boolean }) => {
            const element = document.createElement('div')
            element.innerHTML = content
            const nextText = element.textContent ?? ''
            valueRef.current = nextText
            htmlRef.current = content
            if (options?.emitUpdate !== false) {
              callbacksRef.current.onChange(nextText)
              callbacksRef.current.onContentChange?.({ text: nextText, html: content })
            }
            return true
          },
          focus: () => { textareaRef.current?.focus(); return true },
        },
        can: () => ({ undo: () => false, redo: () => false }),
      }), [])

      ReactModule.useEffect(() => {
        onEditorReady?.(editor)
      }, [editor, onEditorReady])

      return ReactModule.createElement('textarea', {
        ref: textareaRef,
        'aria-label': 'Chat input',
        value,
        onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => {
          const nextValue = event.target.value
          valueRef.current = nextValue
          htmlRef.current = nextValue
          onChange(nextValue)
          onContentChange?.({ text: nextValue, html: nextValue })
        },
        onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => onKeyDown?.(event.nativeEvent),
      })
    },
  }
})

import { BackgroundTasksStrip } from '../../agent-items/BackgroundTasksStrip'
import { ChatInput } from '../ChatInput'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

class TestResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

describe('ChatInput runtime controls', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    vi.stubGlobal('ResizeObserver', TestResizeObserver)
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    })
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('shows a failed file steer and allows retry, while blocked context disables click and keyboard steering', async () => {
    const onSteer = vi.fn()
    const render = async (blocked: boolean) => act(async () => {
      root.render(<ChatInput value="" onChange={() => {}} isStreaming queue={{
        messages: [{ id: 'file', text: 'Inspect screen.mov',
          steerError: 'Attachment is no longer readable: screen.mov',
          ...(blocked ? { steerBlockedReason: 'mentions require a new turn' } : {}),
        }], onSteer,
      }} />)
    })
    await render(false)
    expect(container.querySelector('[role="status"]')?.textContent).toContain('screen.mov')
    const button = container.querySelector<HTMLButtonElement>('[aria-label="Steer with queued message"]')!
    expect(button.disabled).toBe(false)
    await act(async () => { button.click() })
    expect(onSteer).toHaveBeenCalledExactlyOnceWith('file')
    onSteer.mockClear()
    await render(true)
    expect(button.disabled).toBe(true)
    await act(async () => {
      button.click()
      container.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }))
    })
    expect(onSteer).not.toHaveBeenCalled()
    expect(container.querySelector('[role="status"]')?.textContent).toContain('mentions require a new turn')
  })

  it('submits a selected-text attachment with an empty editor on Enter', async () => {
    const onSendWithContent = vi.fn()

    await act(async () => {
      root.render(
        <ChatInput
          value=""
          onChange={() => {}}
          attachments={{
            items: [{
              id: 'quote-1',
              kind: 'quote',
              title: 'selected context',
              countsForSubmit: true,
            }],
          }}
          editor={{ onSendWithContent }}
        />,
      )
    })

    const input = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Chat input"]')
    expect(input).not.toBeNull()
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      }))
    })

    expect(onSendWithContent).toHaveBeenCalledWith({ text: '', html: '' })
  })

  it('uses one roomier card primitive for selected text and image attachments', async () => {
    await act(async () => {
      root.render(
        <ChatInput
          value=""
          onChange={() => {}}
          attachments={{
            items: [
              {
                id: 'quote-1',
                kind: 'quote',
                title: 'selected context',
              },
              {
                id: 'image-1',
                kind: 'image',
                alt: 'Screenshot.png',
                previewUrl: 'data:image/png;base64,preview',
              },
            ],
          }}
        />,
      )
    })

    const cards = Array.from(container.querySelectorAll<HTMLElement>('[data-attachment-card="true"]'))
    expect(cards).toHaveLength(2)
    for (const card of cards) {
      expect(card.className).toContain('w-[220px]')
      expect(card.className).toContain('max-w-full')
      expect(card.className).not.toContain('min-h-14')
      expect(card.className).toContain('gap-3')
      expect(card.className).toContain('rounded-2xl')
      expect(card.className).toContain('bg-[var(--chat-attachment-card-bg,#f5f5f5)]')
      expect(card.className).not.toContain('bg-[var(--chat-surface-muted,#f5f5f5)]')
      expect(card.className).not.toContain('bg-neutral-100')
      expect(card.className).not.toContain('dark:bg-neutral-800')
      expect(card.className).toContain('px-3')
      expect(card.className).toContain('py-2')
      expect(card.className).toContain('shadow-none')
      expect(card.className).not.toContain('shadow-[0_2px_8px_rgba(15,23,42,0.13)]')
      expect(card.querySelector('[data-attachment-card-leading="true"]')?.className)
        .toContain('h-10 w-10')
      expect(card.querySelector('[data-attachment-card-leading="true"]')?.className)
        .toContain('bg-[var(--chat-attachment-icon-bg,#fff)]')
      expect(card.querySelector('[data-attachment-card-title="true"]')?.className)
        .toContain('text-[15px]')
      expect(card.querySelector('[data-attachment-card-title="true"]')?.className)
        .not.toContain('leading-5')
      expect(card.querySelector('[data-attachment-card-subtitle="true"]')?.className)
        .toContain('text-sm')
      expect(card.querySelector('[data-attachment-card-subtitle="true"]')?.className)
        .not.toContain('leading-5')
    }
  })

  it('uses the chat-reference geometry without shadows for side-chat page chips', async () => {
    await act(async () => {
      root.render(
        <ChatInput
          value=""
          onChange={() => {}}
          attachments={{
            items: [
              {
                id: 'page-1',
                kind: 'page',
                title: 'Radius Chat conversation',
                subtitle: 'radius://chat/conversation-1',
                icon: <span aria-hidden="true">R</span>,
              },
              {
                id: 'page-2',
                kind: 'page',
                title: 'Docs',
                subtitle: 'docs.example.com',
                icon: <span aria-hidden="true">D</span>,
              },
            ],
          }}
        />,
      )
    })

    const pageCards = Array.from(container.querySelectorAll<HTMLElement>('.group\\/reference'))
    expect(pageCards).toHaveLength(2)
    for (const pageCard of pageCards) {
      expect(pageCard.className).toContain('w-[220px]')
      expect(pageCard.className).toContain('max-w-full')
      expect(pageCard.className).toContain('px-3')
      expect(pageCard.className).toContain('py-2')
      expect(pageCard.className).toContain('bg-[var(--chat-attachment-card-bg,#f5f5f5)]')
      expect(pageCard.className).not.toContain('bg-[var(--chat-surface-muted,#f5f5f5)]')
      expect(pageCard.className).not.toContain('bg-neutral-100')
      expect(pageCard.className).not.toContain('dark:bg-neutral-800')
      expect(pageCard.className).toContain('shadow-none')
      expect(pageCard.className).toContain('dark:shadow-none')
      expect(pageCard.className).not.toContain('shadow-[0_1px_2px_rgba(15,23,42,0.06)]')
      expect(pageCard.hasAttribute('data-attachment-card')).toBe(true)
      expect(pageCard.querySelector('[data-attachment-card-leading="true"]')?.className)
        .toContain('bg-[var(--chat-attachment-icon-bg,#fff)]')
    }
  })

  it('renders activity and queued messages in one above-composer stack', async () => {
    await act(async () => {
      root.render(
        <ChatInput
          value=""
          onChange={() => {}}
          activityContent={<div data-testid="plan-progress">Step 2 / 3</div>}
          queue={{
            messages: [{ id: 'queued-1', text: 'Run the verification suite' }],
          }}
        />,
      )
    })

    const aboveComposerStack = container.querySelector<HTMLElement>('[data-chat-above-composer-stack]')
    const inputDropZone = container.querySelector<HTMLElement>('[data-chat-input-drop-zone]')
    const activity = container.querySelector<HTMLElement>('[data-chat-composer-activity]')
    const queuedMessage = container.querySelector<HTMLElement>('[data-chat-queued-message]')
    const inputShellAnchor = container.querySelector<HTMLElement>('[data-chat-input-shell-anchor]')
    const inputBacking = container.querySelector<HTMLElement>('[data-chat-input-backing]')
    const inputShell = container.querySelector<HTMLElement>('[data-chat-input-shell]')

    expect(aboveComposerStack).not.toBeNull()
    expect(inputDropZone?.className).toContain('pointer-events-none')
    expect(activity).not.toBeNull()
    expect(queuedMessage).not.toBeNull()
    expect(aboveComposerStack?.className).toContain('relative')
    expect(aboveComposerStack?.className).toContain('pointer-events-none')
    expect(aboveComposerStack?.className).not.toContain('pointer-events-auto')
    expect(queuedMessage?.parentElement?.className).toContain('pointer-events-auto')
    expect(aboveComposerStack?.className).not.toContain('absolute')
    expect(aboveComposerStack?.className).not.toContain('bottom-full')
    expect(aboveComposerStack?.contains(activity)).toBe(true)
    expect(aboveComposerStack?.contains(queuedMessage)).toBe(true)
    expect(activity?.compareDocumentPosition(queuedMessage as Node) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy()
    expect(inputShellAnchor?.contains(inputBacking)).toBe(true)
    expect(inputShellAnchor?.contains(inputShell)).toBe(true)
    expect(inputShell?.className).toContain('pointer-events-auto')
    expect(inputShellAnchor?.contains(aboveComposerStack)).toBe(false)
  })

  it('previews background commands on hover and keeps clicked commands open until dismissed', async () => {
    await act(async () => root.render(
      <ChatInput value="" onChange={() => {}} activityContent={
        <BackgroundTasksStrip
          tasks={[{ key: 'render', taskId: 'render', label: 'Render video', isSubagent: false }]}
          onStopTask={async () => 'stopped'}
        />
      } />,
    ))
    const strip = container.querySelector<HTMLElement>('[data-background-tasks-strip]')!
    const summary = strip.querySelector<HTMLButtonElement>('button')!
    const movePointer = (type: string, target: Element, relatedTarget: Element | null) =>
      act(async () => target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, pointerType: 'mouse', relatedTarget,
      })))

    expect(summary.getAttribute('aria-expanded')).toBe('false')
    expect(summary.textContent).toBe('1 background command')
    expect(strip.querySelector('ol')?.closest('[inert]')).not.toBeNull()
    await movePointer('pointerover', summary, null)
    expect(summary.getAttribute('aria-expanded')).toBe('true')
    expect(strip.querySelector('ol')?.closest('[inert]')).toBeNull()
    const command = strip.querySelector<HTMLButtonElement>('ol button')!
    expect(command.textContent).toBe('Render video')
    expect(strip.querySelector('svg')).toBeNull()
    await movePointer('pointerout', summary, command)
    expect(summary.getAttribute('aria-expanded')).toBe('true')
    await movePointer('pointerout', command, container)
    expect(summary.getAttribute('aria-expanded')).toBe('false')

    await act(async () => summary.click())
    await movePointer('pointerover', summary, null)
    await movePointer('pointerout', summary, container)
    expect(summary.getAttribute('aria-expanded')).toBe('true')
    await act(async () => {
      const stopButton = strip.querySelector<HTMLButtonElement>('ol button')!
      stopButton.focus()
      stopButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(summary.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(summary)
  })

  it('shows the plan suggestion when there is no above-composer activity', async () => {
    await act(async () => {
      root.render(
        <ChatInput
          value="make a plan for this change"
          onChange={() => {}}
          activityContent={null}
          providers={{
            value: 'agent',
            presentation: 'plan-toggle',
            options: [
              { id: 'agent', label: 'Agent' },
              { id: 'plan', label: 'Plan' },
            ],
          }}
        />,
      )
    })

    expect(container.textContent).toContain('to use Plan Mode')
    expect(container.querySelector('[data-chat-above-composer-stack]')).toBeNull()
  })

  it('keeps context before the grouped runtime controls and toggles Fast without changing model', async () => {
    const onSpeed = vi.fn()
    const onModel = vi.fn()
    const options = [{ id: 'model', label: 'Model' }]
    await act(async () => root.render(
      <ChatInput
        value="" onChange={() => {}}
        projectContext={{ picker: { icon: '+', ariaLabel: 'Add context', onClick: vi.fn() } }}
        models={{ value: 'model', options, onChange: onModel, groups: [{ id: 'provider', label: 'Provider', options }] }}
        speed={{ value: 'standard', onChange: onSpeed, options: [
          { id: 'standard', label: 'Standard' }, { id: 'fast', label: 'Fast' },
        ] }}
      />,
    ))
    const context = container.querySelector('.chat-input-toolbar-leading [aria-label="Add context"]')!
    const speed = container.querySelector<HTMLButtonElement>('.chat-input-toolbar-trailing [aria-label="Fast"]')!
    const model = container.querySelector('.chat-input-toolbar-trailing [aria-label="Select model"]')!
    expect(context.compareDocumentPosition(speed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(speed.compareDocumentPosition(model) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(speed.getAttribute('aria-pressed')).toBe('false')
    await act(async () => speed.click())
    expect(onSpeed).toHaveBeenLastCalledWith('fast')
    expect(speed.getAttribute('aria-pressed')).toBe('true')
    await act(async () => speed.click())
    expect(onSpeed).toHaveBeenLastCalledWith('standard')
    expect(onModel).not.toHaveBeenCalled()
  })

  it('selects effort from the T3 menu and updates the composer label', async () => {
    const onChange = vi.fn()
    await act(async () => root.render(<ChatInput value="" onChange={() => {}}
      models={{ value: 'model', options: [{ id: 'model', label: 'Model' }],
        groups: [{ id: 'provider', label: 'Provider', options: [{ id: 'model', label: 'Model' }] }] }}
      intelligence={{ value: 'low', options: [{ id: 'low', label: 'Low' },
        { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }], onChange }} />))
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Reasoning effort"]')?.click())
    await act(async () => {
      const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')).find(el => el.textContent === 'Medium')
      item?.click()
    })
    expect(onChange).toHaveBeenCalledWith('medium')
    expect(container.querySelector('[aria-label="Reasoning effort"]')?.textContent).toContain('Medium')
    expect(container.querySelector('[aria-label="Reasoning effort"]')?.getAttribute('aria-expanded')).toBe('false')
  })

  it('opens the effort picker without cycling the selected level', async () => {
    const onIntelligenceChange = vi.fn()

    await act(async () => {
      root.render(
        <ChatInput
          value=""
          onChange={() => {}}
          models={{
            value: 'claude-code/opus-5',
            options: [{ id: 'claude-code/opus-5', label: 'Opus 5' }],
            groups: [{
              id: 'claude-code',
              label: 'Claude Code',
              options: [{ id: 'claude-code/opus-5', label: 'Opus 5' }],
            }],
            enableShortcut: true,
          }}
          intelligence={{
            value: 'xhigh',
            options: [
              { id: 'off', label: 'Off' },
              { id: 'low', label: 'Low' },
              { id: 'medium', label: 'Medium' },
              { id: 'high', label: 'High' },
              { id: 'xhigh', label: 'Extra High' },
              { id: 'max', label: 'Max' },
            ],
            onChange: onIntelligenceChange,
          }}
        />,
      )
    })

    expect(container.querySelector('button[aria-label="Reasoning effort"]')?.textContent).toContain('Extra High')

    await act(async () => {
      const input = container.querySelector('textarea')!
      input.focus()
      input.dispatchEvent(new KeyboardEvent('keydown', {
        key: 't',
        code: 'KeyT',
        altKey: true,
        bubbles: true,
        cancelable: true,
      }))
    })

    expect(onIntelligenceChange).not.toHaveBeenCalled()
    expect(container.querySelector('button[aria-label="Reasoning effort"]')?.textContent).toContain('Extra High')
    expect(document.querySelector('[role="menu"][data-open]')).not.toBeNull()
    expect(document.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent).toBe('Extra High')
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!
    expect(menu).not.toBeNull()
    await act(async () => {
      menu.focus()
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onIntelligenceChange).not.toHaveBeenCalled()
    expect(container.querySelector('button[aria-label="Reasoning effort"]')?.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(container.querySelector('textarea'))
  })

  it('cycles through prompt history and restores the scratch draft', async () => {
    function Harness() {
      const [value, setValue] = React.useState('unfinished draft')
      return (
        <ChatInput
          value={value}
          onChange={setValue}
          promptHistory={{
            scopeKey: 'conversation-1',
            entries: [
              { id: 'first', text: 'first prompt' },
              { id: 'second', text: 'second prompt' },
            ],
          }}
        />
      )
    }

    await act(async () => root.render(<Harness />))
    const input = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Chat input"]')

    const press = async (key: string) => {
      await act(async () => {
        input?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      })
    }

    await press('ArrowUp')
    expect(input?.value).toBe('second prompt')
    await press('ArrowUp')
    expect(input?.value).toBe('first prompt')
    await press('ArrowDown')
    expect(input?.value).toBe('second prompt')
    await press('ArrowDown')
    expect(input?.value).toBe('unfinished draft')
  })

  it('edits the newest queued message before navigating prompt history', async () => {
    const onEdit = vi.fn()

    await act(async () => {
      root.render(
        <ChatInput
          value=""
          onChange={() => {}}
          queue={{
            messages: [
              { id: 'queued-first', text: 'first' },
              { id: 'queued-last', text: 'last' },
            ],
            onEdit,
          }}
          promptHistory={{
            scopeKey: 'conversation-1',
            entries: [{ id: 'history', text: 'sent prompt' }],
          }}
        />,
      )
    })

    const input = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Chat input"]')
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'ArrowUp',
        bubbles: true,
        cancelable: true,
      }))
      input?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'ArrowUp',
        repeat: true,
        bubbles: true,
        cancelable: true,
      }))
    })

    expect(onEdit).toHaveBeenCalledTimes(1)
    expect(onEdit).toHaveBeenCalledWith('queued-last')
  })

  it('recalls only one queued message until that edited draft is submitted', async () => {
    const editedIds: string[] = []

    function Harness() {
      const [value, setValue] = React.useState('')
      const [messages, setMessages] = React.useState([
        { id: 'queued-first', text: 'hey' },
        { id: 'queued-last', text: 'what is this' },
      ])
      return (
        <ChatInput
          value={value}
          onChange={setValue}
          queue={{
            messages,
            onEdit: (id) => {
              editedIds.push(id)
              const message = messages.find((candidate) => candidate.id === id)
              if (message) {
                setValue((current) => [message.text, current].filter(Boolean).join('\n'))
              }
              setMessages((current) => current.filter((message) => message.id !== id))
            },
          }}
        />
      )
    }

    await act(async () => root.render(<Harness />))
    const input = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Chat input"]')

    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'ArrowUp',
        bubbles: true,
        cancelable: true,
      }))
    })
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'ArrowUp',
        bubbles: true,
        cancelable: true,
      }))
    })

    expect(editedIds).toEqual(['queued-last'])
    expect(input?.value).toBe('what is this')
  })

  it('leaves multiline interior arrow keys to native caret movement', async () => {
    const onEdit = vi.fn()

    function Harness() {
      const [value, setValue] = React.useState('first line\nsecond line\nthird line')
      return (
        <ChatInput
          value={value}
          onChange={setValue}
          queue={{
            messages: [{ id: 'queued-last', text: 'queued prompt' }],
            onEdit,
          }}
          promptHistory={{
            scopeKey: 'conversation-1',
            entries: [{ id: 'history', text: 'history prompt' }],
          }}
        />
      )
    }

    await act(async () => root.render(<Harness />))
    const input = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Chat input"]')
    input?.setSelectionRange(14, 14)

    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'ArrowUp',
        bubbles: true,
        cancelable: true,
      }))
      input?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        bubbles: true,
        cancelable: true,
      }))
    })

    expect(onEdit).not.toHaveBeenCalled()
    expect(input?.value).toBe('first line\nsecond line\nthird line')

    input?.setSelectionRange(3, 3)
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'ArrowUp',
        bubbles: true,
        cancelable: true,
      }))
    })
    expect(onEdit).toHaveBeenCalledWith('queued-last')
  })

  it('only enables the edit action for the newest queued message', async () => {
    const onEdit = vi.fn()

    await act(async () => {
      root.render(
        <ChatInput
          value=""
          onChange={() => {}}
          queue={{
            messages: [
              { id: 'queued-first', text: 'first' },
              { id: 'queued-last', text: 'last' },
            ],
            onEdit,
          }}
        />,
      )
    })

    const rows = container.querySelectorAll<HTMLElement>('[data-chat-queued-message]')
    await act(async () => {
      rows[0]?.querySelector<HTMLButtonElement>('button[aria-label="Queued message actions"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(container.querySelector<HTMLButtonElement>('[data-chat-queued-message-edit]')?.disabled).toBe(true)

    await act(async () => {
      rows[1]?.querySelector<HTMLButtonElement>('button[aria-label="Queued message actions"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    const editButton = container.querySelector<HTMLButtonElement>('[data-chat-queued-message-edit]')
    expect(editButton?.disabled).toBe(false)
    await act(async () => {
      editButton?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(onEdit).toHaveBeenCalledWith('queued-last')

    await act(async () => {
      rows[1]?.querySelector<HTMLButtonElement>('button[aria-label="Queued message actions"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(container.querySelector<HTMLButtonElement>('[data-chat-queued-message-edit]')?.disabled).toBe(true)
  })

  it('resets history navigation after the user edits a recalled prompt', async () => {
    function Harness() {
      const [value, setValue] = React.useState('')
      return (
        <ChatInput
          value={value}
          onChange={setValue}
          promptHistory={{
            scopeKey: 'conversation-1',
            entries: [
              { id: 'first', text: 'first prompt' },
              { id: 'second', text: 'second prompt' },
            ],
          }}
        />
      )
    }

    await act(async () => root.render(<Harness />))
    const input = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Chat input"]')

    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'ArrowUp',
        bubbles: true,
        cancelable: true,
      }))
    })
    expect(input?.value).toBe('second prompt')

    await act(async () => {
      if (!input) return
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      setter?.call(input, 'edited prompt')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(input?.value).toBe('edited prompt')

    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'ArrowUp',
        bubbles: true,
        cancelable: true,
      }))
    })
    expect(input?.value).toBe('second prompt')
  })

  describe('Enter while a turn is running', () => {
    type StreamingHandlers = {
      onQueueWithContent: ReturnType<typeof vi.fn>
      onSteerWithContent: ReturnType<typeof vi.fn>
      onQueuedSteer: ReturnType<typeof vi.fn>
    }

    async function renderStreamingComposer(options: {
      enterDuringTurn?: 'queue' | 'steer'
      value?: string
      queued?: boolean
      disabled?: boolean
      sendDisabled?: boolean
      sendBlocked?: boolean
    } = {}): Promise<StreamingHandlers & { input: HTMLTextAreaElement }> {
      const handlers: StreamingHandlers = {
        onQueueWithContent: vi.fn(),
        onSteerWithContent: vi.fn(),
        onQueuedSteer: vi.fn(),
      }
      await act(async () => {
        root.render(
          <ChatInput
            value={options.value ?? 'follow-up'}
            onChange={() => {}}
            isStreaming
            disabled={options.disabled}
            sendDisabled={options.sendDisabled}
            onStop={() => {}}
            enterDuringTurn={options.enterDuringTurn}
            queue={options.queued
              ? { messages: [{ id: 'queued-1', text: 'already queued' }], onSteer: handlers.onQueuedSteer }
              : false}
            editor={{
              onQueueWithContent: handlers.onQueueWithContent,
              onSteerWithContent: handlers.onSteerWithContent,
              isSendBlocked: () => options.sendBlocked === true,
            }}
          />,
        )
      })
      const input = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Chat input"]')
      expect(input).not.toBeNull()
      return { ...handlers, input: input as HTMLTextAreaElement }
    }

    async function pressEnter(input: HTMLTextAreaElement, init: KeyboardEventInit = {}) {
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
          ...init,
        }))
      })
    }

    it('steers on Enter and queues on ⌘Enter by default', async () => {
      const { input, onQueueWithContent, onSteerWithContent } = await renderStreamingComposer()

      await pressEnter(input)
      expect(onSteerWithContent).toHaveBeenCalledTimes(1)
      expect(onQueueWithContent).not.toHaveBeenCalled()

      await pressEnter(input, { metaKey: true })
      expect(onQueueWithContent).toHaveBeenCalledTimes(1)
      expect(onSteerWithContent).toHaveBeenCalledTimes(1)
    })

    it.each(['MacIntel', 'Win32'])('does not send a held approval key after its card disappears on %s', async (platform) => {
      vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform)
      const { input, onQueueWithContent, onSteerWithContent } = await renderStreamingComposer()
      await pressEnter(input, { repeat: true, metaKey: platform === 'MacIntel', ctrlKey: platform === 'Win32' })
      expect(onQueueWithContent).not.toHaveBeenCalled()
      expect(onSteerWithContent).not.toHaveBeenCalled()
      expect(input.value).toBe('follow-up')
      const send = vi.fn()
      await act(async () => root.render(<ChatInput value="follow-up" onChange={() => {}} editor={{ onSendWithContent: send }} />))
      await pressEnter(input, { repeat: true, metaKey: platform === 'MacIntel', ctrlKey: platform === 'Win32' })
      expect(send).not.toHaveBeenCalled()
      await pressEnter(input, { metaKey: platform === 'MacIntel', ctrlKey: platform === 'Win32' })
      expect(send).toHaveBeenCalledTimes(1)
    })

    it('uses Ctrl+Enter for the opposite action on Windows and ignores IME Enter', async () => {
      vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
      const { input, onQueueWithContent, onSteerWithContent } = await renderStreamingComposer({ enterDuringTurn: 'queue' })
      await pressEnter(input, { isComposing: true })
      expect(onQueueWithContent).not.toHaveBeenCalled()
      await pressEnter(input, { ctrlKey: true })
      expect(onSteerWithContent).toHaveBeenCalledTimes(1)
      await pressEnter(input, { metaKey: true })
      expect(onSteerWithContent).toHaveBeenCalledTimes(1)
    })

    it('swaps the keys when the setting prefers queueing', async () => {
      const { input, onQueueWithContent, onSteerWithContent } = await renderStreamingComposer({
        enterDuringTurn: 'queue',
      })

      await pressEnter(input)
      expect(onQueueWithContent).toHaveBeenCalledTimes(1)
      expect(onSteerWithContent).not.toHaveBeenCalled()

      await pressEnter(input, { metaKey: true })
      expect(onSteerWithContent).toHaveBeenCalledTimes(1)
      expect(onQueueWithContent).toHaveBeenCalledTimes(1)
    })

    it('updates the same mounted composer when the preference changes', async () => {
      const queued = await renderStreamingComposer({ enterDuringTurn: 'queue' })
      await pressEnter(queued.input)
      expect(queued.onQueueWithContent).toHaveBeenCalledTimes(1)

      const steered = await renderStreamingComposer({ enterDuringTurn: 'steer' })
      expect(steered.input).toBe(queued.input)
      await pressEnter(steered.input)
      expect(steered.onSteerWithContent).toHaveBeenCalledTimes(1)
      expect(steered.onQueueWithContent).not.toHaveBeenCalled()
    })

    it.each(['queue', 'steer'] as const)('respects send guards in %s mode', async (enterDuringTurn) => {
      for (const guard of ['disabled', 'sendDisabled', 'sendBlocked'] as const) {
        const handlers = await renderStreamingComposer({ enterDuringTurn, [guard]: true })
        await pressEnter(handlers.input)
        await pressEnter(handlers.input, { metaKey: true })
        expect(handlers.onQueueWithContent).not.toHaveBeenCalled()
        expect(handlers.onSteerWithContent).not.toHaveBeenCalled()
      }
    })

    it.each(['queue', 'steer'] as const)('leaves Shift/Ctrl/Alt-modified Enter alone in %s mode', async (enterDuringTurn) => {
      const { input, onQueueWithContent, onSteerWithContent } = await renderStreamingComposer({
        enterDuringTurn,
      })

      await pressEnter(input, { shiftKey: true })
      await pressEnter(input, { shiftKey: true, metaKey: true })
      await pressEnter(input, { ctrlKey: true })
      await pressEnter(input, { altKey: true })
      await pressEnter(input, { metaKey: true, ctrlKey: true })
      await pressEnter(input, { metaKey: true, altKey: true })
      expect(onQueueWithContent).not.toHaveBeenCalled()
      expect(onSteerWithContent).not.toHaveBeenCalled()
    })

    it.each(['queue', 'steer'] as const)('makes the send button and its hint follow %s mode', async (enterDuringTurn) => {
      const { onQueueWithContent, onSteerWithContent } = await renderStreamingComposer({
        enterDuringTurn,
      })

      const label = enterDuringTurn === 'steer' ? 'Steer message' : 'Queue message'
      const sendButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
      expect(sendButton).not.toBeNull()
      expect(sendButton?.title).toBe(enterDuringTurn === 'steer'
        ? 'Enter to steer now · ⌘ Enter to queue for later'
        : 'Enter to queue for later · ⌘ Enter to steer now')
      await act(async () => { sendButton?.click() })
      expect(enterDuringTurn === 'steer' ? onSteerWithContent : onQueueWithContent).toHaveBeenCalledTimes(1)
      expect(enterDuringTurn === 'steer' ? onQueueWithContent : onSteerWithContent).not.toHaveBeenCalled()
    })

    it.each(['queue', 'steer'] as const)('still sends an idle chat in %s mode', async (enterDuringTurn) => {
      const onSendWithContent = vi.fn()
      const onQueueWithContent = vi.fn()
      const onSteerWithContent = vi.fn()
      await act(async () => {
        root.render(<ChatInput value="new message" onChange={() => {}} enterDuringTurn={enterDuringTurn}
          editor={{ onSendWithContent, onQueueWithContent, onSteerWithContent }} />)
      })
      const input = container.querySelector<HTMLTextAreaElement>('textarea')!
      await pressEnter(input)
      await pressEnter(input, { metaKey: true })
      expect(onSendWithContent).toHaveBeenCalledTimes(2)
      expect(onQueueWithContent).not.toHaveBeenCalled()
      expect(onSteerWithContent).not.toHaveBeenCalled()
    })

    it.each(['queue', 'steer'] as const)('keeps the stop button with an empty composer in %s mode', async (enterDuringTurn) => {
      await renderStreamingComposer({ enterDuringTurn, value: '' })
      expect(container.querySelector('button[aria-label="Stop run"]')).not.toBeNull()
    })

    it('steers the next queued message on the steer key when the composer is empty', async () => {
      const steerMode = await renderStreamingComposer({ enterDuringTurn: 'steer', value: '', queued: true })
      await pressEnter(steerMode.input)
      expect(steerMode.onQueuedSteer).toHaveBeenCalledWith('queued-1')

      const queueMode = await renderStreamingComposer({ enterDuringTurn: 'queue', value: '', queued: true })
      await pressEnter(queueMode.input)
      expect(queueMode.onQueuedSteer).not.toHaveBeenCalled()
      await pressEnter(queueMode.input, { metaKey: true })
      expect(queueMode.onQueuedSteer).toHaveBeenCalledWith('queued-1')
    })
  })
})
