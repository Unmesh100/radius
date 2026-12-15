import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import ts from 'typescript'
import { AgentTabsOwnershipStore } from '../../src/shared/tabs/agent-tabs-ownership-store'
import { onWindowClosed } from '../../src/main/browser-runtime/window-lifetime'

function fixture() {
  const app = new EventEmitter()
  const nativeAgentTabOwnership = new AgentTabsOwnershipStore()
  const contents = new Map<number, EventEmitter & { id: number }>()
  const file = resolve(import.meta.dirname, '../../src/main/features/browser-harness/agent-tabs/native-agent-tabs-registry.ts')
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const module = { exports: {} as typeof import('../../src/main/features/browser-harness/agent-tabs/native-agent-tabs-registry') }
  runInNewContext(compiled, { module, exports: module.exports, console,
    require: (id: string) => {
      if (id === 'electron') return { app, webContents: {
        getAllWebContents: () => [...contents.values()], fromId: (id: number) => contents.get(id),
      } }
      if (id === './native-agent-tab-ownership.ts') return { nativeAgentTabOwnership }
      if (id === '@main/browser-runtime/window-lifetime') return { onWindowClosed }
      throw Error(`Unexpected dependency: ${id}`)
    },
  }, { filename: file })
  const api = module.exports
  const window = (ids: number[]) => {
    const value = Object.assign(new EventEmitter(), { ids, reads: 0, dead: false,
      isDestroyed() { return this.dead },
      getBrowserTabModelSnapshot() { throw Error('Ownership must not serialize a full snapshot') },
      getBrowserTabIds() { this.reads++; return this.ids },
      hasBrowserTab(id: number) { return this.ids.includes(id) },
      getBrowserTab(id: number) { return this.ids.includes(id) ? { id } : null },
    })
    const off = api.registerNativeAgentTabsWindow(value as never, { inheritPopup() {} } as never)
    return { value, off, change: () => value.emit('browser-tab-model-changed'),
      projection: () => api.agentTabsProjection(value as never) }
  }
  const guest = (id: number) => {
    const value = Object.assign(new EventEmitter(), { id })
    contents.set(id, value); app.emit('web-contents-created', {}, value)
    return value
  }
  return { api, window, guest, policy: api.nativeAgentTabOwnership }
}

test('empty agent policy keeps revisions and subscriptions without any full native reads', () => {
  const f = fixture(), a = f.window([1]), b = f.window([2])
  let deliveries = 0
  const unsubscribe = f.api.observeAgentTabsProjection(() => { deliveries++; a.projection(); b.projection() })
  const initial = a.projection().revision
  for (let i = 0; i < 20; i++) a.change()
  assert.equal(deliveries, 20)
  assert.equal(a.projection().revision, initial + 20)
  assert.equal(a.projection().tabs.length, 0)
  assert.equal(a.value.reads + b.value.reads, 0)
  unsubscribe(); a.off(); b.off()
  assert.throws(a.projection, /unavailable/)
})

test('stale borrowed policy is nonempty; native transfer, close and final release retain their semantics', () => {
  const f = fixture(), a = f.window([1]), b = f.window([2])
  assert(f.policy.isEmpty())
  f.policy.set(1, { ownership: 'borrowed', controlState: 'stale' }, 'owner')
  assert.equal(f.policy.isEmpty(), false)
  assert.equal(a.projection().tabs[0].tabId, 1)
  assert.equal(b.projection().tabs.length, 0)
  a.value.ids = []; b.value.ids = [1, 2]; a.change()
  assert(f.policy.get(1), 'transfer must not prune ownership')
  assert.equal(b.projection().tabs[0].tabId, 1)
  assert(a.value.reads > 0 && b.value.reads > 0)
  b.value.ids = [2]; b.change()
  assert(f.policy.isEmpty(), 'only native removal prunes the stale record')
  const reads = a.value.reads + b.value.reads
  a.change(); a.projection(); b.projection()
  assert.equal(a.value.reads + b.value.reads, reads)
  f.policy.set(2, { ownership: 'owned' }, 'owner')
  f.policy.deleteOwner('owner')
  assert(f.policy.isEmpty())
  assert.equal(b.projection().tabs.length, 0)
  a.off(); b.off()
})

test('pending native popup ownership survives the opener close until adoption or destruction', () => {
  for (const adopt of [true, false]) {
    const f = fixture(), a = f.window([1]), b = f.window([])
    const opener = f.guest(1), child = f.guest(2)
    f.policy.set(1, { ownership: 'owned' }, 'owner')
    opener.emit('new-window', {}, 'https://example.test', 'new-window', 2)
    assert(f.policy.get(2))
    a.value.ids = []; a.change()
    assert.equal(f.policy.get(1), undefined)
    assert(f.policy.get(2), 'unadopted child is not an empty policy')
    if (adopt) {
      b.value.ids = [2]; b.change()
      child.emit('destroyed')
      assert(f.policy.get(2), 'discarding a guest must not discard native tab ownership')
      b.value.ids = []; b.change()
    } else child.emit('destroyed')
    assert(f.policy.isEmpty())
    a.off(); b.off()
  }
})

test('closing one window prunes only its ownership and preserves the other window', () => {
  const f = fixture(), a = f.window([1]), b = f.window([2])
  f.policy.set(1, { ownership: 'owned' }, 'first')
  f.policy.set(2, { ownership: 'borrowed' }, 'second')
  a.value.dead = true; a.value.emit('closed')
  assert.equal(f.policy.get(1), undefined)
  assert.equal(f.policy.get(2)?.ownership, 'borrowed')
  assert.equal(b.projection().tabs[0].tabId, 2)
  assert.throws(a.projection, /unavailable/)
  b.value.dead = true; b.value.emit('closed')
  assert(f.policy.isEmpty())
})
