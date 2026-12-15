import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { fixture } from './steer-bridge-fixture'

test('queued mixed files and images dispatch once across duplicate bridge events', async () => {
  const f = fixture()
  f.click(); f.click()
  await setImmediate()
  assert.equal(f.requests.length, 1)
  assert.equal(f.requests[0].attachments?.[0], f.file)
  assert.equal(f.requests[0].images?.[0].mimeType, 'image/png')
  assert.equal(f.store.getQueue('scope', 'chat').length, 0)
  assert.equal(f.injected.length, 0)
  f.reply({ ok: true })
  await setImmediate()
  assert.equal(f.injected.length, 1)
  assert.equal(f.store.beginSteerReservation('scope', 'chat'), true)
})

test('rejected file steering restores all queue metadata, reports the reason, and remains retryable', async () => {
  const f = fixture()
  f.click()
  await setImmediate()
  f.reply({ ok: false, error: 'Attachment is no longer readable: screen.mov' })
  await setImmediate()
  const restored = f.store.getQueue('scope', 'chat')[0]
  assert.equal(restored.prepared, f.queued.prepared)
  assert.equal(restored.html, f.queued.html)
  assert.equal(restored.quoteAttachments, f.queued.quoteAttachments)
  assert.equal(restored.steerError, 'Attachment is no longer readable: screen.mov')
  assert.equal(f.results[0].queued, true)
  assert.equal(f.injected.length, 0)
  f.click()
  await setImmediate()
  assert.equal(f.requests.length, 2)
  assert.equal(f.requests[1].clientMessageId, f.requests[0].clientMessageId)
  f.reply({ ok: true })
  await setImmediate()
  assert.equal(f.store.getQueue('scope', 'chat').length, 0)
  assert.equal(f.injected.length, 1)
})

for (const flushRemoval of [false, true]) {
  test(`failed steer reaches the chat page without a session update (${flushRemoval ? 'separate' : 'coalesced'} queue refreshes)`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const f = fixture(true)
    t.mock.timers.tick(1)
    const initial = f.snapshots.at(-1)!
    assert.equal(f.snapshots.length, 1)
    assert.equal(initial.composer?.queuedMessages?.[0].id, f.queued.id)
    assert.equal(initial.composer?.queuedMessages?.[0].steerError, undefined)

    f.click()
    await setImmediate()
    if (flushRemoval) {
      t.mock.timers.tick(1)
      assert.equal(f.snapshots.at(-1)?.composer?.queuedMessages?.length, 0)
    }
    f.reply({ ok: false, error: 'Attachment is no longer readable: screen.mov' })
    await setImmediate()
    // No provider, transcript, Git, runtime, or page-ready event is emitted.
    // Only the production queue subscription schedules the deferred refresh.
    t.mock.timers.tick(1)
    const restored = f.snapshots.at(-1)!
    assert.equal(f.snapshots.length, flushRemoval ? 3 : 2)
    assert.deepEqual(restored.session, initial.session)
    assert.equal(restored.composer?.queuedMessages?.[0].id, f.queued.id)
    assert.equal(restored.composer?.queuedMessages?.[0].steerError, 'Attachment is no longer readable: screen.mov')
    assert.equal(f.injected.length, 0)
  })
}

test('an immediate queued steer waits for the sent message to acquire turn IDs', async () => {
  const f = fixture(false, true)
  f.click(); f.click()
  await setImmediate()
  assert.equal(f.requests.length, 0)
  assert.equal(f.store.getQueue('scope', 'chat').length, 0)
  assert.equal(f.listenerCount(), 3)
  f.start()
  await setImmediate()
  assert.equal(f.requests.length, 1)
  assert.equal(f.requests[0].turnId, 'turn')
  assert.equal(f.requests[0].requestId, 'request')
  assert.equal(f.listenerCount(), 1)
  f.reply({ ok: true })
  await setImmediate()
  assert.equal(f.injected.length, 1)
})

test('failed startup restores an immediate queued steer and does not steer a later turn', async () => {
  const f = fixture(false, true)
  f.click()
  await setImmediate()
  f.stop()
  await setImmediate()
  assert.equal(f.listenerCount(), 0)
  assert.equal(f.store.getQueue('scope', 'chat')[0].prepared, f.queued.prepared)
  assert.equal(f.store.beginSteerReservation('scope', 'chat'), true)
  f.start()
  await setImmediate()
  assert.equal(f.requests.length, 0)
  assert.equal(f.injected.length, 0)
})


test('a queued steer stays visible across startup and acknowledgement with one stable identity', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(true, true)
  t.mock.timers.tick(1)
  f.click()
  await setImmediate()
  t.mock.timers.tick(1)
  const pending = f.snapshots.at(-1)!.session!.messages.at(-1)!
  assert.equal(f.snapshots.at(-1)!.composer!.queuedMessages!.length, 0)
  assert.equal(pending.metadata?.delivery, 'steer')
  assert.equal(pending.metadata?.clientMessageId, `queue-steer-${f.queued.id}`)
  assert.equal(pending.metadata?.imageAttachments?.length, 2)
  assert.equal(f.requests.length, 0)
  assert.equal(f.injected.length, 0)
  f.start()
  await setImmediate()
  t.mock.timers.tick(1)
  assert.equal(f.snapshots.at(-1)!.session!.messages.length, 2)
  assert.equal(f.snapshots.at(-1)!.session!.messages.at(-1)!.metadata?.turnId, 'turn')
  assert.equal(f.injected.length, 0)
  f.reply({ ok: true })
  await setImmediate()
  t.mock.timers.tick(1)
  const confirmed = f.snapshots.at(-1)!.session!.messages
  assert.equal(confirmed.length, 2)
  assert.equal(confirmed.at(-1)!.metadata?.clientMessageId, pending.metadata?.clientMessageId)
  assert.equal(f.pending.getSnapshot('scope', 'session').length, 0)
  assert.equal(f.listenerCount(), 0)
})

test('a failed background drain stops after three attempts and preserves the editable message', async () => {
  const { probe, store, queued } = fixture()
  let attempts = 0
  probe.isStreaming = () => false
  probe.send = async () => {
    attempts++
    throw new Error('failed to start turn')
  }
  store.requestDrain('scope', 'chat')
  await setImmediate()
  store.requestDrain('scope', 'chat')
  await setImmediate()
  assert.equal(attempts, 3)
  const queue = store.getQueue('scope', 'chat')
  assert.equal(queue.length, 1)
  assert.equal(queue[0]!.id, queued.id)
  assert.equal(queue[0]!.suspended, true)
  assert.equal(queue[0]!.prepared, queued.prepared)
  assert.equal(queue[0]!.html, queued.html)
})

test('a pending steer reuses its projection and reconciles only newly confirmed messages', () => {
  const { pending } = fixture()
  const message = { id: 'queued', role: 'user' as const, parts: [], metadata: { clientMessageId: 'pending' } }
  pending.put('scope', 'session', message)
  const old = { ...message, id: 'old', metadata: { clientMessageId: 'old' } }
  const change = { revision: 1, start: 0 }
  const first = pending.project('scope', 'session', [old], change)
  assert.deepEqual(first, [old, message])
  const guarded = new Proxy(old, { get() { throw Error('revisited unchanged message') } })
  assert.equal(pending.project('scope', 'session', [guarded], change), first)
  const confirmed = [guarded, message]
  assert.equal(pending.project('scope', 'session', confirmed, { revision: 2, previous: 1, start: 1 }), confirmed)
  assert.deepEqual(pending.project('scope', 'session', [message], { revision: 4, previous: 3, start: 1 }), [message])
})
