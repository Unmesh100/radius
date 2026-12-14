import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { PageFocusController } from '@renderer/internal-pages/shared/page-focus'
import type { PrelaunchComposerSnapshot } from '@renderer/internal-pages/chat/prelaunch-composer'

const chatSource = readFileSync(new URL('../../src/renderer/internal-pages/chat/use-chat-composer.tsx', import.meta.url), 'utf8')
const start = chatSource.indexOf('  const completePrelaunchComposerHandoff = React.useCallback(')
const end = chatSource.indexOf('\n  }, [', start)
assert.ok(start >= 0 && end > start)
const handoffSource = chatSource.slice(start, chatSource.indexOf('])', end) + 2)
  .replaceAll(' as BrowserShellRichEditorHandle | null', '')

function prepareHandoff(snapshot: PrelaunchComposerSnapshot | null, controller: PageFocusController, composing = false, leaseActive = false) {
  let focusCalls = 0
  let nativeFocusCalls = 0
  let contents = ''
  let dismissed = false
  let settleComposition: (() => void) | null = null
  const microtasks: Array<() => void> = []
  vm.runInNewContext(handoffSource + '\ncompletePrelaunchComposerHandoff()', {
    React: { useCallback: (callback: () => void) => callback },
    prelaunchHandoffStartedRef: { current: false },
    readPrelaunchComposerSnapshot: () => snapshot,
    editorRef: { current: { commands: {
      setContent(value: string) { contents = value },
      setTextSelection() {},
    }, state: { doc: { content: { size: 10 } } } } },
    focusChatInputRef: { current: () => { focusCalls += 1 } },
    omnibarFocusLeaseRef: { current: { isActive: () => leaseActive } },
    focusPageEditor: () => { nativeFocusCalls += 1 },
    pageFocus: controller,
    editorHtmlFromText: (text: string) => text,
    dismissPrelaunchBootShell: () => { dismissed = true },
    isPrelaunchComposerComposing: () => composing,
    oncePrelaunchCompositionSettled: (callback: () => void) => { settleComposition = callback },
    setPrelaunchSubmit() {},
    window: { queueMicrotask: (callback: () => void) => { microtasks.push(callback) } },
  })
  return {
    flush() { for (const callback of microtasks.splice(0)) callback() },
    settle() { settleComposition?.() },
    result: () => ({ focusCalls, contents, dismissed }),
    nativeFocusCalls: () => nativeFocusCalls,
  }
}

test('actual hydration handoff never focuses an empty, unowned boot input', () => {
  const controller = new PageFocusController(() => true)
  const handoff = prepareHandoff(null, controller)
  handoff.flush()
  assert.deepEqual(handoff.result(), { focusCalls: 0, contents: '', dismissed: true })
  assert.equal(handoff.nativeFocusCalls(), 0)
})

test('actual hydration preserves typed content without stealing focus from search', () => {
  const controller = new PageFocusController(() => true)
  const handoff = prepareHandoff({ text: 'typed draft', selectionStart: 4, selectionEnd: 4, submitRequested: false, focused: true }, controller)
  controller.update({ requestId: 1, targetTabId: 42, target: 'address-bar' })
  handoff.flush()
  assert.deepEqual(handoff.result(), { focusCalls: 0, contents: 'typed draft', dismissed: true })
  assert.equal(handoff.nativeFocusCalls(), 0)
})

test('actual hydration transfers focus only when the boot composer still owns it', () => {
  const controller = new PageFocusController(() => true)
  const handoff = prepareHandoff({ text: 'draft', selectionStart: 5, selectionEnd: 5, submitRequested: false, focused: true }, controller)
  handoff.flush()
  assert.equal(handoff.result().focusCalls, 1)
  assert.equal(handoff.nativeFocusCalls(), 1)
})

test('IME-delayed hydration cannot override a newer search request', () => {
  const controller = new PageFocusController(() => true)
  const handoff = prepareHandoff({ text: '文字', selectionStart: 2, selectionEnd: 2, submitRequested: false, focused: true }, controller, true)
  controller.update({ requestId: 1, targetTabId: 42, target: 'address-bar' })
  handoff.settle()
  handoff.flush()
  assert.deepEqual(handoff.result(), { focusCalls: 0, contents: '文字', dismissed: true })
  assert.equal(handoff.nativeFocusCalls(), 0)
})

test('typing remains in search across editor readiness and stale Cmd+E delivery', () => {
  let documentFocused = false
  let destination: 'search' | 'chat' = 'search'
  const input = { search: '', chat: '' }
  const type = (text: string) => { input[destination] += text }
  const controller = new PageFocusController(() => documentFocused)
  controller.update({ requestId: 1, targetTabId: 42, target: 'chat-composer' })
  controller.update({ requestId: 2, targetTabId: 42, target: 'address-bar' })
  type('fast ')
  controller.bind(() => { destination = 'chat'; return true })
  controller.update({ requestId: 1, targetTabId: 42, target: 'chat-composer' })
  controller.flush()
  type('typing')
  assert.deepEqual(input, { search: 'fast typing', chat: '' })
  documentFocused = true
  controller.update({ requestId: 3, targetTabId: 42, target: 'chat-composer' })
  type('intentional chat')
  assert.equal(input.chat, 'intentional chat')
})

for (const owner of ['blurred', 'omnibar'] as const) test(`hydration retains the latest draft without focusing while ${owner}`, () => {
  const controller = new PageFocusController(() => owner !== 'blurred')
  const snapshot = { text: 'before', selectionStart: 6, selectionEnd: 6, submitRequested: false, focused: true }
  const handoff = prepareHandoff(snapshot, controller, true, owner === 'omnibar')
  snapshot.text = 'before文字'
  handoff.settle(); handoff.flush()
  assert.equal(handoff.result().contents, 'before文字')
  assert.equal(handoff.result().focusCalls, 0)
  assert.equal(handoff.nativeFocusCalls(), 0)
})
