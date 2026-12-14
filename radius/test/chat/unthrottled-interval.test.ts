import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import { setUnthrottledInterval } from '../../src/renderer/features/chat/lib/unthrottled-interval'

const rendererRoot = join(import.meta.dirname, '../../src/renderer/features/chat')

type FakeWorkerInstance = {
  source: string
  messages: unknown[]
  terminated: boolean
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: ((event: unknown) => void) | null
}

function installFakeWorker(): { instances: FakeWorkerInstance[]; restore: () => void } {
  const instances: FakeWorkerInstance[] = []
  const previous = {
    Worker: (globalThis as { Worker?: unknown }).Worker,
    Blob: (globalThis as { Blob?: unknown }).Blob,
    URL: globalThis.URL,
  }
  class FakeBlob {
    readonly parts: string[]
    constructor(parts: string[]) {
      this.parts = parts
    }
  }
  class FakeWorker implements FakeWorkerInstance {
    source: string
    messages: unknown[] = []
    terminated = false
    onmessage: FakeWorkerInstance['onmessage'] = null
    onerror: FakeWorkerInstance['onerror'] = null
    constructor(url: string) {
      this.source = url
      instances.push(this)
    }
    postMessage(message: unknown): void {
      this.messages.push(message)
    }
    terminate(): void {
      this.terminated = true
    }
  }
  const created: string[] = []
  const revoked: string[] = []
  ;(globalThis as { Worker?: unknown }).Worker = FakeWorker
  ;(globalThis as { Blob?: unknown }).Blob = FakeBlob
  ;(globalThis as { URL: unknown }).URL = {
    createObjectURL: (blob: FakeBlob) => {
      const url = `blob:fake/${created.length}`
      created.push(blob.parts.join(''))
      return url
    },
    revokeObjectURL: (url: string) => {
      revoked.push(url)
    },
  }
  return {
    instances,
    restore: () => {
      ;(globalThis as { Worker?: unknown }).Worker = previous.Worker
      ;(globalThis as { Blob?: unknown }).Blob = previous.Blob
      ;(globalThis as { URL: unknown }).URL = previous.URL
    },
  }
}

test('worker ticks drive the callback and stop tears the worker down', () => {
  const fake = installFakeWorker()
  try {
    let ticks = 0
    const stop = setUnthrottledInterval(() => {
      ticks += 1
    }, 2_000)
    assert.equal(fake.instances.length, 1)
    const worker = fake.instances[0]
    assert.ok(worker.onmessage, 'worker message handler installed')
    worker.onmessage?.({ data: 0 })
    worker.onmessage?.({ data: 0 })
    assert.equal(ticks, 2)

    stop()
    assert.deepEqual(worker.messages, ['stop'])
    assert.equal(worker.terminated, true)
    worker.onmessage?.({ data: 0 })
    assert.equal(ticks, 2, 'ticks after stop are ignored')
    stop()
    assert.equal(worker.messages.length, 1, 'stop is idempotent')
  } finally {
    fake.restore()
  }
})

test('falls back to setInterval when Worker is unavailable', async () => {
  const previousWorker = (globalThis as { Worker?: unknown }).Worker
  ;(globalThis as { Worker?: unknown }).Worker = undefined
  try {
    let ticks = 0
    const stop = setUnthrottledInterval(() => {
      ticks += 1
    }, 5)
    await new Promise((resolve) => setTimeout(resolve, 60))
    stop()
    assert.ok(ticks >= 3, `expected fallback interval ticks, got ${ticks}`)
    const settled = ticks
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(ticks, settled, 'no ticks after stop')
  } finally {
    ;(globalThis as { Worker?: unknown }).Worker = previousWorker
  }
})

test('transport resume polls are worker-driven so hidden-window timer throttling cannot starve the lease', async () => {
  const transport = await readFile(join(rendererRoot, 'transport/browser-shell-chat-transport.ts'), 'utf8')
  assert.match(transport, /stopResumePoll = setUnthrottledInterval\(\(\) => \{\s*void resumeFromJournal\(\)/)
  assert.doesNotMatch(transport, /resumePollTimer = setInterval/)
})
