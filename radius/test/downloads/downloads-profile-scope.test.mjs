import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild')
const root = resolve(import.meta.dirname, '../..')

const stubs = {
  electron: `
    export const ipcHandlers = new Map()
    export const ipcMain = { handle(channel, handler) { ipcHandlers.set(channel, handler) }, on() {} }
    export const BrowserWindow = { fromWebContents: sender => sender?.__window ?? null, getAllWindows: () => [] }
    export const app = { getFileIcon: async () => ({ isEmpty: () => true, toDataURL: () => '' }) }
    export const shell = { showItemInFolder() {}, openPath() { return '' } }
    export const session = {}
  `,
  'native-browser-dialog': `export const showBrowserMessageBox = async () => ({ response: 0 })`,
  'native-downloads-popover-router': `export const nativeDownloadsPopoverRouter = {
    show: async () => ({ success: false }),
    close: () => ({ success: false }),
    isAvailable: () => false,
  }`,
  'space-download-destination': `export class SpaceDownloadDestination { apply() {} }`,
  'download-navigation': `export const presentInitialNavigationDownload = () => {}`,
}

const bundled = await build({
  absWorkingDir: root,
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  tsconfig: 'tsconfig.test.json',
  stdin: {
    resolveDir: root,
    contents: `
      export { DownloadService, downloadService } from './src/main/features/downloads/download-service.ts';
      export { registerDownloadsHandlers } from './src/main/features/downloads/downloads.ts';
      export * as contracts from './src/shared/downloads/contracts.ts';
      export { ipcHandlers } from 'electron';
    `,
  },
  plugins: [{
    name: 'downloads-profile-scope-fixtures',
    setup(build) {
      build.onResolve({ filter: /^(electron)$|\/(native-browser-dialog|native-downloads-popover-router|space-download-destination|download-navigation)$/ },
        args => ({ path: args.path.split('/').at(-1), namespace: 'fixture' }))
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({
        contents: stubs[args.path],
        loader: 'js',
      }))
    },
  }],
})

const api = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)
const { DownloadService, downloadService, registerDownloadsHandlers, contracts, ipcHandlers } = api
registerDownloadsHandlers({ resolveScopeForWindow: window => window?.__scope ?? null })

function makeRecord(id, overrides = {}) {
  return {
    id,
    url: `https://example.test/${id}`,
    filename: `${id}.bin`,
    savePath: '',
    state: 'active',
    progress: {
      receivedBytes: 0,
      totalBytes: null,
      bytesPerSecond: 0,
      fraction: null,
      isFinalizing: false,
      allDataSaved: false,
    },
    capabilities: {
      canPause: true,
      canResume: true,
      canCancel: true,
      canOpen: true,
      canShowInFolder: true,
      canRemove: true,
    },
    identity: { id, stableId: id },
    source: { url: `https://example.test/${id}` },
    file: { filename: `${id}.bin`, savePath: '', targetPath: '' },
    lifecycle: { state: 'active', paused: false, resumable: true, terminal: false },
    safety: { warningKind: 'none', promptState: 'none', status: 'none' },
    receivedBytes: 0,
    totalBytes: 0,
    bytesPerSecond: 0,
    status: 'progressing',
    startedAt: 1,
    ...overrides,
  }
}

function seed(service, id, scope, record, item) {
  service.records.set(id, record)
  service.recordScopes.set(id, scope)
  if (item) service.recordItems.set(id, item)
}

test('DownloadService gates list, clear, actions, icons and warning decisions by scope', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'radius-download-scope-'))
  const target = join(directory, 'download.bin')
  writeFileSync(target, 'downloaded')
  try {
    const service = new DownloadService()
    const calls = []
    const active = makeRecord('active-b', {
      guid: 'guid-b',
      savePath: target,
      file: { filename: 'active-b.bin', savePath: target, targetPath: target },
    })
    seed(service, active.id, 'scope-b', active, {
      cancel: () => calls.push('cancel'),
      pause: () => calls.push('pause'),
      resume: () => calls.push('resume'),
    })
    const terminal = makeRecord('terminal-b', {
      state: 'completed',
      status: 'completed',
      capabilities: { canPause: false, canResume: false, canCancel: false, canOpen: false, canShowInFolder: false, canRemove: true },
      lifecycle: { state: 'completed', paused: false, resumable: false, terminal: true },
    })
    seed(service, terminal.id, 'scope-b', terminal)

    for (const scope of ['scope-a', null]) {
      assert.deepEqual(service.list(scope), [], `list(${scope}) must not expose another profile`)
      assert.equal(service.cancel(active.id, scope), false)
      assert.equal(service.pause(active.id, scope), false)
      assert.equal(service.resume(active.id, scope), false)
      assert.equal(service.showInFolder(active.id, scope), false)
      assert.equal(service.open(active.id, scope), false)
      assert.equal(service.remove(terminal.id, scope), false)
      assert.equal(await service.getFileIconDataUrl(active.id, scope), null)
      assert.equal(service.clear(scope), 0)
      service.markWarningDecision({ downloadGuid: 'guid-b' }, 'discard', scope)
    }
    assert.deepEqual(calls, [])
    assert.ok(service.records.has(active.id), 'foreign actions must not mutate the record')
    assert.ok(service.records.has(terminal.id), 'foreign clear/remove must not delete terminal rows')
    assert.equal(service.records.get(active.id)?.safety?.promptState, 'none')
    assert.deepEqual(service.list('scope-b').map(record => record.id).sort(), ['active-b', 'terminal-b'])

    assert.equal(service.cancel(active.id, 'scope-b'), true)
    assert.equal(service.pause(active.id, 'scope-b'), true)
    assert.equal(service.resume(active.id, 'scope-b'), true)
    assert.equal(service.showInFolder(active.id, 'scope-b'), true)
    assert.equal(service.open(active.id, 'scope-b'), true)
    assert.equal(await service.getFileIconDataUrl(active.id, 'scope-b'), null)
    assert.deepEqual(calls, ['cancel', 'pause', 'resume'])
    assert.equal(service.remove(terminal.id, 'scope-b'), true)
    assert.equal(service.records.has(terminal.id), false)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('downloads IPC handlers pass the sender profile scope to every action', async () => {
  const calls = []
  const item = {
    cancel: () => calls.push('cancel'),
    pause: () => calls.push('pause'),
    resume: () => calls.push('resume'),
  }
  const record = makeRecord('ipc-foreign')
  seed(downloadService, record.id, 'scope-b', record, item)
  try {
    const senderA = { id: 11, __window: { id: 1, __scope: 'scope-a' } }
    const senderUnscoped = { id: 12, __window: null }
    const senderB = { id: 13, __window: { id: 2, __scope: 'scope-b' } }
    const invoke = (channel, sender, request) => ipcHandlers.get(channel)({ sender }, request)

    assert.deepEqual(invoke(contracts.DOWNLOADS_LIST_CHANNEL, senderA), [])
    assert.deepEqual(invoke(contracts.DOWNLOADS_LIST_CHANNEL, senderUnscoped), [])
    assert.deepEqual(invoke(contracts.DOWNLOADS_LIST_CHANNEL, senderB).map(record => record.id), [record.id])
    for (const channel of [
      contracts.DOWNLOADS_CANCEL_CHANNEL,
      contracts.DOWNLOADS_PAUSE_CHANNEL,
      contracts.DOWNLOADS_RESUME_CHANNEL,
      contracts.DOWNLOADS_SHOW_IN_FOLDER_CHANNEL,
      contracts.DOWNLOADS_OPEN_CHANNEL,
      contracts.DOWNLOADS_REMOVE_CHANNEL,
    ]) {
      assert.deepEqual(invoke(channel, senderA, { id: record.id }), { success: false }, channel)
      assert.deepEqual(invoke(channel, senderUnscoped, { id: record.id }), { success: false }, channel)
    }
    assert.equal(await invoke(contracts.DOWNLOADS_FILE_ICON_CHANNEL, senderA, { id: record.id }), null)
    assert.equal(await invoke(contracts.DOWNLOADS_FILE_ICON_CHANNEL, senderUnscoped, { id: record.id }), null)
    assert.deepEqual(invoke(contracts.DOWNLOADS_CLEAR_CHANNEL, senderA), { count: 0 })
    assert.deepEqual(invoke(contracts.DOWNLOADS_CLEAR_CHANNEL, senderUnscoped), { count: 0 })
    assert.deepEqual(calls, [])
    assert.ok(downloadService.records.has(record.id))

    assert.deepEqual(invoke(contracts.DOWNLOADS_CANCEL_CHANNEL, senderB, { id: record.id }), { success: true })
    assert.deepEqual(calls, ['cancel'])
  } finally {
    downloadService.records.delete(record.id)
    downloadService.recordScopes.delete(record.id)
    downloadService.recordItems.delete(record.id)
  }
})
