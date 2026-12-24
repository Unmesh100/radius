import test from 'node:test'
import assert from 'node:assert/strict'

import { sessionFetch } from '../../../src/main/lib/content-fetch/fetchers/session-fetch.ts'

const encoder = new TextEncoder()

function streamingResponse(chunks: string[]) {
  let pulls = 0
  let cancelled = false
  let arrayBufferCalls = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[pulls]
      pulls += 1
      if (chunk === undefined) {
        controller.close()
        return
      }
      controller.enqueue(encoder.encode(chunk))
    },
    cancel() {
      cancelled = true
    },
  }, { highWaterMark: 0 })
  const response = {
    status: 200,
    headers: new Headers({ 'content-type': 'text/plain' }),
    url: 'https://example.test/stream',
    body,
    arrayBuffer: async () => {
      arrayBufferCalls += 1
      return encoder.encode(chunks.join('')).buffer
    },
  } as unknown as Response
  return {
    response,
    stats: () => ({ pulls, cancelled, arrayBufferCalls }),
  }
}

test('sessionFetch caps a streamed response while reading and cancels the rest', async () => {
  const stream = streamingResponse(['abc', 'defgh', 'ijkl'])
  const session = {
    fetch: async () => stream.response,
  }

  const result = await sessionFetch(session as never, 'https://example.test/stream', {}, { maxBytes: 5 })

  assert.equal(result.body.toString(), 'abcde')
  assert.equal(result.status, 200)
  assert.equal(result.headers['content-type'], 'text/plain')
  const stats = stream.stats()
  assert.equal(stats.arrayBufferCalls, 0)
  assert.equal(stats.cancelled, true)
  assert.equal(stats.pulls, 2, 'must stop pulling once the byte cap is reached')
})

test('sessionFetch preserves full bodies when no cap is set or the response has no stream', async () => {
  const stream = streamingResponse(['hello', ' ', 'world'])
  const session = { fetch: async () => stream.response }
  const uncapped = await sessionFetch(session as never, 'https://example.test/stream')
  assert.equal(uncapped.body.toString(), 'hello world')
  assert.equal(stream.stats().cancelled, false)
  assert.equal(stream.stats().arrayBufferCalls, 1)

  const noBody = {
    status: 200,
    headers: new Headers(),
    url: 'https://example.test/no-body',
    body: null,
    arrayBuffer: async () => encoder.encode('whole body').buffer,
  } as unknown as Response
  const fallback = await sessionFetch(
    { fetch: async () => noBody } as never,
    'https://example.test/no-body',
    {},
    { maxBytes: 4 },
  )
  assert.equal(fallback.body.toString(), 'whol')
})

test('sessionFetch returns a short response unchanged and does not cancel a completed stream', async () => {
  const stream = streamingResponse(['ab', 'cd'])
  const result = await sessionFetch(
    { fetch: async () => stream.response } as never,
    'https://example.test/short',
    {},
    { maxBytes: 10 },
  )
  assert.equal(result.body.toString(), 'abcd')
  assert.equal(stream.stats().cancelled, false)
  assert.equal(stream.stats().arrayBufferCalls, 0)
})
