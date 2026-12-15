import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { onWindowClosed } from '../../src/main/browser-runtime/window-lifetime'
import { PictureInPictureReturnHandler } from '../../src/main/browser-runtime/picture-in-picture-return'

const tick = () => new Promise(resolve => setImmediate(resolve))
const details = { type: 'document', role: 'back-to-tab', webContentsId: 7 }
function fixture() {
  const app = new EventEmitter()
  const makeContents = (id: number) => Object.assign(new EventEmitter(), { id, destroyed: false,
    isDestroyed() { return this.destroyed } })
  const contents = makeContents(7), errors: unknown[] = []
  const source = readFileSync(new URL('../../src/main/browser-runtime/native-picture-in-picture-routing.ts', import.meta.url), 'utf8')
  const exports: Record<string, (window: unknown, capture: unknown) => () => void> = {}
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText, { exports, console: { error: (...args: unknown[]) => errors.push(args) },
    require: (name: string) => {
      if (name === './window-lifetime') return { onWindowClosed }
      if (name === './picture-in-picture-return') return { PictureInPictureReturnHandler }
      assert.equal(name, 'electron')
      return { app, webContents: { getAllWebContents: () => [contents] } }
    } })
  const makeWindow = (ids: number[]) => Object.assign(new EventEmitter(), { ids, destroyed: false,
    isDestroyed() { return this.destroyed },
    hasBrowserTab(id: number) { return this.ids.includes(id) },
    getBrowserTabModelSnapshot() { throw Error('PiP must not serialize a full snapshot') } })
  return { app, contents, makeContents, makeWindow, errors, register: exports.registerNativePictureInPictureRouting }
}

test('native event resolves the transferred owner and never uses stale renderer ownership', async () => {
  const f = fixture(), a = f.makeWindow([7]), b = f.makeWindow([]), revealed: string[] = []
  f.register(a, () => ({ isCurrent: () => true, reveal: async () => { revealed.push('A') } }))
  f.register(b, () => ({ isCurrent: () => true, reveal: async () => { revealed.push('B') } }))
  a.ids = []; b.ids = [7]
  f.contents.emit('picture-in-picture-button-click', {}, details); await tick()
  assert.deepEqual(revealed, ['B']); assert.deepEqual(f.errors, [])
})

for (const invalidation of ['transfer', 'close', 'destroy-contents', 'unregister', 'replace-registration']) {
  test(`pending preparation is cancelled on ${invalidation}`, async () => {
    const f = fixture(), owner = f.makeWindow([7]); let signal!: AbortSignal, reveal = 0, release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    const dispose = f.register(owner, () => ({ isCurrent: () => true,
      reveal: async (next: AbortSignal, current: () => boolean) => { signal = next; await wait; if (current()) reveal++ } }))
    f.contents.emit('picture-in-picture-button-click', {}, details); await tick()
    if (invalidation === 'transfer') { owner.ids = []; owner.emit('browser-tab-model-changed') }
    if (invalidation === 'close') { owner.destroyed = true; owner.emit('closed') }
    if (invalidation === 'destroy-contents') { f.contents.destroyed = true; f.contents.emit('destroyed') }
    if (invalidation === 'unregister') dispose()
    if (invalidation === 'replace-registration') f.register(owner, () => null)
    assert.equal(signal.aborted, true)
    release(); await tick(); assert.equal(reveal, 0)
    assert.equal(owner.listenerCount('browser-tab-model-changed'), 0)
    assert.deepEqual(f.errors, [])
  })
}

test('late-created native guests are observed once and Close never switches Spaces', async () => {
  const f = fixture(), late = f.makeContents(19), owner = f.makeWindow([19]); let reveals = 0
  f.register(owner, () => ({ isCurrent: () => true, reveal: async () => { reveals++ } }))
  f.app.emit('web-contents-created', {}, late); f.app.emit('web-contents-created', {}, late)
  assert.equal(late.listenerCount('picture-in-picture-button-click'), 1)
  late.emit('picture-in-picture-button-click', {}, { ...details, webContentsId: 19, role: 'close' }); await tick()
  assert.equal(reveals, 0)
  late.emit('picture-in-picture-button-click', {}, { ...details, webContentsId: 19 }); await tick()
  assert.equal(reveals, 1)
  late.destroyed = true; late.emit('destroyed')
  assert.equal(late.listenerCount('picture-in-picture-button-click'), 0)
})

test('unregistered or unauthorized owners are not revealed', async () => {
  const f = fixture(), owner = f.makeWindow([7]); let captures = 0
  const dispose = f.register(owner, () => { captures++; return null })
  f.contents.emit('picture-in-picture-button-click', {}, details); await tick()
  assert.equal(captures, 1)
  dispose(); f.contents.emit('picture-in-picture-button-click', {}, details); await tick()
  assert.equal(captures, 1); assert.deepEqual(f.errors, [])
})
