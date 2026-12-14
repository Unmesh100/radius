import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import * as policy from '../../src/main/features/pdf/pdf-split-view-policy'

const disposed = () => new Error('Render frame was disposed before WebFrameMain could be accessed')
const viewerUrl = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html'
const slots = [{ root: { kind: 'split' as const, children: [
  { kind: 'leaf' as const, tabId: 2 }, { kind: 'leaf' as const, tabId: 3 },
] } }]

function harness(page: EventEmitter & { id: number }) {
  const app = new EventEmitter()
  const pending: (() => void)[] = []
  const source = readFileSync(new URL('../../src/main/features/pdf/pdf-split-view.ts', import.meta.url), 'utf8')
  const executable = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const module = { exports: {} as typeof import('../../src/main/features/pdf/pdf-split-view') }
  new Function('require', 'module', 'exports', 'queueMicrotask', executable)(
    (id: string) => id === 'electron' ? {
      app, webContents: { fromId: (id: number) => id === page.id ? page : null, getAllWebContents: () => [page] },
    } : policy,
    module, module.exports, (callback: () => void) => pending.push(callback),
  )
  return {
    api: module.exports,
    flush: () => { while (pending.length) pending.shift()?.() },
  }
}

test('load notifications tolerate a disposed main frame on a still-live WebContents', () => {
  const page = Object.assign(new EventEmitter(), {
    id: 2, isDestroyed: () => false,
  })
  Object.defineProperty(page, 'mainFrame', { get: () => { throw disposed() } })
  const { api } = harness(page)
  api.initializePdfSplitView(true)
  for (const event of ['did-frame-finish-load', 'did-stop-loading']) {
    assert.doesNotThrow(() => page.emit(event), event)
  }
})

test('queued split updates tolerate a disposed subtree and retry when a document loads', () => {
  const calls: string[] = []
  let gone = true
  const frame = { url: viewerUrl, executeJavaScript: async (script: string) => { calls.push(script); return true } }
  const page = Object.assign(new EventEmitter(), { id: 2, isDestroyed: () => false })
  Object.defineProperty(page, 'mainFrame', { get: () => ({
    get framesInSubtree() { if (gone) throw disposed(); return [frame] },
  }) })
  const { api, flush } = harness(page)
  api.initializePdfSplitView(true)
  api.syncPdfSplitView('shell', slots)
  assert.doesNotThrow(flush)
  assert.equal(calls.length, 0)
  gone = false
  page.emit('did-frame-finish-load')
  flush()
  assert.equal(calls.length, 1)
  assert(calls[0].includes('setSplitViewFitWidth(true)'))
})

test('null and disposed children do not prevent policy reaching remaining live PDF frames', () => {
  let calls = 0
  const dead = { get url(): string { throw disposed() } }
  const live = { url: viewerUrl, executeJavaScript: async () => { calls++; return true } }
  const page = Object.assign(new EventEmitter(), {
    id: 2, isDestroyed: () => false, mainFrame: { framesInSubtree: [null, dead, live] },
  })
  const { api, flush } = harness(page)
  api.initializePdfSplitView(true)
  api.syncPdfSplitView('shell', slots)
  assert.doesNotThrow(flush)
  assert.equal(calls, 1)
})

test('synchronous disposal during script dispatch clears the applied cache for retry', () => {
  let gone = true
  let calls = 0
  const frame = { url: viewerUrl, executeJavaScript: () => {
    if (gone) throw disposed()
    calls++
    return Promise.resolve(true)
  } }
  const page = Object.assign(new EventEmitter(), {
    id: 2, isDestroyed: () => false, mainFrame: { framesInSubtree: [frame] },
  })
  const { api, flush } = harness(page)
  api.initializePdfSplitView(true)
  api.syncPdfSplitView('shell', slots)
  assert.doesNotThrow(flush)
  gone = false
  api.initializePdfSplitView(true)
  flush()
  assert.equal(calls, 1)
})

test('unrelated accessor failures are not swallowed as disposal', () => {
  const failure = new Error('unexpected frame enumeration failure')
  const page = Object.assign(new EventEmitter(), { id: 2, isDestroyed: () => false })
  Object.defineProperty(page, 'mainFrame', { get: () => { throw failure } })
  const { api } = harness(page)
  api.initializePdfSplitView(true)
  assert.throws(() => page.emit('did-stop-loading'), error => error === failure)
})

test('load notifications tolerate disposal specifically in framesInSubtree', () => {
  const page = Object.assign(new EventEmitter(), {
    id: 2, isDestroyed: () => false,
    mainFrame: { get framesInSubtree(): never { throw disposed() } },
  })
  const { api } = harness(page)
  api.initializePdfSplitView(true)
  for (const event of ['did-frame-finish-load', 'did-stop-loading']) {
    assert.doesNotThrow(() => page.emit(event), event)
  }
})

test('a recovered document gets the latest unsplit policy, not the abandoned fit request', () => {
  let gone = true
  const calls: string[] = []
  const frame = { url: viewerUrl, executeJavaScript: async (script: string) => { calls.push(script); return true } }
  const page = Object.assign(new EventEmitter(), {
    id: 2, isDestroyed: () => false,
    mainFrame: { get framesInSubtree() { if (gone) throw disposed(); return [frame] } },
  })
  const { api, flush } = harness(page)
  api.initializePdfSplitView(true)
  api.syncPdfSplitView('shell', slots)
  flush()
  api.syncPdfSplitView('shell', null)
  flush()
  assert.equal(calls.length, 0)
  gone = false
  page.emit('did-stop-loading')
  flush()
  assert.equal(calls.length, 1)
  assert(calls[0].includes('setSplitViewFitWidth(false)'))
})

test('destroyed WebContents are skipped without touching mainFrame', () => {
  const page = Object.assign(new EventEmitter(), { id: 2, isDestroyed: () => true })
  Object.defineProperty(page, 'mainFrame', { get: () => { throw new Error('must not access destroyed page') } })
  const { api, flush } = harness(page)
  api.initializePdfSplitView(true)
  api.syncPdfSplitView('shell', slots)
  assert.doesNotThrow(flush)
  assert.doesNotThrow(() => page.emit('did-stop-loading'))
})

test('a synchronous dispatch failure unrelated to disposal still surfaces', () => {
  const failure = new Error('unexpected script dispatch failure')
  const frame = { url: viewerUrl, executeJavaScript: () => { throw failure } }
  const page = Object.assign(new EventEmitter(), {
    id: 2, isDestroyed: () => false, mainFrame: { framesInSubtree: [frame] },
  })
  const { api, flush } = harness(page)
  api.initializePdfSplitView(true)
  api.syncPdfSplitView('shell', slots)
  assert.throws(flush, error => error === failure)
})

test('a plain thrown object with matching text is not mistaken for the native Error', () => {
  const failure = { message: disposed().message }
  const page = Object.assign(new EventEmitter(), { id: 2, isDestroyed: () => false })
  Object.defineProperty(page, 'mainFrame', { get: () => { throw failure } })
  const { api } = harness(page)
  api.initializePdfSplitView(true)
  assert.throws(() => page.emit('did-stop-loading'), error => error === failure)
})
