// @vitest-environment node
import { setImmediate } from 'node:timers/promises'
import { expect, it } from 'vitest'
import { fixture } from '../chat/steer-bridge-fixture'

const answer = {
  type: 'steer', chatId: 'chat', clientMessageId: 'answer', text: 'Yes',
  preserveDraft: true, expectedTurnId: 'turn',
}

it.each(['ready', 'cancelled'])('holds an immediate composer steer until the starting turn is %s', async state => {
  const f = fixture(false, true)
  f.direct({ type: 'steer', chatId: 'chat', clientMessageId: 'early', text: 'New approach' })
  expect(f.requests).toHaveLength(0)
  // Two turn-start listeners plus one watcher for optimistic message reconciliation.
  expect(f.listenerCount()).toBe(3)
  expect(f.pending.getSnapshot('scope', 'session')).toHaveLength(1)
  if (state === 'ready') f.start()
  else f.stop()
  await setImmediate()
  if (state === 'ready') {
    expect(f.requests).toEqual([{ turnId: 'turn', requestId: 'request', message: 'New approach', clientMessageId: 'early' }])
    f.reply({ ok: true })
    await setImmediate()
    expect(f.injected).toHaveLength(1)
  } else {
    expect(f.requests).toHaveLength(0)
    expect(f.fallback).toMatchObject([{ text: 'New approach', clientMessageId: 'early' }])
    f.start()
    expect(f.requests).toHaveLength(0)
  }
  expect(f.listenerCount()).toBe(0)
  expect(f.pending.getSnapshot('scope', 'session')).toHaveLength(0)
})

it('rejects stale answers without steering or queueing them', () => {
  const f = fixture()
  f.replace()
  f.direct(answer)
  expect(f.requests).toHaveLength(0)
  expect(f.results).toMatchObject([{ clientMessageId: 'answer', ok: false }])
  expect(f.fallback).toHaveLength(0)
  expect(f.injected).toHaveLength(0)
})

it.each(['completed', 'replaced'])('does not redirect a rejected answer when the original turn is %s', async state => {
  const f = fixture()
  f.direct(answer)
  if (state === 'replaced') f.replace()
  else f.stop()
  f.reply({ ok: false, error: 'Original turn ended' })
  await setImmediate()
  expect(f.requests).toHaveLength(1)
  expect(f.results).toMatchObject([{ clientMessageId: 'answer', ok: false }])
  expect(f.injected).toHaveLength(0)
  expect(f.fallback).toHaveLength(0)
})

it('delivers duplicate answer events once and persists only after acceptance', async () => {
  const f = fixture()
  f.direct(answer)
  f.direct(answer)
  expect(f.requests).toEqual([{ turnId: 'turn', requestId: 'request', message: 'Yes', clientMessageId: 'answer' }])
  expect(f.injected).toHaveLength(0)
  expect(f.results).toHaveLength(0)
  f.reply({ ok: true })
  await setImmediate()
  expect(f.results).toMatchObject([{ clientMessageId: 'answer', ok: true }])
  expect(f.injected).toMatchObject([['scope', 'session', { text: 'Yes', metadata: { delivery: 'steer', turnId: 'turn' } }]])
})

it.each([true, false])('targets the original request with mixed attachments and handles acceptance=%s', async ok => {
  const f = fixture()
  const image = { id: 'image', originalName: 'image.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,aW1hZ2U=' }
  const text = { id: 'text', originalName: 'notes.txt', mimeType: 'text/plain', dataUrl: 'data:text/plain;base64,aGk=' }
  const imageAttachments = [image, f.file, text]
  f.direct({ type: 'steer', chatId: 'chat', clientMessageId: 'files', text: 'Inspect', imageAttachments })
  f.replace()
  await setImmediate()
  expect(f.requests).toMatchObject([{
    turnId: 'turn', requestId: 'request', attachments: [f.file, text],
    images: [{ type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' }],
  }])
  f.reply(ok ? { ok: true } : { ok: false, error: 'Not readable' })
  await setImmediate()
  expect(f.requests).toHaveLength(1)
  if (ok) {
    expect(f.injected).toMatchObject([['scope', 'session', { metadata: { imageAttachments, turnId: 'turn' } }]])
  } else {
    expect(f.injected).toHaveLength(0)
    expect(f.fallback).toMatchObject([{ clientMessageId: 'files', imageAttachments }])
  }
})
