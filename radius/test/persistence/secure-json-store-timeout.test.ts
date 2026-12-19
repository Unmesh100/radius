import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import {
  SecureJsonStore,
  SecureJsonStoreDecryptFailedError,
  type SecureJsonStoreDiscardDetail,
  type SecureJsonStoreReadRecoveredDetail,
  type SecureJsonStoreReadTransientDetail,
  type SecureJsonStoreRuntime,
} from '../../src/main/lib/storage/secure-json-store'
import { SecureJsonStoreTransientCryptoError } from '../../src/main/lib/storage/secure-json-store-errors'
import {
  readSecureJsonStoreCryptoTimeoutMs,
  SecureJsonStoreTimeoutError,
  withSecureJsonStoreTimeout,
} from '../../src/main/lib/storage/secure-json-store-timeout'
import {
  secureJsonStoreBufferLooksPlaintext,
  shouldAllowSecureJsonStorePlaintextRead,
} from '../../src/main/lib/storage/secure-json-store-plaintext'

type TestAuthStoreSchema = {
  pkce: null
  session: null
}

function isTestAuthStoreSchema(value: unknown): value is TestAuthStoreSchema {
  return typeof value === 'object'
    && value !== null
    && !Array.isArray(value)
    && (value as TestAuthStoreSchema).pkce === null
    && (value as TestAuthStoreSchema).session === null
}

function createTestRuntime(userDataPath: string, options: {
  decryptStringAsync?: (buffer: Buffer) => Promise<{ result: string }>
  encryptStringAsync?: (plaintext: string) => Promise<Buffer>
  isAsyncEncryptionAvailable?: () => boolean | Promise<boolean>
  decryptString?: (buffer: Buffer) => string
  encryptString?: (plaintext: string) => Buffer
  isEncryptionAvailable?: () => boolean
  isPackaged?: boolean
} = {}): SecureJsonStoreRuntime {
  const testSafeStorage: SecureJsonStoreRuntime['safeStorage'] = {
    decryptStringAsync: options.decryptStringAsync ?? (async () => ({ result: '' })),
    encryptStringAsync: options.encryptStringAsync ?? (async (plaintext) => Buffer.from(plaintext)),
    isAsyncEncryptionAvailable: options.isAsyncEncryptionAvailable ?? (() => true),
  }
  if (
    options.decryptString
    || options.encryptString
    || options.isEncryptionAvailable
  ) {
    testSafeStorage.decryptString = options.decryptString ?? ((buffer) => buffer.toString('utf8'))
    testSafeStorage.encryptString = options.encryptString ?? ((plaintext) => Buffer.from(plaintext))
    testSafeStorage.isEncryptionAvailable = options.isEncryptionAvailable ?? (() => true)
  }

  return {
    app: {
      getPath: () => userDataPath,
      isPackaged: options.isPackaged ?? false,
      isReady: () => true,
      whenReady: async () => undefined,
    },
    safeStorage: testSafeStorage,
  }
}

// withSecureJsonStoreTimeout unref()s its timer so a hung keychain cannot keep
// the real app from quitting. Under node:test that means a hung crypto promise
// drains the event loop before the timeout ever fires, and the runner cancels
// every remaining test ("Promise resolution is still pending but the event
// loop has already resolved"). Hold a ref'd handle while exercising hung
// crypto paths.
async function withEventLoopKeepAlive<T>(fn: () => Promise<T>): Promise<T> {
  const keepAlive = setInterval(() => {}, 1_000)
  try {
    return await fn()
  } finally {
    clearInterval(keepAlive)
  }
}

async function withCryptoTimeoutEnv<T>(timeoutMs: number, fn: () => Promise<T>): Promise<T> {
  const previous = process.env.RADIUS_SECURE_JSON_STORE_CRYPTO_TIMEOUT_MS
  process.env.RADIUS_SECURE_JSON_STORE_CRYPTO_TIMEOUT_MS = String(timeoutMs)
  try {
    return await fn()
  } finally {
    if (previous === undefined) {
      delete process.env.RADIUS_SECURE_JSON_STORE_CRYPTO_TIMEOUT_MS
    } else {
      process.env.RADIUS_SECURE_JSON_STORE_CRYPTO_TIMEOUT_MS = previous
    }
  }
}

test('secure JSON store timeout returns crypto results that finish in time', async () => {
  const result = await withSecureJsonStoreTimeout(Promise.resolve('decrypted'), {
    fileName: 'workos-auth-session.json',
    operation: 'decrypt',
    timeoutMs: 50,
  })

  assert.equal(result, 'decrypted')
})

test('secure JSON store timeout rejects a hung crypto operation', async () => {
  await withEventLoopKeepAlive(() => assert.rejects(
    withSecureJsonStoreTimeout(new Promise<string>(() => {}), {
      fileName: 'workos-auth-session.json',
      operation: 'decrypt',
      timeoutMs: 5,
    }),
    (error) => {
      assert.ok(error instanceof SecureJsonStoreTimeoutError)
      assert.match(error.message, /decrypt timed out after 5ms/)
      assert.match(error.message, /workos-auth-session\.json/)
      return true
    },
  ))
})

test('secure JSON store timeout observes late crypto rejection after timing out', async () => {
  const unhandled: unknown[] = []
  const onUnhandledRejection = (error: unknown) => {
    unhandled.push(error)
  }
  process.on('unhandledRejection', onUnhandledRejection)

  try {
    await assert.rejects(
      withSecureJsonStoreTimeout(
        new Promise<string>((_resolve, reject) => {
          setTimeout(() => reject(new Error('late keychain failure')), 20)
        }),
        {
          fileName: 'workos-auth-session.json',
          operation: 'decrypt',
          timeoutMs: 5,
        },
      ),
      SecureJsonStoreTimeoutError,
    )

    await delay(40)
    assert.deepEqual(unhandled, [])
  } finally {
    process.removeListener('unhandledRejection', onUnhandledRejection)
  }
})

test('secure JSON store recognizes plaintext JSON without touching keychain crypto', () => {
  assert.equal(secureJsonStoreBufferLooksPlaintext(Buffer.from('{"session":null}')), true)
  assert.equal(secureJsonStoreBufferLooksPlaintext(Buffer.from('  \n\t{"session":null}')), true)
  assert.equal(secureJsonStoreBufferLooksPlaintext(Buffer.from([0x76, 0x31, 0x30, 0xe0])), false)
  assert.equal(secureJsonStoreBufferLooksPlaintext(Buffer.from('')), false)
})

test('secure JSON store plaintext reads are blocked in packaged builds unless migration is explicit', () => {
  assert.equal(
    shouldAllowSecureJsonStorePlaintextRead({
      env: {},
      isPackaged: false,
    }),
    true,
  )
  assert.equal(
    shouldAllowSecureJsonStorePlaintextRead({
      env: {},
      isPackaged: true,
    }),
    false,
  )
  assert.equal(
    shouldAllowSecureJsonStorePlaintextRead({
      env: { RADIUS_SECURE_JSON_STORE_ALLOW_PACKAGED_PLAINTEXT_READ: '1' },
      isPackaged: true,
    }),
    true,
  )
})

test('secure JSON store save rejects and writes nothing when keychain encryption hangs', async () => {
  await withEventLoopKeepAlive(() => withCryptoTimeoutEnv(5, async () => {
    const userDataPath = await fs.mkdtemp(join(tmpdir(), 'radius-secure-json-store-'))
    const value: TestAuthStoreSchema = { pkce: null, session: null }
    const storePath = join(userDataPath, 'workos-auth-session.json')

    try {
      const runtime = createTestRuntime(userDataPath, {
        encryptStringAsync: async () => new Promise<Buffer>(() => {}),
      })
      const store = new SecureJsonStore<TestAuthStoreSchema>(
        {
          fileName: 'workos-auth-session.json',
          validate: isTestAuthStoreSchema,
        },
        runtime,
      )

      await assert.rejects(
        store.save(value),
        SecureJsonStoreTimeoutError,
      )
      await assert.rejects(fs.access(storePath), /ENOENT/)
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true })
    }
  }))
})

test('secure JSON store save rejects before encrypting when keychain availability hangs', { timeout: 1_000 }, async () => {
  await withEventLoopKeepAlive(() => withCryptoTimeoutEnv(5, async () => {
    const userDataPath = await fs.mkdtemp(join(tmpdir(), 'radius-secure-json-store-availability-'))
    const value: TestAuthStoreSchema = { pkce: null, session: null }
    const storePath = join(userDataPath, 'workos-auth-session.json')
    let encryptCalls = 0

    try {
      const runtime = createTestRuntime(userDataPath, {
        isAsyncEncryptionAvailable: () => new Promise<boolean>(() => {}),
        encryptStringAsync: async (plaintext) => {
          encryptCalls += 1
          return Buffer.from(plaintext)
        },
      })
      const store = new SecureJsonStore<TestAuthStoreSchema>(
        {
          fileName: 'workos-auth-session.json',
          validate: isTestAuthStoreSchema,
        },
        runtime,
      )

      await assert.rejects(
        store.save(value),
        SecureJsonStoreTimeoutError,
      )
      assert.equal(encryptCalls, 0)
      await assert.rejects(fs.access(storePath), /ENOENT/)
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true })
    }
  }))
})

test('secure JSON store save rejects and writes nothing when encryption is unavailable', async () => {
  const userDataPath = await fs.mkdtemp(join(tmpdir(), 'radius-secure-json-store-unavailable-'))
  const value: TestAuthStoreSchema = { pkce: null, session: null }
  const storePath = join(userDataPath, 'workos-auth-session.json')
  const warnings: unknown[][] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => {
    warnings.push(args)
  }

  try {
    const runtime = createTestRuntime(userDataPath, {
      isAsyncEncryptionAvailable: () => false,
    })
    const store = new SecureJsonStore<TestAuthStoreSchema>(
      {
        fileName: 'workos-auth-session.json',
        validate: isTestAuthStoreSchema,
      },
      runtime,
    )

    await assert.rejects(
      store.save(value),
      /Secure JSON store encryption unavailable for workos-auth-session\.json; refusing to write plaintext/,
    )
    await assert.rejects(fs.access(storePath), /ENOENT/)
    assert.equal(warnings.length, 1)
    assert.equal(warnings[0][0], '[browser-shell:secure-json-store] encryption unavailable')
    assert.deepEqual(warnings[0][1], {
      fileName: 'workos-auth-session.json',
      operation: 'encrypt',
      platform: process.platform,
      isPackaged: false,
      appReady: true,
      asyncApiAvailable: true,
      asyncAvailable: false,
      asyncAvailabilityError: undefined,
      syncApiAvailable: false,
      syncAvailable: false,
      syncAvailabilityError: undefined,
    })
  } finally {
    console.warn = originalWarn
    await fs.rm(userDataPath, { recursive: true, force: true })
  }
})

test('secure JSON store falls back to sync safeStorage when async encryption is unavailable', async () => {
  const userDataPath = await fs.mkdtemp(join(tmpdir(), 'radius-secure-json-store-sync-fallback-'))
  const value: TestAuthStoreSchema = { pkce: null, session: null }
  const storePath = join(userDataPath, 'workos-auth-session.json')
  let asyncEncryptCalls = 0
  let syncEncryptCalls = 0
  let syncDecryptCalls = 0

  try {
    const runtime = createTestRuntime(userDataPath, {
      isAsyncEncryptionAvailable: () => false,
      encryptStringAsync: async (plaintext) => {
        asyncEncryptCalls += 1
        return Buffer.from(plaintext)
      },
      isEncryptionAvailable: () => true,
      encryptString: (plaintext) => {
        syncEncryptCalls += 1
        return Buffer.from(`encrypted:${Buffer.from(plaintext, 'utf8').toString('base64')}`)
      },
      decryptString: (buffer) => {
        syncDecryptCalls += 1
        return Buffer.from(buffer.toString('utf8').replace(/^encrypted:/, ''), 'base64').toString('utf8')
      },
    })
    const store = new SecureJsonStore<TestAuthStoreSchema>(
      {
        fileName: 'workos-auth-session.json',
        validate: isTestAuthStoreSchema,
      },
      runtime,
    )

    await store.save(value)
    const written = await fs.readFile(storePath)
    assert.equal(written.toString('utf8'), 'encrypted:eyJwa2NlIjpudWxsLCJzZXNzaW9uIjpudWxsfQ==')
    assert.equal(asyncEncryptCalls, 0)
    assert.equal(syncEncryptCalls, 1)

    const reloadedStore = new SecureJsonStore<TestAuthStoreSchema>(
      {
        fileName: 'workos-auth-session.json',
        validate: isTestAuthStoreSchema,
      },
      runtime,
    )

    assert.deepEqual(await reloadedStore.load(), value)
    assert.equal(syncDecryptCalls, 1)
  } finally {
    await fs.rm(userDataPath, { recursive: true, force: true })
  }
})

test('secure JSON store rejects plaintext state in packaged builds by default', async () => {
  const userDataPath = await fs.mkdtemp(join(tmpdir(), 'radius-secure-json-store-packaged-plaintext-'))
  const storePath = join(userDataPath, 'workos-auth-session.json')
  const discarded: SecureJsonStoreDiscardDetail[] = []
  const originalWarn = console.warn
  console.warn = () => {}

  try {
    await fs.writeFile(storePath, JSON.stringify({ pkce: null, session: null }))
    const store = new SecureJsonStore<TestAuthStoreSchema>(
      {
        fileName: 'workos-auth-session.json',
        validate: isTestAuthStoreSchema,
        onExistingStateDiscarded: (detail) => discarded.push(detail),
      },
      createTestRuntime(userDataPath, {
        isPackaged: true,
      }),
    )

    assert.equal(await store.load(), null)
    assert.equal(discarded.length, 1)
    assert.equal(discarded[0].looksPlaintext, true)
    assert.match(discarded[0].message ?? '', /Plaintext secure JSON store read is disabled/)
  } finally {
    console.warn = originalWarn
    await fs.rm(userDataPath, { recursive: true, force: true })
  }
})

test('secure JSON store can read packaged plaintext state only with migration opt-in', async () => {
  const userDataPath = await fs.mkdtemp(join(tmpdir(), 'radius-secure-json-store-packaged-migration-'))
  const previous = process.env.RADIUS_SECURE_JSON_STORE_ALLOW_PACKAGED_PLAINTEXT_READ
  process.env.RADIUS_SECURE_JSON_STORE_ALLOW_PACKAGED_PLAINTEXT_READ = '1'

  try {
    const value: TestAuthStoreSchema = { pkce: null, session: null }
    await fs.writeFile(join(userDataPath, 'workos-auth-session.json'), JSON.stringify(value))
    const store = new SecureJsonStore<TestAuthStoreSchema>(
      {
        fileName: 'workos-auth-session.json',
        validate: isTestAuthStoreSchema,
      },
      createTestRuntime(userDataPath, {
        isPackaged: true,
      }),
    )

    assert.deepEqual(await store.load(), value)
  } finally {
    if (previous === undefined) {
      delete process.env.RADIUS_SECURE_JSON_STORE_ALLOW_PACKAGED_PLAINTEXT_READ
    } else {
      process.env.RADIUS_SECURE_JSON_STORE_ALLOW_PACKAGED_PLAINTEXT_READ = previous
    }
    await fs.rm(userDataPath, { recursive: true, force: true })
  }
})

test('secure JSON store treats encrypted state as transient (never plaintext) when encryption is unavailable', async () => {
  const userDataPath = await fs.mkdtemp(join(tmpdir(), 'radius-secure-json-store-read-unavailable-'))
  const storePath = join(userDataPath, 'workos-auth-session.json')
  const discarded: SecureJsonStoreDiscardDetail[] = []
  const transients: SecureJsonStoreReadTransientDetail[] = []
  const originalWarn = console.warn
  console.warn = () => {}

  try {
    await fs.writeFile(storePath, Buffer.from([0x76, 0x31, 0x30, 0xe0]))
    const store = new SecureJsonStore<TestAuthStoreSchema>(
      {
        fileName: 'workos-auth-session.json',
        validate: isTestAuthStoreSchema,
        onExistingStateDiscarded: (detail) => discarded.push(detail),
        onReadTransientFailure: (detail) => transients.push(detail),
        decryptRetryDelaysMs: [],
      },
      createTestRuntime(userDataPath, {
        isAsyncEncryptionAvailable: () => false,
      }),
    )

    // Encrypted bytes with no working keychain: neither parsed as text nor
    // discarded — an unavailable keychain looks identical to the post-update
    // denial window, so keep the file and let a later load() retry.
    await assert.rejects(store.load(), SecureJsonStoreDecryptFailedError)
    assert.equal(discarded.length, 0)
    assert.equal(transients.length, 1)
    assert.equal(transients[0].kind, 'decrypt-failed')
    assert.match(transients[0].message, /cannot decrypt existing state/)
    await fs.access(storePath)
  } finally {
    console.warn = originalWarn
    await fs.rm(userDataPath, { recursive: true, force: true })
  }
})

test('secure JSON store decrypt timeout budget is longer than encrypt and env-overridable', async () => {
  assert.equal(readSecureJsonStoreCryptoTimeoutMs('availability'), 5_000)
  assert.equal(readSecureJsonStoreCryptoTimeoutMs('encrypt'), 5_000)
  assert.equal(readSecureJsonStoreCryptoTimeoutMs('decrypt'), 30_000)
  await withCryptoTimeoutEnv(123, async () => {
    assert.equal(readSecureJsonStoreCryptoTimeoutMs('availability'), 123)
    assert.equal(readSecureJsonStoreCryptoTimeoutMs('encrypt'), 123)
    assert.equal(readSecureJsonStoreCryptoTimeoutMs('decrypt'), 123)
  })
})

test('secure JSON store treats a decrypt timeout on read as transient and retries on next load', async () => {
  await withEventLoopKeepAlive(() => withCryptoTimeoutEnv(25, async () => {
    const userDataPath = await fs.mkdtemp(join(tmpdir(), 'radius-secure-json-store-read-timeout-'))
    const storePath = join(userDataPath, 'workos-auth-session.json')
    // Bytes that do NOT look like plaintext JSON, so decode goes through
    // safeStorage decrypt (mirrors a real encrypted session file).
    await fs.writeFile(storePath, Buffer.from([0x76, 0x31, 0x30, 0xe0]))

    const value: TestAuthStoreSchema = { pkce: null, session: null }
    const discarded: SecureJsonStoreDiscardDetail[] = []
    const readTimeouts: SecureJsonStoreReadTransientDetail[] = []
    let decryptCalls = 0
    const originalWarn = console.warn
    console.warn = () => {}

    try {
      const runtime = createTestRuntime(userDataPath, {
        decryptStringAsync: async () => {
          decryptCalls += 1
          // First attempt: keychain stuck (post-update signature verification).
          // Second attempt: keychain recovered.
          if (decryptCalls === 1) return new Promise<{ result: string }>(() => {})
          return { result: JSON.stringify(value) }
        },
      })
      const store = new SecureJsonStore<TestAuthStoreSchema>(
        {
          fileName: 'workos-auth-session.json',
          validate: isTestAuthStoreSchema,
          onExistingStateDiscarded: (detail) => discarded.push(detail),
          onReadTransientFailure: (detail) => readTimeouts.push(detail),
          transientCooldownDelaysMs: [],
        },
        runtime,
      )

      await assert.rejects(store.load(), SecureJsonStoreTimeoutError)
      // Transient: reported as a read timeout, NOT as discarded state, and
      // the file must survive untouched for the retry.
      assert.equal(discarded.length, 0)
      assert.equal(readTimeouts.length, 1)
      assert.equal(readTimeouts[0].kind, 'timeout')
      assert.equal(readTimeouts[0].fileName, 'workos-auth-session.json')
      assert.equal(readTimeouts[0].looksPlaintext, false)
      await fs.access(storePath)

      // Nothing was cached as "empty": the next load retries the decrypt and
      // recovers the stored state without any re-authentication.
      assert.deepEqual(await store.load(), value)
      assert.equal(decryptCalls, 2)
      assert.equal(readTimeouts.length, 1)
    } finally {
      console.warn = originalWarn
      await fs.rm(userDataPath, { recursive: true, force: true })
    }
  }))
})

test('secure JSON store discards and preserves the file when decrypt fails but the keychain canary round-trips', async () => {
  const userDataPath = await fs.mkdtemp(join(tmpdir(), 'radius-secure-json-store-discard-'))
  const storePath = join(userDataPath, 'workos-auth-session.json')
  await fs.writeFile(storePath, Buffer.from([0x76, 0x31, 0x30, 0xe0]))

  const discarded: SecureJsonStoreDiscardDetail[] = []
  const transients: SecureJsonStoreReadTransientDetail[] = []
  const originalWarn = console.warn
  console.warn = () => {}

  try {
    const runtime = createTestRuntime(userDataPath, {
      // The canary (encrypted by the echoing fake encrypt) decrypts fine;
      // the stored file does not — the key genuinely no longer matches.
      decryptStringAsync: async (buffer) => {
        if (buffer.toString('utf8').startsWith('radius-secure-json-store-canary:')) {
          return { result: buffer.toString('utf8') }
        }
        throw new Error('decryption failed')
      },
    })
    const store = new SecureJsonStore<TestAuthStoreSchema>(
      {
        fileName: 'workos-auth-session.json',
        validate: isTestAuthStoreSchema,
        onExistingStateDiscarded: (detail) => discarded.push(detail),
        onReadTransientFailure: (detail) => transients.push(detail),
        decryptRetryDelaysMs: [],
      },
      runtime,
    )

    assert.equal(await store.load(), null)
    assert.equal(transients.length, 0)
    assert.equal(discarded.length, 1)
    assert.equal(discarded[0].reason, 'decrypt-or-parse-error')
    assert.equal(discarded[0].keychainHealthy, true)
    assert.match(discarded[0].preservedAs ?? '', /workos-auth-session\.json\.undecryptable-\d+$/)
    // The undecryptable ciphertext is moved aside, not left for save() to
    // clobber — and the original path reads as "no state" from now on.
    await assert.rejects(fs.access(storePath), /ENOENT/)
    await fs.access(discarded[0].preservedAs ?? '')
  } finally {
    console.warn = originalWarn
    await fs.rm(userDataPath, { recursive: true, force: true })
  }
})

test('secure JSON store treats a decrypt failure as transient while the keychain canary also fails', async () => {
  const userDataPath = await fs.mkdtemp(join(tmpdir(), 'radius-secure-json-store-denied-'))
  const storePath = join(userDataPath, 'workos-auth-session.json')
  await fs.writeFile(storePath, Buffer.from([0x76, 0x31, 0x30, 0xe0]))

  const value: TestAuthStoreSchema = { pkce: null, session: null }
  const discarded: SecureJsonStoreDiscardDetail[] = []
  const transients: SecureJsonStoreReadTransientDetail[] = []
  let keychainDenying = true
  const originalWarn = console.warn
  console.warn = () => {}

  try {
    const runtime = createTestRuntime(userDataPath, {
      // Post-update ACL denial: EVERY decrypt (file and canary) hard-errors,
      // exactly like Electron's "Error while decrypting the ciphertext".
      decryptStringAsync: async (buffer) => {
        if (keychainDenying) throw new Error('Error while decrypting the ciphertext')
        if (buffer.toString('utf8').startsWith('radius-secure-json-store-canary:')) {
          return { result: buffer.toString('utf8') }
        }
        return { result: JSON.stringify(value) }
      },
    })
    const store = new SecureJsonStore<TestAuthStoreSchema>(
      {
        fileName: 'workos-auth-session.json',
        validate: isTestAuthStoreSchema,
        onExistingStateDiscarded: (detail) => discarded.push(detail),
        onReadTransientFailure: (detail) => transients.push(detail),
        decryptRetryDelaysMs: [1],
        transientCooldownDelaysMs: [],
      },
      runtime,
    )

    await assert.rejects(store.load(), (error) => {
      assert.ok(error instanceof SecureJsonStoreDecryptFailedError)
      assert.ok(error instanceof SecureJsonStoreTransientCryptoError)
      return true
    })
    // Transient: no state discarded, the file survives untouched.
    assert.equal(discarded.length, 0)
    assert.equal(transients.length, 1)
    assert.equal(transients[0].kind, 'decrypt-failed')
    assert.equal(transients[0].looksPlaintext, false)
    await fs.access(storePath)

    // Once the keychain recovers, the next load() reads the session back
    // without any re-authentication.
    keychainDenying = false
    assert.deepEqual(await store.load(), value)
    assert.equal(transients.length, 1)
  } finally {
    console.warn = originalWarn
    await fs.rm(userDataPath, { recursive: true, force: true })
  }
})

test('secure JSON store recovers within a single load when the keychain denial clears mid-retry', async () => {
  const userDataPath = await fs.mkdtemp(join(tmpdir(), 'radius-secure-json-store-retry-'))
  const storePath = join(userDataPath, 'workos-auth-session.json')
  await fs.writeFile(storePath, Buffer.from([0x76, 0x31, 0x30, 0xe0]))

  const value: TestAuthStoreSchema = { pkce: null, session: null }
  const discarded: SecureJsonStoreDiscardDetail[] = []
  const transients: SecureJsonStoreReadTransientDetail[] = []
  let fileDecryptCalls = 0
  const originalWarn = console.warn
  console.warn = () => {}

  try {
    const runtime = createTestRuntime(userDataPath, {
      decryptStringAsync: async (buffer) => {
        // Canary stays broken (keychain still unhealthy at probe time)...
        if (buffer.toString('utf8').startsWith('radius-secure-json-store-canary:')) {
          throw new Error('Error while decrypting the ciphertext')
        }
        // ...but the file decrypt succeeds on the in-load retry attempt.
        fileDecryptCalls += 1
        if (fileDecryptCalls === 1) throw new Error('Error while decrypting the ciphertext')
        return { result: JSON.stringify(value) }
      },
    })
    const store = new SecureJsonStore<TestAuthStoreSchema>(
      {
        fileName: 'workos-auth-session.json',
        validate: isTestAuthStoreSchema,
        onExistingStateDiscarded: (detail) => discarded.push(detail),
        onReadTransientFailure: (detail) => transients.push(detail),
        decryptRetryDelaysMs: [1],
        transientCooldownDelaysMs: [],
      },
      runtime,
    )

    // A single load() rides out the denial window: no rejection ever reaches
    // the caller, so nothing upstream can even briefly render signed-out.
    assert.deepEqual(await store.load(), value)
    assert.equal(fileDecryptCalls, 2)
    assert.equal(discarded.length, 0)
    assert.equal(transients.length, 0)
  } finally {
    console.warn = originalWarn
    await fs.rm(userDataPath, { recursive: true, force: true })
  }
})

test('secure JSON store uses RADIUS_USER_DATA_PATH when Electron runtime is unavailable', async () => {
  const userDataPath = await fs.mkdtemp(join(tmpdir(), 'radius-secure-json-store-worker-'))
  const previousUserDataPath = process.env.RADIUS_USER_DATA_PATH
  process.env.RADIUS_USER_DATA_PATH = userDataPath

  try {
    const store = new SecureJsonStore<TestAuthStoreSchema>(
      {
        fileName: 'worker-auth.json',
        validate: isTestAuthStoreSchema,
      },
      {
        app: undefined,
        safeStorage: undefined,
      } as unknown as SecureJsonStoreRuntime,
    )
    const value: TestAuthStoreSchema = { pkce: null, session: null }
    await fs.writeFile(join(userDataPath, 'worker-auth.json'), JSON.stringify(value))

    assert.deepEqual(await store.load(), value)
    await assert.rejects(
      store.save(value),
      /Secure JSON store encryption unavailable for worker-auth\.json; refusing to write plaintext/,
    )
  } finally {
    if (previousUserDataPath === undefined) {
      delete process.env.RADIUS_USER_DATA_PATH
    } else {
      process.env.RADIUS_USER_DATA_PATH = previousUserDataPath
    }
    await fs.rm(userDataPath, { recursive: true, force: true })
  }
})

test('secure JSON store cools down after a transient read failure and reports the streak once', async () => {
  const userDataPath = await fs.mkdtemp(join(tmpdir(), 'radius-secure-json-store-cooldown-'))
  const storePath = join(userDataPath, 'workos-auth-session.json')
  await fs.writeFile(storePath, Buffer.from([0x76, 0x31, 0x30, 0xe0]))

  const value: TestAuthStoreSchema = { pkce: null, session: null }
  const transients: SecureJsonStoreReadTransientDetail[] = []
  const recoveries: SecureJsonStoreReadRecoveredDetail[] = []
  let keychainDenying = true
  let fileDecryptCalls = 0
  let clock = 1_000_000
  const originalWarn = console.warn
  console.warn = () => {}

  try {
    const store = new SecureJsonStore<TestAuthStoreSchema>(
      {
        fileName: 'workos-auth-session.json',
        validate: isTestAuthStoreSchema,
        onReadTransientFailure: (detail) => transients.push(detail),
        onReadRecovered: (detail) => recoveries.push(detail),
        decryptRetryDelaysMs: [1],
        transientCooldownDelaysMs: [1_000, 5_000],
      },
      {
        ...createTestRuntime(userDataPath, {
          decryptStringAsync: async (buffer) => {
            const isCanary = buffer.toString('utf8').startsWith('radius-secure-json-store-canary:')
            if (!isCanary) fileDecryptCalls += 1
            if (keychainDenying) throw new Error('safeStorage.decryptStringAsync is temporarily unavailable. Please try again.')
            return { result: isCanary ? buffer.toString('utf8') : JSON.stringify(value) }
          },
        }),
        now: () => clock,
      },
    )
    assert.equal(store.readUnavailable, null)

    // First real attempt: the file decrypt plus its one in-load retry.
    const firstError = await store.load().then(() => assert.fail('load must reject'), (error) => error)
    assert.ok(firstError instanceof SecureJsonStoreDecryptFailedError)
    assert.equal(fileDecryptCalls, 2)
    assert.equal(transients.length, 1)
    assert.deepEqual(store.readUnavailable, { kind: 'decrypt-failed', consecutiveFailures: 1, retryAt: clock + 1_000 })

    // Inside the cool-down every caller gets the same answer at once, and the
    // keychain is left alone. This is the path a background poller takes.
    for (let poll = 0; poll < 25; poll += 1) {
      await assert.rejects(store.load(), (error) => error === firstError)
    }
    assert.equal(fileDecryptCalls, 2)
    assert.equal(transients.length, 1)
    assert.equal(store.readUnavailable?.consecutiveFailures, 1)

    // Cool-down over: one more real attempt. It fails the same way, so it
    // lengthens the cool-down and is not reported a second time.
    clock += 1_000
    await assert.rejects(store.load(), SecureJsonStoreDecryptFailedError)
    assert.equal(fileDecryptCalls, 4)
    assert.equal(transients.length, 1)
    assert.deepEqual(store.readUnavailable, { kind: 'decrypt-failed', consecutiveFailures: 2, retryAt: clock + 5_000 })

    clock += 4_999
    await assert.rejects(store.load(), SecureJsonStoreTransientCryptoError)
    assert.equal(fileDecryptCalls, 4)

    // The last delay repeats once the list runs out.
    clock += 1
    await assert.rejects(store.load(), SecureJsonStoreDecryptFailedError)
    assert.equal(fileDecryptCalls, 6)
    assert.deepEqual(store.readUnavailable, { kind: 'decrypt-failed', consecutiveFailures: 3, retryAt: clock + 5_000 })
    assert.equal(recoveries.length, 0)
    await fs.access(storePath)

    // The keychain answers again: the next attempt after the cool-down reads
    // the untouched file and tells the owner once.
    keychainDenying = false
    await assert.rejects(store.load(), SecureJsonStoreTransientCryptoError)
    clock += 5_000
    assert.deepEqual(await store.load(), value)
    assert.equal(store.readUnavailable, null)
    assert.deepEqual(recoveries, [{ fileName: 'workos-auth-session.json', consecutiveFailures: 3 }])
    assert.deepEqual(await store.load(), value)
    assert.equal(recoveries.length, 1)
    assert.equal(transients.length, 1)
  } finally {
    console.warn = originalWarn
    await fs.rm(userDataPath, { recursive: true, force: true })
  }
})

test('secure JSON store cools down after a decrypt timeout too', async () => {
  await withEventLoopKeepAlive(() => withCryptoTimeoutEnv(25, async () => {
    const userDataPath = await fs.mkdtemp(join(tmpdir(), 'radius-secure-json-store-timeout-cooldown-'))
    await fs.writeFile(join(userDataPath, 'workos-auth-session.json'), Buffer.from([0x76, 0x31, 0x30, 0xe0]))

    const readTimeouts: SecureJsonStoreReadTransientDetail[] = []
    let decryptCalls = 0
    let clock = 0
    const originalWarn = console.warn
    console.warn = () => {}

    try {
      const store = new SecureJsonStore<TestAuthStoreSchema>(
        {
          fileName: 'workos-auth-session.json',
          validate: isTestAuthStoreSchema,
          onReadTransientFailure: (detail) => readTimeouts.push(detail),
          transientCooldownDelaysMs: [60_000],
        },
        {
          ...createTestRuntime(userDataPath, {
            decryptStringAsync: () => {
              decryptCalls += 1
              return new Promise<{ result: string }>(() => {})
            },
          }),
          now: () => clock,
        },
      )

      await assert.rejects(store.load(), SecureJsonStoreTimeoutError)
      assert.deepEqual(store.readUnavailable, { kind: 'timeout', consecutiveFailures: 1, retryAt: 60_000 })
      // A hung keychain costs the whole decrypt timeout per attempt, so the
      // callers queued behind it must not each wait that long again.
      await assert.rejects(store.load(), SecureJsonStoreTimeoutError)
      assert.equal(decryptCalls, 1)
      assert.equal(readTimeouts.length, 1)

      clock = 60_000
      await assert.rejects(store.load(), SecureJsonStoreTimeoutError)
      assert.equal(decryptCalls, 2)
      assert.equal(readTimeouts.length, 1)
      assert.equal(store.readUnavailable?.consecutiveFailures, 2)
    } finally {
      console.warn = originalWarn
      await fs.rm(userDataPath, { recursive: true, force: true })
    }
  }))
})

test('secure JSON store save ends an unavailable streak without waiting for the cool-down', async () => {
  const userDataPath = await fs.mkdtemp(join(tmpdir(), 'radius-secure-json-store-cooldown-save-'))
  await fs.writeFile(join(userDataPath, 'workos-auth-session.json'), Buffer.from([0x76, 0x31, 0x30, 0xe0]))

  const value: TestAuthStoreSchema = { pkce: null, session: null }
  const recoveries: SecureJsonStoreReadRecoveredDetail[] = []
  const originalWarn = console.warn
  console.warn = () => {}

  try {
    const store = new SecureJsonStore<TestAuthStoreSchema>(
      {
        fileName: 'workos-auth-session.json',
        validate: isTestAuthStoreSchema,
        onReadRecovered: (detail) => recoveries.push(detail),
        decryptRetryDelaysMs: [],
        transientCooldownDelaysMs: [3_600_000],
      },
      createTestRuntime(userDataPath, {
        decryptStringAsync: async () => { throw new Error('Error while decrypting the ciphertext') },
      }),
    )

    await assert.rejects(store.load(), SecureJsonStoreDecryptFailedError)
    assert.equal(store.readUnavailable?.consecutiveFailures, 1)

    // A fresh sign-in writes new state. That state is the truth from then on,
    // whatever the old file held, so the cool-down no longer applies.
    await store.save(value)
    assert.equal(store.readUnavailable, null)
    assert.deepEqual(await store.load(), value)
    assert.equal(recoveries.length, 0, 'a write is not a recovered read')
  } finally {
    console.warn = originalWarn
    await fs.rm(userDataPath, { recursive: true, force: true })
  }
})
