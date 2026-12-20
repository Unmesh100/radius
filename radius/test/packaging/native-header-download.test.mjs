import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { readFileSync, readdirSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { downloadFile, downloadText } from '../../scripts/lib/native-header-download.cjs'

const bytes = Buffer.from('complete Electron header archive')
const expectedSha256 = createHash('sha256').update(bytes).digest('hex')
const quick = { delayMs: 1, timeoutMs: 2000, onRetry() {} }

async function serverFor(t, handler) {
  const server = createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  return `http://127.0.0.1:${server.address().port}`
}

async function filesFor(t) {
  const dir = await mkdtemp(join(tmpdir(), 'native-header-download-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return { dir, destination: join(dir, 'headers.tar.gz') }
}

test('checksum download retries a connection reset and temporary server failures', async t => {
  let requests = 0
  const url = await serverFor(t, (req, res) => {
    requests++
    if (requests === 1) return req.socket.destroy()
    if (requests === 2) { res.writeHead(503); return res.end('busy') }
    res.end('checksum manifest')
  })
  const messages = []
  assert.equal(await downloadText(`${url}/SHASUMS256.txt?secret=private`, {
    ...quick, onRetry: message => messages.push(message),
  }), 'checksum manifest')
  assert.equal(requests, 3)
  assert.equal(messages.length, 2)
  assert.match(messages[0], /retrying in 1ms/)
  assert.match(messages[1], /retrying in 2ms/)
  assert.ok(messages.every(message => !message.includes('private')))
})

test('truncated manifest is discarded before retrying', async t => {
  let requests = 0
  const url = await serverFor(t, (_req, res) => {
    if (++requests === 1) {
      res.writeHead(200, { 'Content-Length': 100 })
      res.write('partial')
      setImmediate(() => res.destroy())
    } else res.end('complete manifest')
  })
  assert.equal(await downloadText(url, quick), 'complete manifest')
  assert.equal(requests, 2)
})

test('partial tarballs are cleaned before retry and only verified bytes replace the cache', async t => {
  const { dir, destination } = await filesFor(t)
  await writeFile(destination, 'previous cache')
  let requests = 0, retries = 0
  const url = await serverFor(t, (_req, res) => {
    if (++requests === 1) {
      res.writeHead(200, { 'Content-Length': 1000 })
      res.write('partial headers')
      setImmediate(() => res.destroy())
    } else res.end(bytes)
  })
  const observations = []
  await downloadFile(url, destination, { ...quick, expectedSha256,
    onRetry() {
      retries++
      // Observe synchronously at the retry boundary; an async readdir could
      // race the next attempt's mkdtemp on a loaded runner.
      observations.push([readdirSync(dir), readFileSync(destination, 'utf8')])
    },
  })
  assert.equal(requests, 2)
  assert.equal(retries, 1)
  assert.deepEqual(observations, [[['headers.tar.gz'], 'previous cache']])
  assert.deepEqual(await readFile(destination), bytes)
  assert.deepEqual(await readdir(dir), ['headers.tar.gz'])
})

test('retry exhaustion leaves no partial archive and preserves the prior cache', async t => {
  const { dir, destination } = await filesFor(t)
  await writeFile(destination, 'previous cache')
  let requests = 0
  const url = await serverFor(t, (_req, res) => {
    requests++
    res.writeHead(200, { 'Content-Length': 1000 })
    res.write('partial')
    setImmediate(() => res.destroy())
  })
  await assert.rejects(downloadFile(url, destination, { ...quick, expectedSha256 }), /after 3 attempt\(s\)/)
  assert.equal(requests, 3)
  assert.equal(await readFile(destination, 'utf8'), 'previous cache')
  assert.deepEqual(await readdir(dir), ['headers.tar.gz'])
})

for (const status of [408, 429, 500, 502, 503, 504]) {
  test(`HTTP ${status} is retried at most three times`, async t => {
    let requests = 0
    const url = await serverFor(t, (_req, res) => { requests++; res.writeHead(status); res.end() })
    await assert.rejects(downloadText(url, quick), new RegExp(`after 3 attempt\\(s\\): HTTP ${status}`))
    assert.equal(requests, 3)
  })
}

for (const status of [401, 403, 404]) {
  test(`permanent HTTP ${status} fails immediately`, async t => {
    let requests = 0
    const url = await serverFor(t, (_req, res) => { requests++; res.writeHead(status); res.end() })
    await assert.rejects(downloadText(url, quick), /after 1 attempt\(s\)/)
    assert.equal(requests, 1)
  })
}

for (const bodyStarted of [false, true]) {
  test(`deadline bounds a stalled ${bodyStarted ? 'response body' : 'connection'} and retries`, async t => {
    const { dir, destination } = await filesFor(t)
    let requests = 0
    const url = await serverFor(t, (_req, res) => {
      requests++
      if (bodyStarted) { res.writeHead(200); res.write('partial') }
    })
    await assert.rejects(downloadFile(url, destination, { ...quick, timeoutMs: 100 }), /after 3 attempt\(s\)/)
    assert.equal(requests, 3)
    assert.deepEqual(await readdir(dir), [])
  })
}

test('redirected tarball keeps checksum validation and atomic replacement', async t => {
  const { dir, destination } = await filesFor(t)
  const url = await serverFor(t, (req, res) => {
    if (req.url === '/headers') { res.writeHead(302, { Location: '/actual' }); res.end() }
    else res.end(bytes)
  })
  await downloadFile(`${url}/headers`, destination, { ...quick, expectedSha256 })
  assert.deepEqual(await readFile(destination), bytes)
  assert.deepEqual(await readdir(dir), ['headers.tar.gz'])
})

test('a checksum mismatch is never retried or promoted to the cache', async t => {
  const { dir, destination } = await filesFor(t)
  await writeFile(destination, 'previous cache')
  let requests = 0
  const url = await serverFor(t, (_req, res) => { requests++; res.end('bad archive') })
  await assert.rejects(downloadFile(url, destination, { ...quick, expectedSha256 }), /after 1 attempt\(s\): SHA-256 mismatch/)
  assert.equal(requests, 1)
  assert.equal(await readFile(destination, 'utf8'), 'previous cache')
  assert.deepEqual(await readdir(dir), ['headers.tar.gz'])
})

test('concurrent downloads never share partial files', async t => {
  const { dir, destination } = await filesFor(t)
  const responses = []
  const url = await serverFor(t, (_req, res) => {
    responses.push(res)
    if (responses.length === 2) for (const response of responses) response.end(bytes)
  })
  await Promise.all([
    downloadFile(url, destination, { ...quick, expectedSha256 }),
    downloadFile(url, destination, { ...quick, expectedSha256 }),
  ])
  assert.deepEqual(await readFile(destination), bytes)
  assert.deepEqual(await readdir(dir), ['headers.tar.gz'])
})

test('a filesystem failure does not trigger network retries', async t => {
  const { dir } = await filesFor(t)
  let requests = 0
  const url = await serverFor(t, (_req, res) => { requests++; res.end(bytes) })
  await assert.rejects(downloadFile(url, join(dir, 'missing', 'headers.tar.gz'), quick), /after 1 attempt\(s\).*ENOENT/)
  assert.equal(requests, 1)
})
