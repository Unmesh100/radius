import assert from 'node:assert/strict'
import test from 'node:test'
import { WindowSplitService } from '../../src/main/browser-runtime/window-splits'
import type { BrowserWindowCommand, BrowserWindowModel } from '@inspector/browser-runtime'
import type { SplitWithTabMenuShowRequest, SplitWithTabMenuShowResponse } from '@shared/split-with-tab/contracts'

const fence = { tabId: 1, cellId: 'one', expectedRevision: 3, expectedLayoutRevision: 2 }
const anchorRect = { x: 10, y: 20, width: 30, height: 40 }
function fixture(options: { create?: boolean; failPicker?: boolean } = {}) {
  let allowed = true, changed = () => {}
  let model: BrowserWindowModel = { revision: 3, layoutRevision: 2, ids: [1, 2, 3], activeTabId: 1,
    states: [{ id: 1, pinned: false }, { id: 2 }, { id: 3, pinned: true }], groups: [],
    layout: { slots: [1, 2, 3].map((id, index) => ({ id: `slot-${id}`, root: {
      kind: 'leaf' as const, tabId: id, id: ['one', 'two', 'three'][index],
    } })), activeSlotId: 'slot-1', focusedCellId: 'one' } }
  const calls: BrowserWindowCommand[] = [], shown: SplitWithTabMenuShowRequest[] = [], hidden: string[] = []
  const replies: Array<(response: SplitWithTabMenuShowResponse) => void> = []
  const service = new WindowSplitService({ read: () => model, authorize: () => () => allowed,
    observe: listener => { changed = listener; return () => { changed = () => {} } },
    execute: async command => {
      calls.push(command)
      if (command.type === 'select' && command.target.kind === 'tab') {
        await Promise.resolve() // Let a second key arrive before native selection completes.
        assert.equal(command.expectedRevision, model.revision)
        model = { ...model, revision: model.revision + 1, activeTabId: command.target.tabId,
          layout: { ...model.layout, focusedCellId: command.target.cellId ?? null } }
      }
      if (options.create && command.type === 'open') {
        model = { ...model, revision: 4, layoutRevision: 3, activeTabId: 4, ids: [...model.ids, 4],
          states: [...model.states, { id: 4, url: command.url }],
          layout: { activeSlotId: 'slot-1', focusedCellId: 'four', slots: [{ id: 'slot-1', root: {
            kind: 'split', id: 'split', axis: 'horizontal', children: [
              { kind: 'leaf', id: 'one', tabId: 1 }, { kind: 'leaf', id: 'four', tabId: 4 },
            ],
          } }] } }
        return { tabId: 4, acceptedRevision: 4, acceptedLayoutRevision: 3 }
      }
      if (options.failPicker && command.type === 'capability') throw Error('Picker unavailable')
      if (command.type === 'close-tabs') return { closedTabIds: [...command.tabIds], activeTabId: 1 }
      return { revision: 4, layoutRevision: 3 }
    },
    show: request => { shown.push(request); return new Promise(resolve => replies.push(resolve)) },
    hide: id => { hidden.push(id) },
  })
  return { service, calls, shown, hidden, replies, revoke: () => { allowed = false },
    change: (patch: Partial<BrowserWindowModel>) => { model = { ...model, ...patch }; changed() } }
}

test('rapid pane moves resolve each neighbor from the committed native selection', async () => {
  const f = fixture()
  f.change({ layout: { activeSlotId: 'stack', focusedCellId: 'cell-1', slots: [
    { id: 'stack', root: { kind: 'split', id: 'rows', axis: 'vertical',
      children: [1, 2, 3].map(tabId => ({ kind: 'leaf', tabId, id: `cell-${tabId}` })) } },
  ] } })
  await Promise.all(['down', 'down', 'next', 'up', 'previous', 'up'].map(direction =>
    f.service.execute('focus-adjacent', direction)))
  assert.deepEqual(f.calls, [2, 3, 2, 1].map((tabId, index) => ({
    type: 'select', target: { kind: 'tab', tabId, cellId: `cell-${tabId}` }, expectedRevision: 3 + index,
  })))
})

for (const direction of ['left', 'right', 'up', 'down']) test(`native new split opens the blank-pane picker: ${direction}`, async () => {
  const f = fixture({ create: true })
  assert.deepEqual(await f.service.execute('open-picker', { ...fence, direction }),
    { tabId: 4, acceptedRevision: 4, acceptedLayoutRevision: 3 })
  assert.deepEqual(f.calls, [
    { type: 'open', url: 'about:blank', placement: { splitTabId: 1, direction }, expectedRevision: 3 },
    { type: 'capability', capability: 'omnibox', command: 'focus-split', argument: { tabId: 4, splitAnchorTabId: 1 } },
  ])
})

test('failed picker launch retires only the blank companion created by that command', async () => {
  const f = fixture({ create: true, failPicker: true })
  await assert.rejects(f.service.execute('open-picker', { ...fence, direction: 'right' }), /Picker unavailable/)
  assert.deepEqual(f.calls.at(-1), { type: 'close-tabs', tabIds: [4], expectedRevision: 4 })
})

test('main split mechanics are semantic commands with both native revisions and no replacement layout', async () => {
  const f = fixture()
  for (const [command, extra] of [['split', { targetTabId: 2, direction: 'down' }], ['move', { direction: 'left' }], ['separate', { wholeSplit: true }]] as const) {
    await f.service.execute(command, { ...fence, ...extra })
    assert.deepEqual(f.calls.at(-1), { type: 'split-command', command: { type: command,
      tabId: 1, expectedRevision: 3, expectedLayoutRevision: 2, ...extra } })
  }
  await f.service.execute('open', { ...fence, direction: 'up', url: 'https://example.test/' })
  assert.deepEqual(f.calls.at(-1), { type: 'open', url: 'https://example.test/', placement: { splitTabId: 1, direction: 'up' }, expectedRevision: 3 })
})

test('split size and selected pane are forwarded in the single native command', async () => {
  const f = fixture()
  await f.service.execute('split', { ...fence, targetTabId: 2, direction: 'left', size: 0.3, activeTab: 'anchor' })
  assert.deepEqual(f.calls, [{ type: 'split-command', command: { type: 'split', tabId: 1, targetTabId: 2,
    direction: 'left', size: 0.3, activeTab: 'anchor', expectedRevision: 3, expectedLayoutRevision: 2 } }])
  await f.service.execute('open', { ...fence, direction: 'up', size: 0.4, activeTab: 'anchor' })
  assert.deepEqual(f.calls[1], { type: 'open', placement: { splitTabId: 1, direction: 'up', size: 0.4, activeTab: 'anchor' }, expectedRevision: 3 })
  for (const patch of [{ size: 0 }, { size: 1 }, { size: NaN }, { size: null }, { size: '0.3' }, { activeTab: 'created' }, { activeTab: null }]) {
    await assert.rejects(f.service.execute('split', { ...fence, targetTabId: 2, direction: 'left', ...patch }), /Invalid/)
  }
  await assert.rejects(f.service.execute('open', { ...fence, direction: 'up', activeTab: 'target' }), /Invalid/)
  await assert.rejects(f.service.execute('move', { ...fence, direction: 'left', size: 0.3 }), /Invalid/)
  assert.equal(f.calls.length, 2)
})

test('main picker derives rows from native ownership and applies the returned selection', async () => {
  const f = fixture(), pending = f.service.execute('show', { ...fence, anchorRect })
  assert.deepEqual(f.shown[0].tabs.map(tab => tab.tabId), [2], 'source and incompatible pinned tabs are excluded')
  f.replies[0]({ action: 'select', tabId: 2 })
  await pending
  assert.deepEqual(f.calls, [{ type: 'split-command', command: { type: 'split', tabId: 1, targetTabId: 2,
    direction: 'right', expectedRevision: 3, expectedLayoutRevision: 2 } }])
  assert.deepEqual(f.hidden, [f.shown[0].promptId])
})

test('target-only picker opening tolerates newer observations but mutations and layout fences stay strict', async () => {
  const f = fixture()
  f.change({ revision: 4 })
  const pending = f.service.execute('show', { tabId: 1, cellId: 'one', expectedLayoutRevision: 2, anchorRect })
  assert.equal(f.shown.length, 1)
  f.change({ revision: 5 })
  f.replies[0]({ action: 'select', tabId: 2 })
  await pending
  assert.deepEqual(f.calls[0], { type: 'split-command', command: { type: 'split', tabId: 1, targetTabId: 2,
    direction: 'right', expectedRevision: 5, expectedLayoutRevision: 2 } })
  for (const input of [
    { ...fence, anchorRect },
    { tabId: 1, cellId: 'one', expectedLayoutRevision: 1, anchorRect },
    { tabId: 1, cellId: 'old', expectedLayoutRevision: 2, anchorRect },
  ]) await assert.rejects(f.service.execute('show', input))
  await assert.rejects(f.service.execute('move', { tabId: 1, expectedLayoutRevision: 2, direction: 'left' }))
  assert.equal(f.calls.length, 1)
})

test('split-drop interpretation stays on main and creates a partner only for explicit same-split/self policy', async () => {
  const f = fixture()
  await f.service.execute('drop', { ...fence, targetTabId: 1, direction: 'right', createNewTabOnSelfDrop: true })
  assert.deepEqual(f.calls.at(-1), { type: 'open', url: 'about:blank', placement: { splitTabId: 1, direction: 'right' }, expectedRevision: 3 })
  f.change({ layout: { slots: [{ id: 'pair', root: { kind: 'split', id: 'split', axis: 'horizontal',
    children: [{ kind: 'leaf', id: 'one', tabId: 1 }, { kind: 'leaf', id: 'two', tabId: 2 }] } }],
    activeSlotId: 'pair', focusedCellId: 'one' } })
  await f.service.execute('drop', { ...fence, targetTabId: 2, direction: 'down', createNewTabForSameSplitDrop: true })
  assert.deepEqual(f.calls.at(-1), { type: 'open', url: 'about:blank', placement: { splitTabId: 1, direction: 'down' }, expectedRevision: 3 })
  await f.service.execute('drop', { ...fence, targetTabId: 1, direction: 'left' })
  assert.deepEqual(f.calls.at(-1), { type: 'split-command', command: { type: 'split', tabId: 2, targetTabId: 1,
    direction: 'left', expectedRevision: 3, expectedLayoutRevision: 2 } })
  await assert.rejects(f.service.execute('drop', { ...fence, targetTabId: 1, direction: 'right', createNewTabOnSelfDrop: 'true' }), /drop policy/)
})

test('replacement, disposal, authorization and native membership/layout changes fence late picker responses', async () => {
  for (const invalidate of ['replace', 'dispose', 'revoke', 'model', 'layout'] as const) {
    const f = fixture(), pending = f.service.execute('show', { ...fence, anchorRect })
    const rejection = assert.rejects(pending, /stale/)
    let replacement: Promise<unknown> | undefined
    if (invalidate === 'replace') replacement = f.service.execute('show', { ...fence, anchorRect })
    else if (invalidate === 'dispose') f.service.dispose()
    else if (invalidate === 'revoke') f.revoke()
    else f.change(invalidate === 'model' ? { revision: 4, ids: [1, 3] } : { layoutRevision: 3 })
    f.replies[0]({ action: 'select', tabId: 2 })
    await rejection
    assert.deepEqual(f.calls, [])
    if (replacement) { f.replies[1]({ action: 'cancel', tabId: null }); await replacement }
    f.service.dispose()
  }
})

test('loading and title publications preserve a picker while its native structural target remains unchanged', async () => {
  const f = fixture(), pending = f.service.execute('show', { ...fence, anchorRect })
  f.change({ revision: 4, states: [{ id: 1, pinned: false, title: 'Loaded', loading: false },
    { id: 2, favicons: ['data:image/png;base64,AA=='] }, { id: 3, pinned: true }] })
  assert.deepEqual(f.hidden, [])
  f.replies[0]({ action: 'select', tabId: 2 })
  await pending
  assert.deepEqual(f.calls, [{ type: 'split-command', command: { type: 'split', tabId: 1, targetTabId: 2,
    direction: 'right', expectedRevision: 4, expectedLayoutRevision: 2 } }])
})

test('a picker rejects pin or group policy changes even if layout revision is unchanged', async () => {
  for (const patch of [{ pinned: true }, { groupId: 7 }, { metadata: { radius: { group: 'changed' } } }]) {
    const f = fixture(), pending = f.service.execute('show', { ...fence, anchorRect })
    f.change({ revision: 4, states: [{ id: 1, pinned: false }, { id: 2, ...patch }, { id: 3, pinned: true }] })
    f.replies[0]({ action: 'select', tabId: 2 })
    await assert.rejects(pending, /stale/)
    assert.deepEqual(f.calls, [])
  }
})

test('malformed, stale and foreign split requests cannot reach native mutation', async () => {
  const f = fixture()
  for (const patch of [{ tabId: 9 }, { cellId: 'two' }, { expectedRevision: 2 }, { expectedLayoutRevision: 1 },
    { targetTabId: 1 }, { targetTabId: 99 }, { direction: 'diagonal' }, { layout: {} }]) {
    await assert.rejects(f.service.execute('split', { ...fence, targetTabId: 2, direction: 'right', ...patch }))
  }
  await assert.rejects(f.service.execute('show', { ...fence, anchorRect: { ...anchorRect, x: NaN } }))
  await assert.rejects(f.service.execute('separate', { ...fence, wholeSplit: 'yes' }))
  f.revoke()
  await assert.rejects(f.service.execute('split', { ...fence, targetTabId: 2, direction: 'right' }), /authorized/)
  assert.deepEqual(f.calls, [])
})

test('picker and commands cannot move a tab into or out of managed group policy', async () => {
  for (const member of [1, 2]) {
    const f = fixture()
    f.change({ states: [1, 2, 3].map(id => ({ id, groupId: id === member ? 7 : -1 })),
      groups: [{ id: 7, collapsed: false, metadataJson: JSON.stringify({ radius: { group: { id: 'managed', managed: true } } }) }] })
    const pending = f.service.execute('show', { ...fence, anchorRect })
    assert.ok(!f.shown[0].tabs.some(tab => tab.tabId === 2))
    f.replies[0]({ action: 'select', tabId: 2 })
    await assert.rejects(pending, /managed/)
    assert.deepEqual(f.calls, [])
  }
})
