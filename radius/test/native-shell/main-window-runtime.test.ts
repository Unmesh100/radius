import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { BrowserWindowSession } from '../../src/main/browser-runtime/window-session'
import { electronWindowDriver, resolveCloseCommand } from '../../src/main/browser-runtime/electron-window-driver'
import type { BrowserWindowCommand } from '../../src/shared/browser-runtime/window-session'
import { onWindowClosed } from '../../src/main/browser-runtime/window-lifetime'
import { WindowFaviconService } from '../../src/main/browser-runtime/window-favicons'
import { observeCloseSelectionFocus } from '../../src/main/browser-runtime/close-selection-focus'
import { PictureInPictureReturnHandler } from '../../src/main/browser-runtime/picture-in-picture-return'

const source = readFileSync(new URL('../../src/main/browser-runtime/radius-window-runtime.ts', import.meta.url), 'utf8')
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
function fixture(restored: number[] = [], lastTabDisposition: 'none' | 'replace' | 'close-window' = 'none', initialUrl?: string,
  overrides: Record<string, unknown> = {}) {
  const exports: Record<string, new (window: unknown, policy: unknown, report?: (error: unknown) => void) => {
    session: BrowserWindowSession
    refreshAuthorization(): Promise<void>
    isAuthorized(): boolean
    captureAuthorization(): () => boolean
    subscribeAuthorization(changed: () => void): () => void
    executeWhenReady(command: BrowserWindowCommand): Promise<unknown>
    dispose(): void
  }> = {}
  vm.runInNewContext(code, { exports, console, require(name: string) {
    if (name === './window-session') return { BrowserWindowSession }
    if (name === './electron-window-driver') return { electronWindowDriver, resolveCloseCommand }
    if (name === './window-lifetime') return { onWindowClosed }
    if (name === './window-favicons') return { WindowFaviconService }
    if (name === './close-selection-focus') return { observeCloseSelectionFocus }
    if (name === './window-terminal') return { WindowTerminalBridge: class { dispose() {} refresh() {} } }
    return {}
  } })
  let ids = restored, allowed = false, opens = 0, ready = 0, closes = 0, destroyed = false
  let authorizationRead = async () => allowed
  const requestedUrls: (string | undefined)[] = []
  const errors: unknown[] = []
  const window = Object.assign(new EventEmitter(), {
    id: 1, isDestroyed: () => destroyed, webContents: new EventEmitter(),
    close: () => { closes++ },
    getActiveBrowserTabId: () => ids[0] ?? null,
    getBrowserTabObservationToken: () => null,
    getBrowserTabModelSnapshot: () => ({ revision: opens, layoutRevision: 0, ids,
      activeTabId: ids[0] ?? null, states: ids.map(id => ({ id })), groups: [],
      layout: { slots: [], activeSlotId: null, focusedCellId: null } }),
    applyBrowserTabModelTransaction: () => ({ success: true }),
    getBrowserTab: (id: number) => ids.includes(id) ? { id, webContentsHandleId: id } : null,
    requestCloseBrowserTab: async (id: number) => { ids = ids.filter(value => value !== id); return true },
    createBrowserTab: () => { opens++; ids = [...ids, 100 + opens]; return { webContentsHandleId: 100 + opens } },
  })
  const runtime = new exports.RadiusWindowRuntime(window, {
    nativeChrome: false, initializeEmptyWindow: true, lastTabDisposition, initialUrl,
    authorize: () => authorizationRead(), newTabOptions: (url?: string) => { requestedUrls.push(url); return {} },
    confirmBeforeUnload: async () => false, ready: () => { ready++ },
    ...overrides,
  }, error => errors.push(error))
  return { runtime, window, requestedUrls, errors, opens: () => opens, ready: () => ready, closes: () => closes,
    destroy: () => { destroyed = true; window.emit('closed') },
    authorize: (value: boolean) => { allowed = value; return runtime.refreshAuthorization() },
    holdAuthorization: (pending: Promise<boolean>) => { authorizationRead = () => pending; void runtime.refreshAuthorization() },
  }
}

for (const invalidate of ['refresh', 'revoke', 'dispose'] as const) {
  test(`PiP return aborts Space preparation synchronously on authorization ${invalidate}`, async () => {
    const f = fixture([5])
    await f.authorize(true)
    let release!: () => void
    const prepared = new Promise<void>(resolve => { release = resolve })
    let signal: AbortSignal | undefined
    let switches = 0
    const handler = new PictureInPictureReturnHandler({
      id: 5, isDestroyed: () => f.window.isDestroyed(), report: error => f.errors.push(error),
      capture: () => ({
        isCurrent: f.runtime.captureAuthorization(),
        observeInvalidation: changed => f.runtime.subscribeAuthorization(changed),
        reveal: async aborted => {
          signal = aborted
          await prepared
          // The Space coordinator knows the abort signal, not the caller's auth fence.
          if (!aborted.aborted) switches++
        },
      }),
    })
    handler.handle({ type: 'document', role: 'back-to-tab', webContentsId: 5 })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(signal?.aborted, false)
    const changed = invalidate === 'dispose' ? f.runtime.dispose() : f.authorize(invalidate === 'refresh')
    assert.equal(signal?.aborted, true, 'revocation must cancel before authorization or Space readiness settles')
    await changed
    release()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(switches, 0)
    assert.deepEqual(f.errors, [])
    handler.dispose(); f.destroy()
  })
}

test('authorization subscribers can unsubscribe and cannot prevent other invalidations', async () => {
  const f = fixture([5]); await f.authorize(true)
  const failure = new Error('observer failure')
  const offThrowing = f.runtime.subscribeAuthorization(() => { throw failure })
  let calls = 0
  const off = f.runtime.subscribeAuthorization(() => { calls++ })
  await f.authorize(false)
  assert.equal(calls, 2)
  assert.deepEqual(f.errors, [failure, failure])
  off(); offThrowing()
  await f.authorize(true); f.destroy()
  assert.equal(calls, 2)
})

test('close focus is dispatched at native removal before a delayed undo receipt, not when it resolves', async () => {
  const focused: unknown[] = []
  let finish!: () => void
  const ledger = new Promise<void>(resolve => { finish = resolve })
  const f = fixture([5, 6], 'none', undefined, {
    requestCloseFocus: (id: number, removed: number) => focused.push([id, removed]),
    closeTab: async (id: number) => {
      await f.window.requestCloseBrowserTab(id)
      f.window.emit('browser-tab-model-changed')
      await ledger
      return { closed: true }
    },
  })
  const read = f.window.getBrowserTab
  f.window.getBrowserTab = id => {
    const tab = read(id)
    return tab ? { ...tab, focused: f.window.getBrowserTabModelSnapshot().activeTabId === id } : null
  }
  await f.authorize(true)
  const closing = f.runtime.session.execute({ type: 'close', tabId: 5 })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(focused, [[6, 5]])
  finish(); await closing
  assert.deepEqual(focused, [[6, 5]])
  assert.deepEqual(f.errors, [])
  f.destroy()
})

test('fast close hands off through post-command observation even when receipt precedes native event', async () => {
  const focused: unknown[] = []
  const f = fixture([5, 6], 'none', undefined, {
    requestCloseFocus: (id: number, removed: number) => focused.push([id, removed]),
    closeTab: async (id: number) => ({ closed: await f.window.requestCloseBrowserTab(id) }),
  })
  const read = f.window.getBrowserTab
  f.window.getBrowserTab = id => {
    const tab = read(id)
    return tab ? { ...tab, focused: f.window.getBrowserTabModelSnapshot().activeTabId === id } : null
  }
  await f.authorize(true)
  const closedListeners = f.window.listenerCount('closed')
  await f.runtime.session.execute({ type: 'close', tabId: 5 })
  assert.deepEqual(focused, [[6, 5]])
  assert.equal(f.window.listenerCount('closed'), closedListeners)
  assert.deepEqual(f.errors, [])
  f.destroy()
})

test('window readiness prepares core input but leaves optional services lazy', async () => {
  let calls = 0, optionalLoads = 0
  const f = fixture([5], 'none', undefined, {
    readyCapabilities: ['input'], capabilities: ['input', 'optional'].map(id => ({
      descriptor: { id, title: id, commands: [{ id: 'show', title: 'Show' }] },
      load: async () => { if (id === 'optional') optionalLoads++; return { execute: async () => { calls++ }, dispose() {} } },
    })),
  })
  await f.authorize(true)
  assert.equal(f.ready(), 1)
  const pending = f.runtime.executeWhenReady({ type: 'capability', capability: 'input', command: 'show' })
  assert.equal(calls, 1, 'shortcut returns only after the native input owner is established')
  await pending
  assert.equal(optionalLoads, 0)
  await f.authorize(false)
  await assert.rejects(f.runtime.executeWhenReady({ type: 'capability', capability: 'input', command: 'show' }), /not authorized/)
  assert.equal(calls, 1)
  f.destroy()
})

test('revocation while core input prepares cannot publish a ready window', async () => {
  let resolve!: (service: { execute(): Promise<void>; dispose(): void }) => void
  const f = fixture([5], 'none', undefined, { readyCapabilities: ['input'], capabilities: [{
    descriptor: { id: 'input', title: 'Input', commands: [{ id: 'show', title: 'Show' }] },
    load: () => new Promise(done => { resolve = done }),
  }] })
  const pending = f.authorize(true)
  await new Promise(done => setImmediate(done))
  assert.equal(f.ready(), 0)
  await f.authorize(false)
  resolve({ execute: async () => {}, dispose() {} })
  await pending
  assert.equal(f.ready(), 0)
  assert.equal(f.runtime.isAuthorized(), false)
  f.destroy()
})

test('lazy capabilities cannot revive an old command after authorization is revoked and regranted', async () => {
  let loaded!: (service: { execute(): Promise<unknown>; dispose(): void }) => void
  const loading = new Promise<{ execute(): Promise<unknown>; dispose(): void }>(resolve => { loaded = resolve })
  let calls = 0
  const f = fixture([5], 'replace', undefined, { capabilities: [{
    descriptor: { id: 'tabs', title: 'Tabs', commands: [{ id: 'clear', title: 'Clear' }] }, load: () => loading,
  }] })
  await f.authorize(true)
  const pending = f.runtime.session.execute({ type: 'capability', capability: 'tabs', command: 'clear' })
  void pending.catch(() => {})
  await new Promise(resolve => setImmediate(resolve))
  await f.authorize(false)
  await f.authorize(true)
  loaded({ execute: async () => { calls++; return {} }, dispose() {} })
  await assert.rejects(pending, /not authorized/)
  assert.equal(calls, 0)
  await f.runtime.session.execute({ type: 'capability', capability: 'tabs', command: 'clear' })
  assert.equal(calls, 1)
  f.destroy()
})

test('window-owned optional lifetimes observe immediate authorization revocation and final disposal', async () => {
  const changes: boolean[] = []
  const f = fixture([5], 'replace', undefined, { authorizationChanged: (allowed: boolean) => { changes.push(allowed) } })
  await f.authorize(true)
  assert.equal(changes.at(-1), true)
  let resolve!: (allowed: boolean) => void
  f.holdAuthorization(new Promise<boolean>(done => { resolve = done }))
  assert.equal(changes.at(-1), false)
  resolve(true)
  await new Promise<void>(done => setImmediate(done))
  assert.equal(changes.at(-1), true)
  f.destroy()
  assert.equal(changes.at(-1), false)
  assert.deepEqual(f.errors, [])
})

test('native page close is claimed without React, preserves no-undo policy and last-tab disposition', async () => {
  const calls: unknown[] = []
  const f = fixture([5], 'replace', undefined, {
    closeTab: async (id: number, valid: () => boolean, record: boolean) => {
      calls.push([id, valid(), record])
      return { closed: await f.window.requestCloseBrowserTab(id) }
    },
  })
  await f.authorize(true)
  let claimed = false
  f.window.webContents.emit('browser-tab-close-requested', { preventDefault: () => { claimed = true } }, 5)
  assert.equal(claimed, true)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(calls, [[5, true, false]])
  assert.equal(f.opens(), 1)
  f.destroy()
  assert.equal(f.window.webContents.listenerCount('browser-tab-close-requested'), 0)
})

test('revoked native page closes stay claimed and cannot escape to the renderer', async () => {
  let calls = 0
  const f = fixture([5], 'replace', undefined, { closeTab: async () => { calls++; return { closed: true } } })
  await f.authorize(false)
  let claimed = false
  f.window.webContents.emit('browser-tab-close-requested', { preventDefault: () => { claimed = true } }, 5)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(claimed, true)
  assert.equal(calls, 0)
  assert.match(String(f.errors.at(-1)), /authorized/)
  assert.deepEqual(f.window.getBrowserTabModelSnapshot().ids, [5])
  f.destroy()
})

for (const type of ['close-other', 'close-right'] as const) {
  test(`${type} captures the native plan once before lazy undo policy and preserves its fence`, async () => {
    let calls = 0, resume!: () => void, revision = 9
    let authorized!: () => boolean
    const f = fixture([5, 8, 11], 'replace', undefined, { closeTabs: async (ids: number[], valid: () => boolean, expected: number, modelRevision: string) => {
      authorized = valid
      assert.deepEqual([...ids], [11, 8])
      assert.equal(expected, undefined)
      assert.equal(modelRevision, '9007199254740993')
      await new Promise<void>(resolve => { resume = resolve })
      if (revision !== 9) throw Error('Native revision is stale')
      throw Error('Unexpected mutation')
    } })
    Object.assign(f.window, { getBrowserTabClosePlan: (id: number, mode: string) => {
      calls++; assert.equal(id, 5); assert.equal(mode, type === 'close-other' ? 'other' : 'right')
      return { tabIds: [11, 8], expectedModelRevision: '9007199254740993' }
    } })
    await f.authorize(true)
    const closing = f.runtime.session.execute({ type, tabId: 5 })
    assert.equal(authorized(), true)
    revision++
    resume()
    await assert.rejects(closing, /revision is stale/)
    assert.equal(calls, 1, 'never replan after rejection')
    assert.equal(f.opens(), 0)
    assert.deepEqual(f.window.getBrowserTabModelSnapshot().ids, [5, 8, 11])
    f.destroy()
  })
}

test('close-all group metadata fences survive lazy main close policy without a new native plan', async () => {
  const expectedGroupMetadata = { '7': '{"radius":{"group":{"pinned":false}}}' }
  const f = fixture([5, 8], 'replace', undefined, {
    closeTabs: async (ids: number[], valid: () => boolean, revision: number | undefined, modelRevision: string,
      layoutRevision: string | undefined, metadata: Record<string, string>) => {
      await Promise.resolve()
      assert.equal(valid(), true)
      assert.deepEqual(ids, [8])
      assert.equal(revision, undefined)
      assert.equal(modelRevision, '18446744073709551615')
      assert.equal(layoutRevision, undefined)
      assert.deepEqual(metadata, expectedGroupMetadata)
      return { closedTabIds: [], blockedTabIds: [8] }
    },
  })
  await f.authorize(true)
  await f.runtime.session.execute({ type: 'close-tabs', tabIds: [8], expectedModelRevision: '18446744073709551615', expectedGroupMetadata })
  assert.equal(f.opens(), 0)
  f.destroy()
})

test('a cell close preserves the native layout fence across lazy application policy', async () => {
  let plans = 0
  const f = fixture([5, 8], 'replace', undefined, {
    closeTabs: async (ids: number[], valid: () => boolean, revision: number | undefined, modelRevision: string, layoutRevision: string) => {
      await Promise.resolve()
      assert.deepEqual(ids, [5])
      assert.equal(valid(), true)
      assert.equal(revision, undefined)
      assert.equal(modelRevision, '9007199254740993')
      assert.equal(layoutRevision, '9007199254740995')
      return { closedTabIds: [], blockedTabIds: [5] }
    },
  })
  Object.assign(f.window, { getBrowserTabCellClosePlan: (id: number, cell: string) => {
    plans++
    assert.equal(id, 5); assert.equal(cell, 'pane')
    return { tabIds: [5], expectedModelRevision: '9007199254740993', expectedLayoutRevision: '9007199254740995' }
  } })
  await f.authorize(true)
  await f.runtime.session.execute({ type: 'close-cell', tabId: 5, cellId: 'pane' })
  assert.equal(plans, 1)
  assert.equal(f.opens(), 0)
  f.destroy()
})

test('semantic close rejects missing, foreign and malformed native plans without a fallback', () => {
  const base = { getBrowserTabModelSnapshot: () => { throw Error('Must not derive targets from a snapshot') } }
  assert.throws(() => resolveCloseCommand(base, { type: 'close-other', tabId: 5 }), /getBrowserTabClosePlan/)
  for (const plan of [null, {}, { tabIds: [5], expectedRevision: 1 }, { tabIds: [8, 8], expectedRevision: 1 },
    { tabIds: [-1], expectedRevision: 1 }, { tabIds: [8], expectedRevision: -1 }]) {
    assert.throws(() => resolveCloseCommand({ ...base, getBrowserTabClosePlan: () => plan } as never,
      { type: 'close-other', tabId: 5 }), /Invalid native close plan/)
  }
  assert.deepEqual(resolveCloseCommand({ ...base, getBrowserTabClosePlan: () => ({ tabIds: [], expectedModelRevision: '12' }) },
    { type: 'close-right', tabId: 5 }), { type: 'close-tabs', tabIds: [], expectedModelRevision: '12' })
})

test('application close hooks receive a revocable authorization fence', async () => {
  let valid!: () => boolean
  let complete!: (value: { closed: boolean }) => void
  const f = fixture([5], 'replace', undefined, { closeTab: (_id: number, authorized: () => boolean) => {
    valid = authorized
    return new Promise<{ closed: boolean }>(resolve => { complete = resolve })
  } })
  await f.authorize(true)
  const closing = f.runtime.session.execute({ type: 'close', tabId: 5 })
  assert.equal(valid(), true)
  await f.authorize(false)
  assert.equal(valid(), false)
  complete({ closed: false })
  assert.deepEqual(await closing, { closed: false })
  assert.equal(f.opens(), 0)
  f.destroy()
})

test('active close resolves fresh native selection once before asynchronous application policy', async () => {
  const targets: number[] = []
  let resume!: () => void
  const f = fixture([5, 8], 'replace', undefined, { closeTab: async (id: number, authorized: () => boolean) => {
    targets.push(id)
    await new Promise<void>(resolve => { resume = resolve })
    return { closed: authorized() && await f.window.requestCloseBrowserTab(id) }
  } })
  await f.authorize(true)
  const read = f.window.getBrowserTabModelSnapshot
  let active = 8
  f.window.getBrowserTabModelSnapshot = () => ({ ...read(), activeTabId: active })
  assert.equal(f.runtime.session.getSnapshot().model.activeTabId, 5, 'cached observation is intentionally behind native')
  const closing = f.runtime.session.execute({ type: 'close-active' })
  active = 5
  resume()
  assert.deepEqual(await closing, { closed: true })
  assert.deepEqual(targets, [8])
  assert.deepEqual(f.runtime.session.getSnapshot().model.ids, [5])
  assert.equal(f.opens(), 0)
  f.destroy()
})

for (const disposition of ['none', 'replace', 'close-window'] as const) {
  test(`active close applies main last-tab policy only after acceptance (${disposition})`, async () => {
    const f = fixture([5], disposition)
    const close = f.window.requestCloseBrowserTab
    f.window.requestCloseBrowserTab = async () => false
    await f.authorize(true)
    assert.equal((await f.runtime.session.execute({ type: 'close-active' }) as { closed: boolean }).closed, false)
    assert.equal(f.opens(), 0)
    assert.equal(f.closes(), 0)
    f.window.requestCloseBrowserTab = close
    assert.deepEqual(await f.runtime.session.execute({ type: 'close-active' }), { closed: true })
    assert.equal(f.opens(), disposition === 'replace' ? 1 : 0)
    assert.equal(f.closes(), disposition === 'close-window' ? 1 : 0)
    f.destroy()
  })
}

test('empty and unauthorized active closes do not manufacture a target or replacement', async () => {
  let closes = 0
  const f = fixture([], 'replace', undefined, { initializeEmptyWindow: false,
    closeTab: async () => { closes++; return { closed: true } } })
  await assert.rejects(f.runtime.session.execute({ type: 'close-active' }), /authorized/)
  await f.authorize(true)
  assert.equal((await f.runtime.session.execute({ type: 'close-active' }) as { closed: boolean }).closed, false)
  assert.equal(closes, 0)
  assert.equal(f.opens(), 0)
  f.destroy()
})

test('active close policy receives the same revocation fence as targeted close', async () => {
  let resume!: () => void
  const f = fixture([5], 'replace', undefined, { closeTab: async (id: number, authorized: () => boolean) => {
    await new Promise<void>(resolve => { resume = resolve })
    return { closed: authorized() && await f.window.requestCloseBrowserTab(id) }
  } })
  await f.authorize(true)
  const closing = f.runtime.session.execute({ type: 'close-active' })
  await f.authorize(false)
  await f.authorize(true)
  resume()
  assert.deepEqual(await closing, { closed: false })
  assert.deepEqual(f.runtime.session.getSnapshot().model.ids, [5])
  assert.equal(f.opens(), 0)
  f.destroy()
})

for (const disposition of ['none', 'replace', 'close-window'] as const) {
  test(`batch close applies ${disposition} once after native acceptance, not per removed tab`, async () => {
    let calls = 0
    const f = fixture([5, 8], disposition, undefined, {
      closeTabs: async (ids: number[], authorized: () => boolean, revision: number) => {
        calls++
        assert.deepEqual(ids, [5, 8])
        assert.equal(revision, 0)
        assert.equal(authorized(), true)
        await f.window.requestCloseBrowserTab(5)
        await f.window.requestCloseBrowserTab(8)
        return { closedTabIds: [5, 8], blockedTabIds: [], ids: [], activeTabId: null,
          acceptedRevision: 1, acceptedLayoutRevision: 1, results: { 5: { closed: true }, 8: { closed: true } } }
      },
    })
    await f.authorize(true)
    await f.runtime.session.execute({ type: 'close-tabs', tabIds: [5, 8], expectedRevision: 0 })
    assert.equal(calls, 1)
    assert.equal(f.opens(), disposition === 'replace' ? 1 : 0)
    assert.equal(f.closes(), disposition === 'close-window' ? 1 : 0)
    f.destroy()
  })
}

test('production normal windows keep an empty workspace; only popups close', () => {
  const main = ts.createSourceFile('index.ts', readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  const policies: ts.Expression[] = []
  const visit = (node: ts.Node) => {
    if (ts.isNewExpression(node) && node.expression.getText(main) === 'RadiusWindowRuntime') {
      const policy = node.arguments?.[1]
      if (policy && ts.isObjectLiteralExpression(policy)) {
        for (const member of policy.properties) {
          if (ts.isPropertyAssignment(member) && member.name.getText(main) === 'lastTabDisposition') policies.push(member.initializer)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(main)
  assert.equal(policies.length, 1)
  for (const chromeStyle of ['browser', 'page-popup']) {
    assert.equal(vm.runInNewContext(policies[0].getText(main), { chromeStyle }), chromeStyle === 'browser' ? 'none' : 'close-window')
  }
})

for (const type of ['close', 'close-active', 'close-page'] as const) {
  test(`${type}: final close stays empty through reauthorization and explicit reopen`, async () => {
    const f = fixture([5])
    await f.authorize(true)
    const close = (tabId: number): BrowserWindowCommand => type === 'close-active' ? { type } : { type, tabId }
    assert.deepEqual(await f.runtime.session.execute(close(5)), { closed: true })
    assert.deepEqual(f.runtime.session.getSnapshot().model.ids, [])
    assert.equal(f.runtime.session.getSnapshot().model.activeTabId, null)
    assert.equal((await f.runtime.session.execute({ type: 'close-active' }) as { closed: boolean }).closed, false)
    await f.authorize(false)
    await f.authorize(true)
    assert.equal(f.opens(), 0)
    assert.equal(f.closes(), 0)
    await f.runtime.session.execute({ type: 'open' })
    assert.equal(f.opens(), 1)
    assert.deepEqual(await f.runtime.session.execute(close(101)), { closed: true })
    assert.deepEqual(f.runtime.session.getSnapshot().model.ids, [])
    assert.equal(f.opens(), 1)
    assert.equal(f.closes(), 0)
    f.destroy()
  })
}

test('Radius capability descriptions are available before their lazy implementation loads', async () => {
  let loads = 0, disposed = 0
  const f = fixture([5], 'replace', undefined, { capabilities: [{
    descriptor: { id: 'undo', title: 'Undo', commands: [{ id: 'restore', title: 'Restore' }] },
    load: async () => { loads++; return { execute: async () => true, dispose: () => { disposed++ } } },
  }] })
  assert.equal(loads, 0)
  assert.equal(f.runtime.session.getSnapshot().capabilities?.[0].id, 'undo')
  await f.authorize(true)
  assert.equal(loads, 0)
  assert.equal(await f.runtime.session.execute({ type: 'capability', capability: 'undo', command: 'restore' }), true)
  assert.equal(loads, 1)
  const off = f.runtime.session.subscribe(() => {})
  off()
  assert.equal(disposed, 0)
  f.destroy()
  assert.equal(disposed, 1)
})

test('fresh window initialization is authorized, native and independent of a UI adapter', async () => {
  const f = fixture()
  await Promise.resolve()
  assert.equal(f.opens(), 0)
  await f.authorize(true)
  assert.equal(f.runtime.isAuthorized(), true)
  assert.equal(f.opens(), 1)
  assert.equal(f.ready(), 1)
  assert.deepEqual(f.runtime.session.getSnapshot().model.ids, [101])
  await f.authorize(false)
  assert.equal(f.runtime.isAuthorized(), false)
  await f.authorize(true)
  assert.equal(f.opens(), 1, 'reauthorization does not replay startup')
  Object.defineProperty(f.window, 'webContents', { get() { throw Error('Object has been destroyed') } })
  f.window.emit('closed')
  assert.equal(f.runtime.isAuthorized(), false)
  assert.throws(f.runtime.session.getSnapshot, /not running/)
})

test('restored native tabs are never replaced by fresh-window initialization', async () => {
  const f = fixture([5, 8])
  await f.authorize(true)
  assert.equal(f.opens(), 0)
  assert.deepEqual(f.runtime.session.getSnapshot().model.ids, [5, 8])
  f.runtime.dispose()
})

test('an incoming URL initializes exactly one tab and does not replace later new-tab policy', async () => {
  const f = fixture([], 'replace', 'https://private.test/incoming')
  await f.authorize(true)
  assert.equal(f.opens(), 1)
  assert.deepEqual(f.requestedUrls, ['https://private.test/incoming'])
  await f.runtime.session.execute({ type: 'close', tabId: 101 })
  assert.deepEqual(f.requestedUrls, ['https://private.test/incoming', undefined])
  f.runtime.dispose()
})

test('main URL intents wait for the latest authorization without waiting for a renderer document', async () => {
  const f = fixture([5])
  const authorization = f.authorize(true)
  await f.runtime.executeWhenReady({type:'open',url:'https://native.test/',active:false})
  await authorization
  assert.equal(f.opens(),1)
  await f.authorize(false)
  await assert.rejects(f.runtime.executeWhenReady({type:'open'}),/authoriz/i)
  assert.equal(f.opens(),1)
  f.destroy()
  await assert.rejects(f.runtime.executeWhenReady({type:'open'}),/closed/i)
})

test('closing a window rejects queued main intents even when auth is blocked indefinitely', async () => {
  const f=fixture([5])
  f.holdAuthorization(new Promise<boolean>(()=>{}))
  const pending=f.runtime.executeWhenReady({type:'open'})
  f.destroy()
  await assert.rejects(pending,/closed/)
  assert.equal(f.opens(),0)
})

test('closing the last normal tab leaves an empty native window without a renderer', async () => {
  const f = fixture([5, 8])
  await f.authorize(true)
  assert.deepEqual(await f.runtime.session.execute({ type: 'close', tabId: 5 }), { closed: true })
  assert.equal(f.opens(), 0)
  assert.deepEqual(await f.runtime.session.execute({ type: 'close', tabId: 8 }), { closed: true })
  assert.equal(f.opens(), 0)
  assert.equal(f.closes(), 0)
  assert.deepEqual(f.runtime.session.getSnapshot().model.ids, [])
  f.runtime.dispose()
})

test('a popup closes after its final accepted close and never creates a new tab', async () => {
  const f = fixture([5], 'close-window')
  await f.authorize(true)
  await f.runtime.session.execute({ type: 'close', tabId: 5 })
  assert.equal(f.closes(), 1)
  assert.equal(f.opens(), 0)
  f.runtime.dispose()
})

test('a declined close neither replaces the tab nor closes its window', async () => {
  for (const disposition of ['replace', 'close-window'] as const) {
    const f = fixture([5], disposition)
    f.window.requestCloseBrowserTab = async () => false
    await f.authorize(true)
    assert.deepEqual(await f.runtime.session.execute({ type: 'close', tabId: 5 }), { closed: false })
    assert.equal(f.opens(), 0)
    assert.equal(f.closes(), 0)
    assert.deepEqual(f.runtime.session.getSnapshot().model.ids, [5])
    f.runtime.dispose()
  }
})

test('a tab created while beforeunload is pending is retained instead of replaced', async () => {
  const f = fixture([5])
  await f.authorize(true)
  const close = f.window.requestCloseBrowserTab
  let reply!: (accepted: boolean) => void
  f.window.requestCloseBrowserTab = async id => {
    await new Promise<boolean>(resolve => { reply = resolve })
    return close(id)
  }
  const pending = f.runtime.session.execute({ type: 'close', tabId: 5 })
  await f.runtime.session.execute({ type: 'open' })
  reply(true)
  await pending
  assert.equal(f.opens(), 1)
  assert.deepEqual(f.runtime.session.getSnapshot().model.ids, [101])
  f.runtime.dispose()
})

test('concurrent accepted closes create only one replacement when explicitly requested', async () => {
  const f = fixture([5, 8], 'replace')
  await f.authorize(true)
  await Promise.all([5, 8].map(tabId => f.runtime.session.execute({ type: 'close', tabId })))
  assert.equal(f.opens(), 1)
  assert.deepEqual(f.runtime.session.getSnapshot().model.ids, [101])
  f.runtime.dispose()
})

test('authorization changes and destruction fence late close completion', async () => {
  for (const invalidate of ['revoke', 'reauthorize', 'destroy'] as const) {
    const f = fixture([5])
    await f.authorize(true)
    const close = f.window.requestCloseBrowserTab
    let reply!: () => void
    f.window.requestCloseBrowserTab = async id => {
      await new Promise<void>(resolve => { reply = resolve })
      return close(id)
    }
    const pending = f.runtime.session.execute({ type: 'close', tabId: 5 })
    if (invalidate === 'destroy') f.destroy()
    else {
      await f.authorize(false)
      if (invalidate === 'reauthorize') await f.authorize(true)
    }
    reply()
    await pending
    assert.equal(f.opens(), 0, invalidate)
    assert.equal(f.closes(), 0, invalidate)
    f.runtime.dispose()
  }
})
