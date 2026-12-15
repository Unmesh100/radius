import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { observeCloseSelectionFocus } from '../../src/main/browser-runtime/close-selection-focus'
import type { BrowserWindowSession } from '../../src/main/browser-runtime/window-session'
import type { BrowserWindowEvent } from '../../src/shared/browser-runtime/window-session'

function fixture(closing = [2], pageFocused = true) {
  const page = new EventEmitter(), window = new EventEmitter(), focused: number[] = []
  let active: number | null = 2, ids = [1, 2, 3], allowed = true, destroyed = false
  const listeners = new Set<(event: BrowserWindowEvent) => void>()
  const session = {
    getSnapshot: () => { assert.fail('close handoff must not read a full/cached window snapshot') },
    subscribe: (listener: (event: BrowserWindowEvent) => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  } as unknown as BrowserWindowSession
  const reads: number[] = []
  const release = observeCloseSelectionFocus(session, {
    on: (event, listener) => window.on(event, listener),
    removeListener: (event, listener) => window.removeListener(event, listener),
    isDestroyed: () => destroyed,
    getActiveBrowserTabId: () => active,
    getBrowserTab: id => {
      reads.push(id)
      return ids.includes(id) ? { focused: pageFocused && active === id, webContentsHandleId: id + 100, webContents: page } : null
    },
  }, closing, () => allowed, id => focused.push(id))
  return { page, reads, focused, release, listeners,
    revoke: () => { allowed = false }, destroy: () => { destroyed = true; window.emit('closed') },
    commit: (selected: number | null, removed: number[] = []) => {
      active = selected; ids = ids.filter(id => !removed.includes(id))
      for (const listener of listeners) listener({ type: 'change', change: { activeTabId: selected, removed } } as BrowserWindowEvent)
    },
  }
}

test('batch focus setup reads at most the live active tab', () => {
  const background = fixture([1, 3])
  assert.deepEqual(background.reads, [])
  const active = fixture([1, 3, 2])
  assert.deepEqual(active.reads, [2])
  active.release()
  const chromeFocused = fixture([1, 2, 3], false)
  assert.equal(chromeFocused.listeners.size, 0)
})

test('active close focuses exactly Chromium successor at commit, once, before receipt/ledger completion', () => {
  const f = fixture()
  f.commit(3, [2])
  assert.deepEqual(f.focused, [3])
  f.commit(1)
  f.release()
  assert.deepEqual(f.focused, [3])
  assert.equal(f.listeners.size, 0)
  assert.equal(f.page.listenerCount('blur'), 0)
})
test('fast acceptance keeps its one-shot handoff until the native observation', () => {
  const f = fixture()
  f.release([2])
  assert.deepEqual(f.focused, [])
  assert.equal(f.listeners.size, 1)
  f.commit(3, [2])
  assert.deepEqual(f.focused, [3])
  assert.equal(f.listeners.size, 0)
})
test('partial batch cannot retain a handoff for its blocked active target', () => {
  const f = fixture([1, 2])
  f.release([1]); f.commit(2, [1]); f.commit(3, [2])
  assert.deepEqual(f.focused, [])
  assert.equal(f.listeners.size, 0)
})
test('window teardown releases accepted close before its native event arrives', () => {
  const f = fixture()
  f.release([2]); f.destroy()
  assert.equal(f.listeners.size, 0)
  assert.equal(f.page.listenerCount('blur'), 0)
  assert.deepEqual(f.focused, [])
})
test('batch follows native intermediate removals and focuses only the final successor', () => {
  const f = fixture([2, 3])
  f.commit(3, [2])
  assert.deepEqual(f.focused, [])
  f.release([2, 3])
  f.commit(1, [3])
  assert.deepEqual(f.focused, [1])
  assert.equal(f.listeners.size, 0)
})
test('partial batch can focus a surviving blocked successor after native acceptance', () => {
  const f = fixture([2, 3])
  f.commit(3, [2]); f.release([2])
  assert.deepEqual(f.focused, [3])
  assert.equal(f.listeners.size, 0)
})
test('selection during an intermediate batch close cancels its pending focus', () => {
  const f = fixture([2, 3])
  f.commit(3, [2]); f.commit(1); f.release([2, 3]); f.commit(1, [3])
  assert.deepEqual(f.focused, [])
  assert.equal(f.listeners.size, 0)
})
test('background close and last close do not steal focus', () => {
  const background = fixture([1]); background.commit(2, [1]); background.release()
  const last = fixture(); last.commit(null, [1, 2, 3]); last.release()
  assert.deepEqual(background.focused, [])
  assert.deepEqual(last.focused, [])
})
for (const cause of ['selection', 'blur', 'authorization', 'destroyed', 'cancelled'] as const) {
  test(`${cause} while a close awaits must not focus a later successor`, () => {
    const f = fixture()
    if (cause === 'selection') { f.commit(1); f.commit(2) }
    if (cause === 'blur') f.page.emit('blur')
    if (cause === 'authorization') f.revoke()
    if (cause === 'destroyed') f.destroy()
    if (cause === 'cancelled') f.release()
    f.commit(3, [2]); f.release()
    assert.deepEqual(f.focused, [])
    assert.equal(f.listeners.size, 0)
    assert.equal(f.page.listenerCount('blur'), 0)
  })
}
