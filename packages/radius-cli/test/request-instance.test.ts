import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { RadiusCliError, requestInstance } from '../src/client.js'

test('requestInstance rejects promptly when Radius closes the socket without an answer', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'radius-cli-close-'))
  const endpoint = join(directory, 'automation.sock')
  const server = createServer((socket) => {
    socket.once('data', () => socket.destroy())
  })
  await new Promise<void>((resolve) => server.listen(endpoint, resolve))
  try {
    const error = await requestInstance({
      appVersion: 'test',
      channel: 'development',
      endpoint,
      instanceId: 'fixture',
      pid: process.pid,
      protocol: { min: 1, max: 1 },
      token: 'fixture-token',
      updatedAt: new Date().toISOString(),
    }, 'handshake', {}, 5_000).then(() => null, (reason: unknown) => reason)
    assert.ok(error instanceof RadiusCliError)
    assert.equal(error.code, 'RADIUS_NOT_RUNNING')
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  }
})
