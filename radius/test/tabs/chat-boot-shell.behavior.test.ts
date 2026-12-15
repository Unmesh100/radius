import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { JSDOM } from 'jsdom'

import type { ChatCreationSeed } from '../../src/shared/chat/chat-creation-seed'
import type { NewtabPresentationSeed } from '../../src/shared/internal-pages/newtab-presentation-seed'

// The chat boot shell is the static first frame painted before React loads.
// It must already show the runtime the tab will settle on (model, effort,
// speed, permission mode, focus hint) and the settled start screen, so the
// app's hydration does not visibly change the composer.

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.includes('?inline') || /\.(png|svg)(\?.*)?$/.test(specifier)) {
      return {
        shortCircuit: true,
        url: `data:text/javascript,export default ${JSON.stringify('data:image/svg+xml;base64,test')}`,
      }
    }
    const resolved = nextResolve(specifier, context)
    // Under a sync resolve hook, workspace packages without "type": "module"
    // resolve as CommonJS; their ESM TypeScript sources must load as modules.
    if (specifier.startsWith('@inspector/') && resolved.format === 'commonjs') {
      return { ...resolved, format: 'module' }
    }
    return resolved
  },
})

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'radius://newtab/' })
const globals = globalThis as Record<string, unknown>
for (const key of ['window', 'document', 'HTMLElement', 'HTMLImageElement', 'HTMLTextAreaElement', 'Node', 'Event', 'KeyboardEvent']) {
  globals[key] = (dom.window as unknown as Record<string, unknown>)[key]
}
globals.requestAnimationFrame = (callback: () => void) => setTimeout(callback, 0)
globals.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)

const { mountChatBootShell } = await import('../../src/renderer/internal-pages/chat/boot-shell')

function seed(runtime: Partial<NewtabPresentationSeed['runtime']> = {}, selection: Partial<NewtabPresentationSeed['runtime']['selection']> = {}): NewtabPresentationSeed {
  return {
    schemaVersion: 1,
    generation: 'g1',
    profile: { id: 'p', colorId: 'blue', colorHex: '#3366ff', offTheRecord: false },
    runtime: {
      selection: {
        provider: 'claude-code',
        model: 'sonnet',
        intelligenceLevel: 'high',
        speed: 'standard',
        permissionMode: 'default',
        ...selection,
      } as NewtabPresentationSeed['runtime']['selection'],
      modelLabel: 'Sonnet',
      intelligenceLabel: 'High',
      intelligenceBars: 3,
      intelligenceTotalBars: 4,
      showIntelligence: true,
      showSpeed: false,
      ...runtime,
    },
  }
}

function creationSeed(defaultBrowserPrompt: ChatCreationSeed['defaultBrowserPrompt']): ChatCreationSeed {
  return { version: 1, generation: 'c1', project: null, branch: null, defaultBrowserPrompt }
}

function mount(options: Parameters<typeof mountChatBootShell>[0]): Element {
  // Each mount replaces the previous shell element (mount is a no-op while one
  // is present); dismissal is one-shot per page, so it is not used here.
  document.body.innerHTML = ''
  mountChatBootShell(options)
  const shell = document.body.firstElementChild
  assert.ok(shell, 'boot shell mounted')
  return shell
}

function label(shell: Element, ariaLabel: string): string | undefined {
  return shell.querySelector(`[aria-label="${ariaLabel}"] .t3-control-label`)?.textContent ?? undefined
}

test('boot shell shows the seeded model, effort and focus hint', () => {
  const shell = mount({ startSurface: true, presentationSeed: seed() })
  assert.equal(label(shell, 'Select model'), 'Sonnet')
  assert.equal(label(shell, 'Reasoning effort'), 'High')
  assert.equal(shell.querySelector('[data-radius-boot-composer-focus-hint]')?.textContent, '⌘E to focus')
  assert.ok(shell.querySelector('[data-radius-boot-composer-input]'), 'composer textarea is present')
})

test('boot shell falls back to the default model label and hides effort when the runtime has none', () => {
  const fallback = mount({ startSurface: true })
  assert.equal(label(fallback, 'Select model'), 'Opus')

  const noEffort = mount({ startSurface: true, presentationSeed: seed({ showIntelligence: false }) })
  assert.equal(noEffort.querySelector('[aria-label="Reasoning effort"]'), null)
})

test('boot shell shows the speed toggle only when the runtime offers speed, reflecting the selection', () => {
  assert.equal(mount({ startSurface: true, presentationSeed: seed() }).querySelector('[aria-label="Fast"]'), null)
  const fast = mount({ startSurface: true, presentationSeed: seed({ showSpeed: true }, { speed: 'fast' }) })
  assert.equal(fast.querySelector('[aria-label="Fast"]')?.getAttribute('aria-pressed'), 'true')
  const standard = mount({ startSurface: true, presentationSeed: seed({ showSpeed: true }) })
  assert.equal(standard.querySelector('[aria-label="Fast"]')?.getAttribute('aria-pressed'), 'false')
})

test('boot shell permission control reflects the seeded permission mode', () => {
  const permission = (mode: string) => {
    const shell = mount({ startSurface: true, presentationSeed: seed({}, { permissionMode: mode } as never) })
    const control = shell.querySelector('.chat-input-permission-toggle')
    assert.ok(control, `permission control for ${mode}`)
    return { label: control.getAttribute('aria-label'), tone: control.getAttribute('data-tone') }
  }
  assert.deepEqual(permission('default'), { label: 'Default permissions', tone: '' })
  assert.deepEqual(permission('ask'), { label: 'Ask every time', tone: '' })
  assert.deepEqual(permission('auto-approve'), { label: 'Auto approve', tone: '' })
  assert.deepEqual(permission('bypass'), { label: 'Full access', tone: 'warning' })
})

test('the start surface renders the settled start screen; a conversation surface does not', () => {
  const start = mount({ startSurface: true, presentationSeed: seed() })
  assert.ok(start.querySelector('.internal-chat-start-screen.internal-chat-start-screen--settled'))
  assert.equal(start.querySelector('.internal-chat-start-logo'), null)
  const conversation = mount({ startSurface: false, presentationSeed: seed() })
  assert.equal(conversation.querySelector('.internal-chat-start-screen'), null)
})

test('the project start greeting shows only the heading and its project picker', () => {
  const shell = mount({
    startSurface: true,
    projectAttachment: { projectPath: '/workspace/demo', projectLabel: 'demo' },
  })
  const greeting = shell.querySelector('.internal-chat-start-greeting')
  assert.equal(greeting?.querySelector('h1')?.textContent, 'What should we build in demo?')
  assert.equal(greeting?.querySelector('button')?.textContent, 'demo')
  assert.equal(greeting?.querySelector('.internal-chat-start-logo'), null)
})

test('the default-browser banner appears only on a start surface whose creation seed says visible', () => {
  const selector = '.newtab-default-browser-prompt'
  assert.ok(mount({ startSurface: true, creationSeed: creationSeed('visible') }).querySelector(selector))
  assert.equal(mount({ startSurface: true, creationSeed: creationSeed('unknown') }).querySelector(selector), null)
  assert.equal(mount({ startSurface: true, creationSeed: creationSeed('dismissed') }).querySelector(selector), null)
  assert.equal(mount({ startSurface: true }).querySelector(selector), null)
  assert.equal(mount({ startSurface: false, creationSeed: creationSeed('visible') }).querySelector(selector), null)
})

// Keep dismissal coverage last: the production handoff is intentionally
// one-shot per document, while the presentation cases above remount markup.
test('boot dismissal retires its window listeners without changing input or newer focus ownership', async (t) => {
  const {
    dismissPrelaunchBootShell,
    isPrelaunchComposerComposing,
    oncePrelaunchCompositionSettled,
    readPrelaunchComposerSnapshot,
  } = await import('../../src/renderer/internal-pages/chat/prelaunch-composer')
  const { pageFocus } = await import('../../src/renderer/internal-pages/shared/page-focus')
  const added: Array<Parameters<Window['addEventListener']>> = []
  const removed: Array<Parameters<Window['removeEventListener']>> = []
  const add = window.addEventListener.bind(window)
  const remove = window.removeEventListener.bind(window)
  t.mock.method(window, 'addEventListener', (...args: Parameters<Window['addEventListener']>) => {
    added.push(args)
    add(...args)
  })
  t.mock.method(window, 'removeEventListener', (...args: Parameters<Window['removeEventListener']>) => {
    removed.push(args)
    remove(...args)
  })
  let documentFocused = false
  t.mock.method(document, 'hasFocus', () => documentFocused)
  let unbindEditor: (() => void) | undefined
  t.after(() => { unbindEditor?.(); dismissPrelaunchBootShell() })
  const shell = mount({ startSurface: true, presentationSeed: seed() })
  const textarea = shell.querySelector<HTMLTextAreaElement>('[data-radius-boot-composer-input]')!
  const hint = shell.querySelector<HTMLElement>('[data-radius-boot-composer-focus-hint]')!
  const row = shell.querySelector<HTMLElement>('[data-radius-boot-composer-editor-row]')!
  assert.ok(textarea && hint && row)
  const ownFocus = added.filter(([type, , options]) => type === 'focus' && options === undefined)
  const ownBlur = added.filter(([type, , options]) => type === 'blur' && options === undefined)
  assert.equal(ownFocus.length, 1)
  assert.equal(ownBlur.length, 1)
  assert.equal(ownFocus[0][1], ownBlur[0][1], 'both boot events use the same owned handler')
  const syncFocusHint = ownFocus[0][1]
  const ownRemovals = (type: string) => removed.filter(([event, listener]) => event === type && listener === syncFocusHint)

  await t.test('live boot listeners still update the focus hint', () => {
    assert.equal(hint.style.display, '')
    textarea.focus()
    documentFocused = true
    window.dispatchEvent(new Event('focus'))
    assert.equal(hint.style.display, 'none')
    assert.equal(row.classList.contains('[&_.chat-input-scroll]:pr-24'), false)
    documentFocused = false
    window.dispatchEvent(new Event('blur'))
    assert.equal(hint.style.display, '')
    assert.equal(row.classList.contains('[&_.chat-input-scroll]:pr-24'), true)
  })

  await t.test('text caret composition and submit intent remain available for handoff', () => {
    textarea.value = 'typed before hydration'
    textarea.setSelectionRange(2, 7)
    textarea.dispatchEvent(new Event('input'))
    assert.equal(hint.style.display, 'none')
    textarea.dispatchEvent(new Event('compositionstart'))
    let settled = 0
    oncePrelaunchCompositionSettled(() => { settled++ })
    assert.equal(isPrelaunchComposerComposing(), true)
    assert.equal(settled, 0)
    const composingEnter = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, cancelable: true })
    textarea.dispatchEvent(composingEnter)
    assert.equal(composingEnter.defaultPrevented, false)
    assert.equal(readPrelaunchComposerSnapshot()?.submitRequested, false)
    textarea.dispatchEvent(new Event('compositionend'))
    assert.equal(isPrelaunchComposerComposing(), false)
    assert.equal(settled, 1)
    const shiftEnter = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, cancelable: true })
    textarea.dispatchEvent(shiftEnter)
    assert.equal(shiftEnter.defaultPrevented, false)
    assert.equal(readPrelaunchComposerSnapshot()?.submitRequested, false)
    const submit = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true })
    textarea.dispatchEvent(submit)
    assert.equal(submit.defaultPrevented, true)
    const snapshot = readPrelaunchComposerSnapshot()
    assert.equal(snapshot?.text, 'typed before hydration')
    assert.equal(snapshot?.selectionStart, 2)
    assert.equal(snapshot?.selectionEnd, 7)
    assert.equal(snapshot?.submitRequested, true)
  })

  await t.test('dismissal removes owned handlers once and cannot unbind the newer editor', () => {
    pageFocus.cancelPending()
    let editorFocusCalls = 0
    unbindEditor = pageFocus.bind(() => { editorFocusCalls++; return true })
    dismissPrelaunchBootShell()
    assert.equal(shell.isConnected, false)
    assert.equal(readPrelaunchComposerSnapshot(), null)
    assert.equal(ownRemovals('focus').length, 1)
    assert.equal(ownRemovals('blur').length, 1)

    // A stale global handler would change these detached nodes on either event.
    textarea.value = ''
    hint.style.display = 'inline'
    row.classList.remove('[&_.chat-input-scroll]:pr-24')
    documentFocused = true
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(new Event('blur'))
    assert.equal(hint.style.display, 'inline')
    assert.equal(row.classList.contains('[&_.chat-input-scroll]:pr-24'), false)
    assert.equal(editorFocusCalls, 0, 'cancelled boot focus must not reappear')

    pageFocus.requestInitialComposerFocus()
    assert.equal(editorFocusCalls, 1, 'the old unbind must leave the newer binding intact')
    // Forced/duplicate dismissal uses this same idempotent cleanup boundary.
    dismissPrelaunchBootShell()
    assert.equal(ownRemovals('focus').length, 1)
    assert.equal(ownRemovals('blur').length, 1)
    pageFocus.requestInitialComposerFocus()
    assert.equal(editorFocusCalls, 2)
  })
})
