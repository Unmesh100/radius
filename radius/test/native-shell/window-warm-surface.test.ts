import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { WindowWarmSurface, type WindowWarmSurfacePort } from '../../src/main/browser-runtime/window-warm-surface'
import { createNewtabPresentationSeed, stripNewtabPresentationSeedFromUrl } from '@shared/internal-pages/newtab-presentation-seed'
import { withChatCreationSeed, stripChatCreationSeed } from '@shared/chat/chat-creation-seed'

function fixture(observePresentation = false) {
  const events = new EventEmitter(), idle: (() => void)[] = [], destroyed: number[] = [], promotions: number[] = [], posted: unknown[] = []
  const guests = new Map<number, EventEmitter & { url: string; dead: boolean; isDestroyed(): boolean }>()
  let authorized = true, enabled = true, nextId = 10, promoted = true
  let seed = createNewtabPresentationSeed({
    profile: { id: 'profile', colorId: 'blue', colorHex: '#123456', offTheRecord: false },
    runtime: { selection: { provider: 'claude-code', model: 'model', intelligenceLevel: 'high', speed: 'standard',
      agentExecutionMode: 'project', permissionMode: 'default', chatMode: 'agent' },
    modelLabel: 'Model', intelligenceLabel: 'High', intelligenceBars: 3, intelligenceTotalBars: 4, showIntelligence: true, showSpeed: false },
  })
  const port: WindowWarmSurfacePort = {
    enabled: () => enabled, authorized: () => authorized, seed: () => seed,
    target: () => 'radius://chat/', options: url => ({ url, partition: 'owned', preloadPath: '/owned' }),
    schedule: callback => { idle.push(callback); return () => { const index = idle.indexOf(callback); if (index >= 0) idle.splice(index, 1) } },
    ...(observePresentation ? { observePresentation: (callback: () => void) => {
      events.on('presented', callback)
      return () => { events.removeListener('presented', callback) }
    } } : {}),
    window: {
      isDestroyed: () => false, on: events.on.bind(events), removeListener: events.removeListener.bind(events),
      createDetachedBrowserSurface(options) {
        const wc = Object.assign(new EventEmitter(), { url: String(options.url), dead: false,
          isDestroyed() { return this.dead } })
        const id = ++nextId; guests.set(id, wc)
        return { webContentsHandleId: id, webContents: wc as unknown as WebContents }
      },
      destroyDetachedBrowserSurface(id) { destroyed.push(id); const wc = guests.get(id); if (wc) wc.dead = true; return true },
      setBrowserSurfaceMessagesEnabled: () => true,
      async postBrowserSurfaceMessage(id, document, channel, args) {
        posted.push({ id, document, channel, args })
        if (channel === 'newtab:adopt') message(id, 'newtab:adopt-ack', args)
      },
      promoteDetachedWebContents(id) { promotions.push(id); return { promoted } },
    },
  }
  function message(id: number, channel: string, args: unknown, overrides: Record<string, unknown> = {}) {
    events.emit('browser-surface-message', {}, { webContentsHandleId: id, url: guests.get(id)?.url,
      message: { kind: 'message', channel, args, documentId: 'native-token', documentNavigationId: 1 }, ...overrides })
  }
  const service = new WindowWarmSurface(port)
  return { service, port, idle, guests, events, destroyed, promotions, posted, message,
    spawn() { service.refresh(); idle.shift()?.(); return nextId },
    ready(id: number, generation = seed.generation) {
      message(id, 'chat:command', { type: 'ready', presentationGeneration: generation, capabilities: { warmNewtabReset: 1 } })
    },
    retire: () => { authorized = false }, disable: () => { enabled = false }, reject: () => { promoted = false },
    reseed: () => { seed = createNewtabPresentationSeed({ profile: { ...seed.profile, offTheRecord: true }, runtime: seed.runtime }) },
  }
}

test('native window owns one hidden surface across adapter unmount/reload and consumes once', () => {
  const f = fixture(), id = f.spawn()
  f.service.refresh(); assert.equal(f.guests.size, 1)
  f.ready(id)
  f.events.emit('host-document-reloaded')
  assert.equal(f.service.promote({ highlighted: true }), true)
  assert.equal(f.service.promote({ highlighted: true }), false)
  assert.deepEqual(f.promotions, [id])
  assert.deepEqual(f.destroyed, [])
  assert.equal(f.posted.length, 2)
  assert.equal(f.guests.get(id)?.listenerCount('destroyed'), 0)
  f.service.dispose()
  assert.equal(f.events.listenerCount('browser-surface-message'), 0)
  assert.equal(f.idle.length, 0)
})

test('refill waits for the native frame receipt, then queues exactly once without a quiet timer', () => {
  const f = fixture(true), id = f.spawn()
  f.ready(id)
  assert.equal(f.service.promote({}), true)
  assert.equal(f.idle.length, 0)
  f.events.emit('presented')
  assert.equal(f.idle.length, 1)
  f.events.emit('presented')
  assert.equal(f.idle.length, 1)
  f.idle.shift()?.()
  assert.equal(f.guests.size, 2)
  f.service.dispose()
  assert.equal(f.events.listenerCount('presented'), 0)
})

test('presentation does not release a live burst hold or allocate after disposal', () => {
  const f = fixture(true), id = f.spawn()
  f.ready(id); f.service.hold('burst')
  assert.equal(f.service.promote({}), true)
  f.events.emit('presented')
  assert.equal(f.idle.length, 0)
  f.service.release('burst')
  assert.equal(f.idle.length, 1)
  f.service.dispose(); f.events.emit('presented')
  assert.equal(f.idle.length, 0)
  assert.equal(f.guests.size, 1)
})

test('production refill scheduler waits briefly after presentation without waiting two seconds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(true)
  f.port.schedule = undefined
  f.service.refresh()
  t.mock.timers.tick(250)
  const id = [...f.guests.keys()][0]
  assert(id)
  f.ready(id)
  assert.equal(f.service.promote({}), true)
  assert.equal(f.guests.size, 1)
  f.events.emit('presented')
  assert.equal(f.guests.size, 1, 'allocation must not happen in the frame callback')
  t.mock.timers.tick(49)
  assert.equal(f.guests.size, 1, 'allocation stays out of the immediate post-creation busy window')
  t.mock.timers.tick(1)
  assert.equal(f.guests.size, 2)
  f.service.dispose()
})

test('burst hold cancelling a queued 50 ms refill creates no surface and still refills after 50 ms on release', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(true)
  f.port.schedule = undefined
  f.service.refresh()
  t.mock.timers.tick(250)
  const id = [...f.guests.keys()][0]
  assert(id)
  f.ready(id)
  assert.equal(f.service.promote({}), true)
  f.events.emit('presented')
  t.mock.timers.tick(20)
  f.service.hold('burst')
  t.mock.timers.tick(200)
  assert.equal(f.guests.size, 1, 'cancelling the 50 ms timer must not allocate a surface')
  f.service.release('burst')
  t.mock.timers.tick(49)
  assert.equal(f.guests.size, 1)
  t.mock.timers.tick(1)
  assert.equal(f.guests.size, 2, 'releasing the burst hold must still use the 50 ms refill timer, not 2,000 ms')
  f.service.dispose()
})

test('a queued prewarm cannot allocate after window authority is revoked', () => {
  const f = fixture()
  f.service.refresh()
  f.retire()
  f.idle.shift()?.()
  assert.equal(f.guests.size, 0)
  assert.equal(f.service.promote({}), false)
  f.service.dispose()
  assert.equal(f.idle.length, 0)
})

test('stale generation, forged URL and bootstrap ready cannot advertise a prepared surface', () => {
  const f = fixture(), id = f.spawn()
  f.ready(id, 'old')
  f.message(id, 'chat:command', { type: 'ready' })
  f.message(id, 'chat:command', {}, { url: 'https://attacker.invalid' })
  assert.equal(f.service.promote({}), false)
  assert.deepEqual(f.promotions, [])
  f.ready(id); assert.equal(f.service.promote({}), true)
  f.service.dispose()
})

test('real boot URL cleanup preserves readiness and the exact native document fence', () => {
  const f = fixture()
  f.port.options = url => ({ url: withChatCreationSeed(url, {
    version: 1, generation: 'birth', project: null, branch: null, defaultBrowserPrompt: 'dismissed',
  }) })
  const id = f.spawn(), guest = f.guests.get(id)!
  f.message(id, 'chat:command', { type: 'ready' })
  guest.url = stripNewtabPresentationSeedFromUrl(guest.url)
  guest.emit('did-start-navigation', {}, guest.url, true, true)
  guest.url = stripChatCreationSeed(guest.url)
  guest.emit('did-start-navigation', {}, guest.url, true, true)
  assert.equal(guest.url, 'radius://chat/')
  f.ready(id)
  assert.equal(f.service.promote({}), true)
  assert.deepEqual(f.destroyed, [])
  assert.equal(Reflect.get(f.posted[0] as object, 'document'), 'native-token:1')
  f.service.dispose()
})

test('cosmetic URL cleanup cannot change the seed, conversation, scope, fragment or document', () => {
  for (const change of ['seed', 'conversation', 'scope', 'fragment', 'document']) {
    const f = fixture(), id = f.spawn(), guest = f.guests.get(id)!
    f.ready(id)
    if (change === 'document') {
      f.message(id, 'chat:command', {}, { message: {
        kind: 'message', channel: 'chat:command', documentId: 'other-token', documentNavigationId: 2,
      } })
    } else {
      const next = new URL(guest.url)
      if (change === 'seed') next.searchParams.set('radiusChatCreation', '{}')
      if (change === 'conversation') next.pathname = '/other-conversation'
      if (change === 'scope') next.searchParams.set('projectPath', '/other')
      if (change === 'fragment') next.hash = 'other'
      guest.url = next.toString()
      guest.emit('did-start-navigation', {}, guest.url, true, true)
    }
    assert.equal(f.service.promote({}), false, change)
    assert.deepEqual(f.destroyed, [id], change)
    f.service.dispose()
  }
})

for (const reason of ['retire', 'disable', 'reseed', 'reject'] as const) test(`${reason} retires the old prepared identity without promotion replay`, () => {
  const f = fixture(), id = f.spawn()
  f.ready(id); f[reason]()
  assert.equal(f.service.promote({}), false)
  assert.deepEqual(f.destroyed, [id])
  assert.deepEqual(f.promotions, reason === 'reject' ? [id] : [])
  f.service.dispose()
})

test('native guest crash/navigation and window disposal clean hidden ownership', () => {
  for (const reason of ['render-process-gone', 'did-start-navigation', 'dispose']) {
    const f = fixture(), id = f.spawn()
    f.ready(id)
    if (reason === 'dispose') f.service.dispose()
    else f.guests.get(id)?.emit(reason, {}, 'https://other.invalid', false, true)
    assert.deepEqual(f.destroyed, [id])
    assert.equal(f.service.promote({}), false)
    f.service.dispose()
  }
})

test('burst holds suppress allocation until settled; disposal cancels late work', () => {
  const f = fixture()
  f.service.hold('burst'); f.service.refresh()
  assert.equal(f.idle.length, 0)
  f.service.release('burst'); assert.equal(f.idle.length, 1)
  f.service.dispose()
  assert.equal(f.idle.length, 0)
  assert.equal(f.guests.size, 0)
})

test('an already-destroyed guest releases message and navigation subscriptions', () => {
  const f = fixture(), id = f.spawn(), guest = f.guests.get(id)!
  f.ready(id); guest.dead = true; guest.emit('destroyed')
  assert.equal(guest.listenerCount('did-start-navigation'), 0)
  assert.equal(guest.listenerCount('render-process-gone'), 0)
  assert.equal(f.service.promote({}), false)
  f.service.dispose()
})
