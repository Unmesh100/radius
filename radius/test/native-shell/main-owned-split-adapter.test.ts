import assert from 'node:assert/strict'
import test from 'node:test'
import { RendererTabSplitService } from '../../src/renderer/features/tabs/runtime/renderer-tab-split-service'
import { startWindowSession } from '../../src/renderer/browser-runtime/window-session'
import type { BrowserWindowCommand, BrowserWindowSnapshot } from '@inspector/browser-runtime'

test('managed split adapters dispatch without a renderer content binding and never retry a rejected command', async () => {
  const original = globalThis.window
  const commands: BrowserWindowCommand[] = []
  let dispose = () => {}, rejected = false
  const snapshot: BrowserWindowSnapshot = { revision: 1, model: { revision: 12, layoutRevision: 8,
    ids: [1, 2], activeTabId: 1, states: [{ id: 1 }, { id: 2 }], groups: [],
    layout: { slots: [{ id: 'slot', root: { kind: 'leaf', id: 'cell', tabId: 1 } }], activeSlotId: 'slot', focusedCellId: 'cell' } } }
  Object.assign(globalThis, { window: {
    webContents: {}, addEventListener: (_event: string, callback: () => void) => { dispose = callback },
    browserShell: { windowSession: { connect: async () => snapshot, disconnect: async () => {}, subscribe: () => () => {},
      command: async (_token: string, command: BrowserWindowCommand) => {
        commands.push(command)
        if (rejected) throw Error('native split rejected')
        return { tabId: 3, revision: 13, layoutRevision: 9 }
      } } },
  } })
  try {
    await startWindowSession()
    const service = new RendererTabSplitService()
    assert.equal(await service.splitTabWithNewTab('down'), 3)
    await service.splitTabWithTab(2, 'left')
    await service.moveSplitTab(2, 'right')
    await service.separateTabFromSplit(2, { wholeSplit: true })
    await service.focusAdjacentSplitPane('up')
    assert.deepEqual(commands, [
      { type: 'capability', capability: 'splits', command: 'open-picker', argument: { tabId: 1, direction: 'down', expectedRevision: 12, expectedLayoutRevision: 8 } },
      { type: 'capability', capability: 'splits', command: 'drop', argument: { tabId: 1, targetTabId: 2, direction: 'left', expectedRevision: 12, expectedLayoutRevision: 8 } },
      { type: 'capability', capability: 'splits', command: 'move', argument: { tabId: 2, direction: 'right', expectedRevision: 12, expectedLayoutRevision: 8 } },
      { type: 'capability', capability: 'splits', command: 'separate', argument: { tabId: 2, wholeSplit: true, expectedRevision: 12, expectedLayoutRevision: 8 } },
      { type: 'capability', capability: 'splits', command: 'focus-adjacent', argument: 'up' },
    ])
    rejected = true
    await assert.rejects(service.moveSplitTab(2, 'left'), /native split rejected/)
    assert.equal(commands.length, 6)
    rejected = false
    const callbacks: number[] = []
    assert.equal(await service.splitTabWithUrl('https://example.test/', 'down', {
      anchorTabId: 1, onTabCreated: id => callbacks.push(id),
    }), 3)
    assert.deepEqual(commands.at(-1), { type: 'capability', capability: 'splits', command: 'open-url',
      argument: { tabId: 1, direction: 'down', url: 'https://example.test/', expectedRevision: 12, expectedLayoutRevision: 8 } })
    assert.deepEqual(callbacks, [3])
    rejected = true
    await assert.rejects(service.splitTabWithUrl('https://example.test/', 'down', {
      anchorTabId: 1, onTabCreated: id => callbacks.push(id),
    }), /native split rejected/)
    assert.deepEqual(callbacks, [3], 'a rejected create cannot bind a destination conversation')
  } finally { dispose(); Object.assign(globalThis, { window: original }) }
})
