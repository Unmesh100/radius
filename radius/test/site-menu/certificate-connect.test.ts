import assert from 'node:assert/strict'
import test from 'node:test'

import { certificateConnectTarget } from '../../src/main/features/site-menu/certificate-connect.ts'

test('certificate inspection unwraps IPv6 hosts and omits IP SNI', () => {
  assert.deepEqual(certificateConnectTarget('https://[::1]:8443/path'), { host: '::1', port: 8443 })
  assert.deepEqual(certificateConnectTarget('wss://127.0.0.1/'), { host: '127.0.0.1', port: 443 })
  assert.deepEqual(certificateConnectTarget('https://example.com:9443/'), {
    host: 'example.com',
    port: 9443,
    servername: 'example.com',
  })
  assert.throws(() => certificateConnectTarget('http://example.com'), /not-https/)
  assert.throws(() => certificateConnectTarget('not a url'), /invalid-url/)
})
