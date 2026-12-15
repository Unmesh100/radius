import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { TextEncoder } from 'node:util'
import test from 'node:test'
import {
  RECENTLY_CLOSED_TABS_LIST_CHANNEL, RECENTLY_CLOSED_TABS_RECORD_CHANNEL,
  RECENTLY_CLOSED_WINDOWS_RESTORE_CHANNEL,
} from '../../src/shared/tabs/recently-closed'
import type { UndoLedgerStorage } from '../../src/main/features/tabs/recently-closed-storage-contracts'
import { NATIVE_BROWSER_RECENTLY_CLOSED_GET_CHANNEL } from '../../src/shared/native-browser/contracts'

const require = createRequire(import.meta.url)
const esbuild = createRequire(require.resolve('vite/package.json'))('esbuild')
interface FixtureBuild {
  onResolve(options: { filter: RegExp }, callback: (args: { path: string }) => { path: string; namespace: string } | undefined): void
  onLoad(options: { filter: RegExp; namespace: string }, callback: (args: { path: string }) => { contents: string; loader: string }): void
}
const source = resolve(import.meta.dirname, '../../src/main/features/tabs/recently-closed-store.ts')
const compiled = esbuild.build({ entryPoints: [source], bundle: true, write: false, platform: 'node', format: 'cjs',
  tsconfig: resolve(import.meta.dirname, '../../tsconfig.node.json'),
  plugins: [{ name: 'undo-boundary-fixture', setup(build: FixtureBuild) {
    const stubs: Record<string, string> = {
      electron: 'export const { BrowserWindow, ipcMain, session } = globalThis.bindings',
      '@main/features/profiles/registry/profile-registry': 'export const getProfileRegistry = () => globalThis.bindings.registry',
      './recently-closed-storage-runtime': 'export const undoLedgerStorage = globalThis.bindings.storage; export const closeUndoLedgerStorage = () => {}',
    }
    build.onResolve({ filter: /.*/ }, args => args.path in stubs ? { path: args.path, namespace: 'fixture' } : undefined)
    build.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: stubs[args.path], loader: 'js' }))
  } }],
})

async function fixture() {
  const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()
  const state = { profileId: 'one' as string | null, authorized: true, private: false, destroyed: false, reads: 0, writes: 0 }
  const frame = {}, sender = { mainFrame: frame, isDestroyed: () => false }
  const window = { id: 1, isDestroyed: () => state.destroyed }
  const snapshot = { version: 1 as const, tabs: [{ id: 'one-entry', url: 'https://closed.test', closedAt: 1 }], tabGroups: [], windows: [] }
  const storage: UndoLedgerStorage = {
    async prepareWindow() { throw Error('Unexpected profile preparation in undo-only fixture') },
    async discardWindow() { throw Error('Unexpected profile preparation in undo-only fixture') },
    async list() { state.reads++; return snapshot },
    async lookup() { return null },
    async record() { state.writes++ },
    async remove() { return snapshot },
    async clear() { return snapshot },
  }
  const bindings = {
    BrowserWindow: { fromWebContents: () => window },
    ipcMain: { handle: (id: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(id, handler) },
    session: { fromPartition: (partition: string) => ({ isPersistent: () => !state.private, storagePath: '/' + partition }) },
    registry: { getDefaultProfileId: () => 'default', getProfile: (id: string) => ({ id, partition: 'native-' + id, offTheRecord: state.private }) },
    storage,
  }
  const module = { exports: {} }
  runInNewContext((await compiled).outputFiles![0].text, { module, exports: module.exports, bindings, console, TextEncoder })
  const api = module.exports as typeof import('../../src/main/features/tabs/recently-closed-store')
  const restores: Array<{ window: unknown; id: string }> = []
  api.registerRecentlyClosedTabHandlers(() => state.profileId, {
    captureAuthorization: () => () => state.authorized,
    restoreWindow: async (target, id) => { restores.push({ window: target, id }); return { restored: true, entryId: id } },
  })
  return { state, storage, snapshot, sender, frame, api, restores, window,
    call: (channel: string, request?: unknown) => handlers.get(channel)!({ sender, senderFrame: frame }, request) }
}

test('legacy undo IPC rejects stale worker results after profile, private-mode, document or window changes', async () => {
  for (const channel of [RECENTLY_CLOSED_TABS_LIST_CHANNEL, NATIVE_BROWSER_RECENTLY_CLOSED_GET_CHANNEL]) {
  for (const change of ['profile', 'private', 'document', 'destroy', 'auth'] as const) {
    const f = await fixture()
    let finish!: () => void
    f.storage.list = async () => { await new Promise<void>(resolve => { finish = resolve }); return f.snapshot }
    const pending = f.call(channel)
    if (change === 'profile') f.state.profileId = 'two'
    if (change === 'private') f.state.private = true
    if (change === 'document') f.sender.mainFrame = {}
    if (change === 'destroy') f.state.destroyed = true
    if (change === 'auth') f.state.authorized = false
    finish()
    await assert.rejects(pending, /changed during storage/)
  }
  }
})

test('missing/private owners cannot read the default profile and window undo uses the main capability callback', async () => {
  const f = await fixture()
  f.state.profileId = null
  assert.equal(JSON.stringify(await f.call(RECENTLY_CLOSED_TABS_LIST_CHANNEL)), '{"version":1,"tabs":[],"tabGroups":[],"windows":[]}')
  f.state.profileId = 'one'; f.state.private = true
  await f.call(RECENTLY_CLOSED_TABS_LIST_CHANNEL)
  assert.equal(f.state.reads, 0)
  f.state.private = false
  await f.call(RECENTLY_CLOSED_WINDOWS_RESTORE_CHANNEL, { id: 'window-entry' })
  assert.deepEqual(f.restores, [{ window: f.window, id: 'window-entry' }])
  assert.equal(f.state.reads, 0, 'IPC must not race a second independent read/restore/remove path')
})

test('record acknowledgements wait for the worker and omit opaque captures from renderer replies', async () => {
  const f = await fixture()
  let finish!: () => void, path = ''
  f.storage.record = async value => { path = value; await new Promise<void>(resolve => { finish = resolve }) }
  const pending = f.call(RECENTLY_CLOSED_TABS_RECORD_CHANNEL,
    { id: 'accepted', closedAt: 1, url: 'https://closed.test', nativeSessionJSON: '{"native":"capture"}' })
  let settled = false
  void pending.then(() => { settled = true })
  assert.equal(path, '/native-one')
  await Promise.resolve()
  assert.equal(settled, false)
  finish()
  const reply = await pending as { id: string; nativeSessionJSON?: string }
  assert.equal(reply.id, 'accepted')
  assert.equal(reply.nativeSessionJSON, undefined)
  assert.equal(settled, true)
})

test('main adapters cannot call synchronous Electron recently-closed ledger APIs or import the disk backend', () => {
  for (const file of ['src/main/features/tabs/recently-closed-store.ts', 'src/main/features/native-browser/native-browser-tabs.ts']) {
    const text = readFileSync(resolve(import.meta.dirname, '../..', file), 'utf8')
    assert.doesNotMatch(text, /(?:get|set|record|remove|clear)BrowserRecentlyClosed/)
    assert.doesNotMatch(text, /from ['"].*recently-closed-storage-service/)
  }
})
