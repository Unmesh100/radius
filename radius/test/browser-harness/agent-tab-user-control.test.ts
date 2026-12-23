import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import * as contract from '../../src/shared/tabs/agent-tabs'
import * as leases from '../../src/main/features/browser-harness/rpc/browser-harness-control-lease'
import * as turns from '../../src/main/features/browser-harness/rpc/browser-harness-turn-registry'
import * as agentTabTargetPolicy from '../../src/main/features/browser-harness/agent-tabs/agent-tab-target-policy'
import * as chatSurface from '../../src/main/features/browser-harness/session/chat-surface-url'
import { AgentPage } from '../../src/main/features/browser-harness/session/agent-page'
import { AgentBrowserSessionRegistry } from '../../src/main/features/browser-harness/session/session-registry'
import { FakeCdp, FakeWebContents, makeHarnessContext } from './helpers/session-fakes'
import { AgentTabsOwnershipStore } from '../../src/renderer/features/tabs/agent-tabs/agent-tabs-ownership-store'
import { NativeAgentTabsService } from '../../src/main/features/browser-harness/agent-tabs/native-agent-tabs-service'
import type { BrowserWindowModel } from '../../src/shared/browser-runtime/window-session'
import type { WebContents } from 'electron'

const require = createRequire(import.meta.url)

function loadSource<T>(path: string, dependencies: Record<string, unknown>): T {
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const exports = {}
  vm.runInNewContext(code, { exports, process, console, setTimeout, clearTimeout,
    require: (name: string) => name in dependencies ? dependencies[name] : require(name),
  })
  return exports as T
}

async function fixture(browserSessions = new AgentBrowserSessionRegistry(() => {
  throw new Error('User control must not create a browser session')
})) {
  const ownership = new AgentTabsOwnershipStore()
  const tabs = [71, 72, 73].map(tabId => ({ tabId, browserTabId: tabId,
    browserWindowId: 1, title: `Tab ${tabId}`, url: `https://example.test/${tabId}`,
    active: tabId === 71, pinned: false, favicons: [],
  }))
  const closed: number[] = []
  const model: BrowserWindowModel = { ids: tabs.map(tab => tab.tabId), states: tabs.map(tab => ({...tab,id:tab.tabId})),
    activeTabId: 71, groups: [], revision: 0, layoutRevision: 0, layout: {slots:[],activeSlotId:null,focusedCellId:null} }
  const native = new NativeAgentTabsService({ read: () => model,
    execute: async command => {
      if (command.type === 'close') closed.push(command.tabId)
      return {closed:true,materialized:true}
    }, transaction: () => { throw new Error('Borrowed tabs must not be regrouped') },
  }, ownership)
  type Handler = (event: { sender: WebContents; senderFrame?: unknown }, request: contract.AgentTabUserControlRequest) => Promise<contract.AgentTabUserControlResponse>
  let handler!: Handler
  const ipcMain = Object.assign(new EventEmitter(), { handle: (channel: string, callback: Handler) => {
    assert.equal(channel, contract.AGENT_TABS_USER_CONTROL_CHANNEL)
    handler = callback
  } })
  let resumeRelease!: () => void
  const releaseGate = new Promise<void>(resolve => { resumeRelease = resolve })
  const frame = {url:'radius://trusted-shell'}
  const host = { id: 1, mainFrame: frame, isDestroyed: () => false,
    send: () => assert.fail('Agent commands cannot depend on renderer IPC'),
  } as unknown as WebContents
  const controller = loadSource<typeof import('../../src/main/features/browser-harness/agent-tabs/agent-tabs-controller')>(
    '../../src/main/features/browser-harness/agent-tabs/agent-tabs-controller.ts', {
      electron: { ipcMain }, '@shared/tabs/agent-tabs': contract,
      '../rpc/browser-harness-turn-registry.ts': turns, '../session/chat-surface-url.ts': chatSurface,
      './agent-tab-target-policy.ts': agentTabTargetPolicy,
    },
  ).agentTabsController
  controller.registerWindow(host, { ownership, ownsOwner: ownerId => native.ownsOwner(ownerId),
    handleCommand: async command => {
      if (command.kind === 'releaseOwner') await releaseGate
      return native.handleCommand(command)
    },
  }, () => frame.url === 'radius://trusted-shell')
  const removedCursors: string[] = []
  const main = loadSource<typeof import('../../src/main/features/browser-harness/agent-tabs/agent-tab-user-control')>(
    '../../src/main/features/browser-harness/agent-tabs/agent-tab-user-control.ts', {
      electron: { ipcMain }, '@shared/tabs/agent-tabs': contract,
      './agent-tabs-controller': { agentTabsController: controller },
      '../rpc/browser-harness-turn-registry': turns,
      '../rpc/browser-harness-control-lease': leases,
      '../session/index': { browserSessions },
      '../cursor/browser-harness-cursor': { unregisterBrowserHarnessCursorTurn: (lease: contract.AgentTabUserControlRequest['controlLease']) => {
        removedCursors.push(lease.turnId)
        turns.unregisterBrowserHarnessTurn(lease)
      } },
    },
  )
  const cancelled: string[] = []
  main.registerAgentTabUserControl(request => {
    assert.equal(leases.isBrowserHarnessControlLeaseActive(lease), false,
      'Browser input must be revoked before runtime cancellation')
    cancelled.push(`${request.requestId}:${request.turnId}`)
  })
  const lease = leases.createBrowserHarnessControlLease({ requestId: 'control-test', turnId: 'control-test-turn' })
  const other = leases.createBrowserHarnessControlLease({ requestId: 'unrelated-test', turnId: 'unrelated-test-turn' })
  turns.registerBrowserHarnessTurn(lease, host)
  turns.registerBrowserHarnessTurn(other, host)
  assert.equal((await controller.claim({ controlLease: lease }, { tabId: '71' })).ok, true)
  assert.equal((await controller.claim({ controlLease: lease }, { tabId: '72' })).ok, true)
  assert.equal((await controller.claim({ controlLease: other }, { tabId: '73' })).ok, true)
  return { ownership, cancelled, removedCursors, closed, lease, other, host, resumeRelease,
    replaceDocument: () => { frame.url = 'https://unrelated.test/' },
    handler: ((event, request) => handler({senderFrame:event.sender.mainFrame,...event}, request)) as Handler,
    async cleanup() {
      resumeRelease()
      for (const value of [lease, other]) {
        leases.releaseBrowserHarnessControlLease(value)
        turns.unregisterBrowserHarnessTurn(value)
      }
      await browserSessions.disposeAll('idle')
    },
  }
}

for (const action of ['take-control', 'stop'] as const) {
  test(`${action} revokes browser input before cleanup and releases only the controlling turn`, async () => {
    const f = await fixture()
    try {
      const pending = f.handler({ sender: f.host }, { controlLease: f.lease, action })
      assert.throws(() => leases.assertBrowserHarnessControlLeaseActive(f.lease, 'browser_run'), /user took control/)
      assert.equal(leases.reactivateBrowserHarnessControlLease(f.lease), false)
      leases.adoptBrowserHarnessControlLease(f.lease, 'claude-code')
      assert.equal(leases.isBrowserHarnessControlLeaseActive(f.lease), false)
      assert.throws(() => leases.assertBrowserHarnessControlLeaseActive(f.lease, 'browser_run'), /user took control/)
      leases.releaseBrowserHarnessControlLease(f.lease)
      leases.adoptBrowserHarnessControlLease(f.lease, 'claude-code', 'user-takeover')
      assert.equal(leases.isBrowserHarnessControlLeaseActive(f.lease), false)
      assert.throws(() => leases.assertBrowserHarnessControlLeaseActive(f.lease, 'browser_run'), /user took control/)
      assert.deepEqual(f.cancelled, action === 'stop' ? ['control-test:control-test-turn'] : [])
      assert.deepEqual(f.removedCursors, [f.lease.turnId])
      assert.equal(leases.isBrowserHarnessControlLeaseActive(f.other), true)
      f.resumeRelease()
      assert.equal((await pending).ok, true)
      assert.deepEqual([...f.ownership.claimedTabIds()], [73])
      assert.deepEqual(f.closed, [], 'Taking control leaves the pages open')
      assert.equal((await f.handler({ sender: f.host }, { controlLease: f.lease, action })).ok, false,
        'Repeated or stale requests cannot cancel a replacement run')
    } finally { await f.cleanup() }
  })
}

test('a foreign renderer or invalid lease cannot take over or stop a run', async () => {
  const f = await fixture()
  try {
    for (const action of ['take-control', 'stop'] as const) {
      assert.equal((await f.handler({ sender: { id: 999 } as WebContents }, { controlLease: f.lease, action })).ok, false)
      assert.equal((await f.handler({ sender: f.host }, { controlLease: { ...f.lease, token: 'wrong' }, action })).ok, false)
    }
    assert.equal(leases.isBrowserHarnessControlLeaseActive(f.lease), true)
    assert.deepEqual(f.cancelled, [])
    assert.deepEqual(f.removedCursors, [])
    assert.deepEqual([...f.ownership.claimedTabIds()], [71, 72, 73])
  } finally { await f.cleanup() }
})

test('a subframe or unrelated replacement document cannot reuse retained control leases', async () => {
  const f = await fixture()
  try {
    assert.equal((await f.handler({sender:f.host,senderFrame:{}}, {controlLease:f.lease,action:'stop'})).ok, false)
    f.replaceDocument()
    assert.equal((await f.handler({sender:f.host}, {controlLease:f.lease,action:'stop'})).ok, false)
    assert.equal(leases.isBrowserHarnessControlLeaseActive(f.lease), true)
    assert.deepEqual(f.cancelled, [])
  } finally { await f.cleanup() }
})

for (const action of ['take-control', 'stop'] as const) {
  test(`${action} restores only its leased viewports, including an in-flight pane probe`, async (t) => {
    const previous = process.env.INSPECTOR_AGENT_DESKTOP_VIEWPORT
    process.env.INSPECTOR_AGENT_DESKTOP_VIEWPORT = '1'
    t.after(() => {
      if (previous === undefined) delete process.env.INSPECTOR_AGENT_DESKTOP_VIEWPORT
      else process.env.INSPECTOR_AGENT_DESKTOP_VIEWPORT = previous
    })
    const pages = new Map<number, { page: AgentPage; cdp: FakeCdp; resize: EventEmitter }>()
    const registry = new AgentBrowserSessionRegistry(() => ({
      noteShell: () => {},
      createOwnedPage: async () => { throw new Error('Unexpected page creation') },
      findWebContentsById: () => null,
      findWebContentsByBrowserTabId: () => null,
      releaseRendererPage: async () => {},
      wrapBorrowedPage: wc => {
        const cdp = new FakeCdp()
        cdp.evaluatePageFunctionImpl = async () => ({ width: 616, height: 778 })
        const resize = new EventEmitter()
        const page = new AgentPage({
          wc, kind: 'borrowed', presentation: 'projected', cdp,
          onPaneResize: listener => {
            resize.on('resize', listener)
            return () => { resize.off('resize', listener) }
          },
        })
        page.markReady()
        pages.set(wc.id, { page, cdp, resize })
        return page
      },
    }))
    const f = await fixture(registry)
    let finishProbe!: (pane: { width: number; height: number }) => void
    let pending: ReturnType<typeof f.handler> | undefined
    try {
      for (const [id, lease, conversationId] of [
        [71, f.lease, 'controlled'],
        [72, f.lease, 'controlled'],
        [73, f.other, 'unrelated'],
        [74, { ...f.lease, token: 'replacement' }, 'controlled'],
      ] as const) {
        const context = { ...makeHarnessContext({ conversationId }), controlLease: lease }
        registry.for(context).bindWebContents(new FakeWebContents(id, `https://example.test/${id}`).asWebContents(), {
          rendererManaged: true, context,
        })
      }
      for (const id of [71, 73, 74]) {
        assert.equal(await pages.get(id)!.page.ensureDesktopViewport(), true)
      }
      const probing = pages.get(72)!
      let markProbeStarted!: () => void
      const probeStarted = new Promise<void>(resolve => { markProbeStarted = resolve })
      probing.cdp.evaluatePageFunctionImpl = () => {
        markProbeStarted()
        return new Promise(resolve => { finishProbe = resolve })
      }
      const applying = probing.page.ensureDesktopViewport()
      await probeStarted

      f.resumeRelease()
      pending = f.handler({ sender: f.host }, { controlLease: f.lease, action })
      assert.equal(leases.isBrowserHarnessControlLeaseActive(f.lease), false)
      assert.deepEqual(f.cancelled, action === 'stop' ? ['control-test:control-test-turn'] : [])
      assert.equal(pages.get(71)!.resize.listenerCount('resize'), 0,
        'Takeover must disarm existing resize listeners before waiting for a probe')
      finishProbe({ width: 616, height: 778 })
      await applying
      assert.equal((await pending).ok, true)

      for (const id of [71, 72]) {
        const { page, cdp, resize } = pages.get(id)!
        assert.equal(page.hasDesktopViewport(), false, `Tab ${id} must regain its real layout`)
        assert.equal(resize.listenerCount('resize'), 0, `Tab ${id} must stop replanning on resize`)
        assert.deepEqual(cdp.sent.map(entry => entry.method), [
          'Emulation.setDeviceMetricsOverride', 'Emulation.clearDeviceMetricsOverride',
        ])
        assert.equal(cdp.inputScales.at(-1), 1)
        assert.equal(page.wc.isDestroyed(), false)
      }
      for (const id of [73, 74]) {
        assert.equal(pages.get(id)!.page.hasDesktopViewport(), true,
          'Other leases must keep their viewport, including a replacement token in the same session')
        assert.equal(pages.get(id)!.resize.listenerCount('resize'), 1)
      }
      assert.deepEqual([...f.ownership.claimedTabIds()], [73])
      assert.deepEqual(f.closed, [])
      assert.equal(registry.sessionCount(), 2, 'Takeover must not create or dispose conversations')
    } finally {
      finishProbe?.({ width: 616, height: 778 })
      await pending
      await f.cleanup()
    }
  })
}
