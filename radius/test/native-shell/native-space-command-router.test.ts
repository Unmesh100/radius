import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { NativeSpaceCommandRouter } from '../../src/main/features/native-shell/native-space-command-router'
import { sanitizeNativeBrowserShellState } from '../../src/shared/native-shell/sanitize'
import type { NativeBrowserShellCommandResult, NativeBrowserShellIntent } from '../../src/shared/native-shell/contracts'

function fixture() {
  const schema = JSON.parse(readFileSync(new URL('../../src/shared/native-shell/protocol-schema.json', import.meta.url), 'utf8'))
  const state = sanitizeNativeBrowserShellState(schema.stateFixture)
  const intent: Extract<NativeBrowserShellIntent, { action: 'select-space' }> = {
    protocolVersion: state.protocolVersion, commandId: 'space-1', shellId: state.shellId,
    action: 'select-space', spaceId: 'work', sourceRevision: state.revision,
    sourceNativeRevision: state.nativeRevision, sourceNativeLayoutRevision: state.nativeLayoutRevision,
  }
  return { state, intent }
}

test('cancellation aborts only the matching live draft and cannot be sent by another owner', async () => {
  const { state, intent: base } = fixture()
  const signals = new Map<string, AbortSignal>()
  const results: NativeBrowserShellCommandResult[] = []
  const router = new NativeSpaceCommandRouter({ current: () => state, select: async () => {},
    create: async (_, id, signal) => {
      signals.set(id, signal)
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
    }, acknowledge: result => results.push(result) })
  const create = (id: string) => router.dispatch({ ...base, commandId: `create-${id}`, action: 'create-space',
    draftId: id, profileId: 'work', name: 'Research', color: 'purple' })
  const first = create('first'), second = create('second')
  const cancel = { ...base, commandId: 'cancel', action: 'cancel-space-creation' as const, draftId: 'first' }
  await router.dispatch({ ...cancel, shellId: 'foreign', commandId: 'foreign' })
  assert.equal(signals.get('first')?.aborted, false)
  await router.dispatch(cancel)
  assert.equal(signals.get('first')?.aborted, true)
  assert.equal(signals.get('second')?.aborted, false)
  await first
  assert.equal(results.find(result => result.commandId === 'cancel')?.status, 'accepted')
  router.dispose()
  assert.equal(signals.get('second')?.aborted, true)
  await second
})

test('main-owned Space routing is immediate, identity-fenced and deduplicated', async () => {
  const { state, intent } = fixture()
  const selected: string[] = [], results: NativeBrowserShellCommandResult[] = []
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  const router = new NativeSpaceCommandRouter({ current: () => state,
    select: id => { selected.push(id); return pending }, acknowledge: result => results.push(result) })
  const command = router.dispatch(intent)
  assert.deepEqual(selected, ['work'])
  await router.dispatch(intent)
  await router.dispatch({ ...intent, shellId: 'foreign', commandId: 'foreign' })
  assert.equal(selected.length, 1)
  finish(); await command
  assert.equal(results.length, 1)
  assert.equal(results[0]?.status, 'accepted')
  for (const patch of [{ spaceId: 'deleted' }, { sourceRevision: state.revision + 1 },
    { sourceNativeRevision: state.nativeRevision + 1 }, { sourceNativeLayoutRevision: state.nativeLayoutRevision + 1 }]) {
    await router.dispatch({ ...intent, ...patch, commandId: JSON.stringify(patch) })
    assert.equal(results.at(-1)?.status, 'rejected')
  }
  assert.equal(selected.length, 1)
})

test('failed Space switches acknowledge failure and detached owners ignore late completion', async () => {
  const { state, intent } = fixture()
  const results: NativeBrowserShellCommandResult[] = []
  let attached = true
  const router = new NativeSpaceCommandRouter({ current: () => attached ? state : null,
    select: async id => { if (id === 'work') throw new Error('Owned failure'); attached = false },
    acknowledge: result => results.push(result) })
  await router.dispatch(intent)
  assert.equal(results[0]?.status, 'failed')
  assert.equal(results[0]?.message, 'Owned failure')
  state.spaces = [{ id: 'personal', name: 'Personal', color: '#808080', active: false }]
  await router.dispatch({ ...intent, spaceId: 'personal', commandId: 'close' })
  assert.equal(results.length, 1)
})

test('creation validates the actual Profile, never a Space alias, and acknowledges once', async () => {
  const { state, intent: base } = fixture()
  const intent = { ...base, action: 'create-space' as const, draftId: 'draft-1',
    profileId: 'work', name: 'Research', color: 'purple' }
  const creations: unknown[] = [], results: NativeBrowserShellCommandResult[] = []
  const router = new NativeSpaceCommandRouter({ current: () => state,
    select: async () => { throw new Error('Creation must not be routed as selection') },
    create: async (input, draftId) => { creations.push({ input, draftId }) },
    acknowledge: result => results.push(result),
  })
  await router.dispatch(intent); await router.dispatch(intent)
  assert.deepEqual(creations, [{ input: { profileId: 'work', name: 'Research', color: 'purple' }, draftId: 'draft-1' }])
  assert.equal(results.length, 1)
  assert.equal(results[0].status, 'accepted')
  for (const patch of [{ profileId: 'space-work' }, { profileId: 'deleted' }, { name: '  ' },
    { name: 'x'.repeat(81) }, { color: 'invalid' }, { draftId: '' }]) {
    await router.dispatch({ ...intent, ...patch, commandId: JSON.stringify(patch) })
    assert.equal(results.at(-1)?.status, 'rejected')
  }
  assert.equal(creations.length, 1)
})

test('footer reorders validate the visible permutation, save once, and report storage failure', async () => {
  const { state, intent: base } = fixture()
  const results: NativeBrowserShellCommandResult[] = [], orders: string[][] = []
  const router = new NativeSpaceCommandRouter({ current: () => state, select: async () => assert.fail('Reorder cannot switch Spaces'),
    reorder: async ids => { orders.push(ids); if (orders.length > 1) throw new Error('disk full') },
    acknowledge: result => results.push(result) })
  const ids = state.spaces!.map(space => space.id).reverse()
  const intent = { ...base, action: 'reorder-spaces' as const, spaceIds: ids }
  await router.dispatch(intent); await router.dispatch(intent)
  assert.deepEqual(orders, [ids]); assert.equal(results.at(-1)?.status, 'accepted')
  for (const invalid of [[], [ids[0], ids[0]], ['foreign', ...ids.slice(1)]]) {
    await router.dispatch({ ...intent, commandId: JSON.stringify(invalid), spaceIds: invalid })
    assert.equal(results.at(-1)?.status, 'rejected')
  }
  await router.dispatch({ ...intent, commandId: 'retry' })
  assert.equal(results.at(-1)?.status, 'failed'); assert.equal(results.at(-1)?.message, 'disk full')
})

test('a peek warms its destination once without selecting it', async () => {
  const { state, intent } = fixture()
  const warmed: string[] = [], results: NativeBrowserShellCommandResult[] = []
  const router = new NativeSpaceCommandRouter({ current: () => state,
    select: async () => assert.fail('A peek changed selection'),
    warm: async id => { warmed.push(id) }, acknowledge: result => results.push(result) })
  const peek = { ...intent, action: 'warm-space' as const }
  await router.dispatch(peek)
  await router.dispatch(peek)
  await router.dispatch({ ...peek, spaceId: 'deleted', commandId: 'stale' })
  assert.deepEqual(warmed, ['work'])
  assert.deepEqual(results.map(result => result.status), ['accepted', 'rejected'])
})
