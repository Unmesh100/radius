import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

function fixture() {
  let enabled = false, generation = 0
  const listeners: (() => void)[] = []
  const source = readFileSync(new URL('../../src/renderer/features/tabs/lib/tab-thumbnails.ts', import.meta.url), 'utf8')
  const exports = {} as typeof import('../../src/renderer/features/tabs/lib/tab-thumbnails')
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText, { exports, Blob, Uint8Array, ArrayBuffer,
    createImageBitmap: async () => ({ width: 264, height: 168, close() {} }),
    OffscreenCanvas: class {
      getContext() { return { fillStyle: '', fillRect() {}, drawImage() {} } }
      async convertToBlob() { return new Blob(['thumb']) }
    },
    FileReader: class {
      result = 'data:image/jpeg;base64,dGh1bWI='
      onload?: () => void
      readAsDataURL() { queueMicrotask(() => this.onload?.()) }
    },
    require: (id: string) => {
      assert.equal(id, './tab-preview-policy')
      return {
        canUseTabPreview: (candidate = generation) => !enabled && candidate === generation,
        tabPreviewPolicy: () => ({ enabled, generation }),
        subscribeTabPreviewPolicy: (listener: () => void) => listeners.push(listener),
      }
    },
  })
  return { api: exports, invalidate() { enabled = true; generation++; listeners.forEach(listener => listener()) } }
}

test('thumbnail fallback requests final pixels from the bound holder and deduplicates inflight capture', async () => {
  const f = fixture(), calls: unknown[][] = []
  let release!: (value: Uint8Array) => void
  const pending = new Promise<Uint8Array>(resolve => { release = resolve })
  const cv = { webContents: { id: 7, capturePage: (...args: unknown[]) => { calls.push(args); return pending } } }
  const first = f.api.captureActiveTabThumbnail(cv, 7)
  const second = f.api.captureActiveTabThumbnail(cv, 7)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], undefined)
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0][1])), { thumbnailSize: { width: 264, height: 168 } })
  release(new Uint8Array([1]))
  assert.equal(await first, await second)
  assert.equal(f.api.getCachedTabThumbnail(7), 'data:image/jpeg;base64,dGh1bWI=')
})

test('unbound or mismatched panes cannot capture another tab', async () => {
  const f = fixture()
  const cv = { webContents: { id: 8, capturePage: async () => { throw Error('must not capture') } } }
  assert.equal(await f.api.captureActiveTabThumbnail(cv, 7), null)
  assert.equal(await f.api.captureActiveTabThumbnail({}, 7), null)
})

for (const action of ['rebind', 'privacy'] as const) {
  test(`pending thumbnail is not cached after ${action}`, async () => {
    const f = fixture()
    let release!: (value: Uint8Array) => void
    const cv = { webContents: { id: 7, capturePage: () => new Promise<Uint8Array>(resolve => { release = resolve }) } }
    const pending = f.api.captureActiveTabThumbnail(cv, 7)
    if (action === 'privacy') f.invalidate()
    else cv.webContents = { id: 8, capturePage: async () => new Uint8Array() }
    release(new Uint8Array([1]))
    assert.equal(await pending, null)
    assert.equal(f.api.getCachedTabThumbnail(7), undefined)
  })
}
