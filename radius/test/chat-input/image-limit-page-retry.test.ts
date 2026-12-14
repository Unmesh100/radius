import assert from 'node:assert/strict'
import test from 'node:test'
import { harness } from './image-limit-page-fixture.ts'

test('full-page Try again carries legacy image recovery through the wire and preserves history and draft', async t => {
  const h = harness()
  t.after(() => h.waiter.dispose())
  const before = JSON.stringify(h.history)
  h.sandbox.retry()
  h.sandbox.retry()
  assert.equal(h.commands.length, 1)
  assert.equal(h.sends.length, 1)
  assert.equal(h.commands[0].preserveDraft, true)
  assert.equal(h.commands[0].resubmit, undefined)
  assert.equal(h.sends[0].input.metadata.codexContextRecovery, 'image-limit')
  assert.match(h.sends[0].input.text, /do not repeat actions that already succeeded/)
  assert.equal(h.sends[0].options.kind, undefined)
  assert.equal(h.sends[0].options.baseMessages, undefined)
  assert.equal(h.draftClears(), 0)
  assert.equal(h.resubmits.length, 0)
  assert.equal(JSON.stringify(h.history), before)
  h.accept()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.receipts[0].ok, true)
  assert.equal(h.sandbox.recoveryInFlightRef.current, null)
})

test('full-page retry displays actual host rejection and permits another recovery attempt', async t => {
  const h = harness()
  t.after(() => h.waiter.dispose())
  h.sandbox.retry()
  h.reject(new Error('Could not preserve historical image: ENOSPC'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.visibleError()?.message, 'Could not preserve historical image: ENOSPC')
  assert.equal(h.sandbox.startSubmitError, null, 'normal retry never enters the first-chat outbox')
  h.sandbox.retry()
  assert.equal(h.sends.length, 2)
  h.accept()
})

test('full-page retry respects runtime readiness, active turns, and the other retry paths', async t => {
  const h = harness()
  t.after(() => h.waiter.dispose())
  h.sandbox.isStreaming = true
  h.sandbox.retry()
  h.sandbox.isStreaming = false
  h.sandbox.runtimeSelectionAuthoritative = false
  h.sandbox.retry()
  assert.equal(h.commands.length, 0)
  h.sandbox.runtimeSelectionAuthoritative = true
  h.sandbox.runtime.provider = 'claude-code'
  h.sandbox.retry()
  assert.equal(h.resubmits.length, 1)
  h.sandbox.runtime.provider = 'codex-bridge'
  h.sandbox.snapshot.session.errorMessage = 'An unrelated failure'
  h.sandbox.retry()
  assert.equal(h.resubmits.length, 2)
  h.sandbox.startSubmitError = 'First-message delivery failed'
  h.sandbox.retry()
  h.sandbox.retry()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.firstRetries(), 1)
  assert.equal(h.commands.length, 0)
})

test('command parser accepts only the known recovery action on sends', t => {
  const h = harness()
  t.after(() => h.waiter.dispose())
  for (const command of [
    { type: 'send', codexContextRecovery: 'anything' },
    { type: 'steer', codexContextRecovery: 'image-limit' },
  ]) {
    assert.equal(Reflect.get(h.sandbox.parse({ ...command, chatId: 'chat', text: 'hello' }), 'codexContextRecovery'), undefined)
  }
})
