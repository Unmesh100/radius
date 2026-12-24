import assert from 'node:assert/strict'
import test from 'node:test'
import { createCipheriv, createHash, pbkdf2Sync } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync, spawn } from 'node:child_process'
import { ImportContext } from '../../src/main/features/settings/import-data/context'
import { ChromiumImportReader, readChromiumBookmarkStores } from '../../src/main/features/settings/import-data/chromium-reader'
import { bookmarksHTML, parseBookmarkFile } from '../../src/main/features/settings/import-data/file-parsers'
import {
  copySqliteSnapshot,
  querySqliteRows,
} from '../../src/main/features/profiles/import/browser-sqlite'
import {
  readImportZIP,
  listImportZIP,
} from '../../src/main/features/settings/import-data/zip'
import {
  parseSafariArchive,
  SafariExportWatch,
} from '../../src/main/features/settings/import-data/safari'
import { fixtureZIP } from './fixtures/import-zip'

const encrypt = (text: Buffer) => {
  const cipher = createCipheriv(
    'aes-128-cbc',
    pbkdf2Sync('fixture key', 'saltysalt', 1003, 16, 'sha1'),
    Buffer.alloc(16, 32),
  )
  return Buffer.concat([
    Buffer.from('v10'),
    cipher.update(text),
    cipher.final(),
  ]).toString('hex')
}
const sql = (path: string, command: string) =>
  execFileSync('/usr/bin/sqlite3', [path, command])
function temp(t: test.TestContext): string {
  const path = mkdtempSync(join(tmpdir(), 'radius-import-fixture-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}

test('source keys are lazy, shared, wiped, and cannot outlive the flow', async () => {
  const calls: string[] = [],
    secret = Buffer.from('fixture key')
  const context = new ImportContext(async (service) => {
    calls.push(service)
    return secret
  })
  assert.equal(calls.length, 0)
  const [first, second] = await Promise.all([
    context.key('helium'),
    context.key('helium'),
  ])
  assert.equal(first, second)
  assert.deepEqual(calls, ['Helium Storage Key'])
  assert.ok(secret.every((byte) => byte === 0))
  await context.dispose()
  assert.ok(first.every((byte) => byte === 0))
  await assert.rejects(context.key('helium'))
  let denied = 0
  const failed = new ImportContext(async () => {
    denied++
    throw new Error('Denied')
  })
  await assert.rejects(failed.key('arc'))
  await assert.rejects(failed.key('arc'))
  assert.equal(denied, 1)
  await failed.dispose()
})

test('SQLite backup sees committed WAL data while the source remains open', async (t) => {
  const path = join(temp(t), 'live.sqlite')
  const child = spawn('/usr/bin/sqlite3', [path], {
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  t.after(() => child.kill())
  const ready = new Promise<void>((resolve, reject) => {
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes('fixture-ready')) resolve()
    })
    child.on('error', reject)
  })
  child.stdin.write(
    "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE fixture(value TEXT); INSERT INTO fixture VALUES ('committed'); SELECT 'fixture-ready';\n",
  )
  await ready
  assert.ok(existsSync(path + '-wal'))
  const snapshot = copySqliteSnapshot(path)
  try {
    assert.deepEqual(
      querySqliteRows(snapshot.path, 'SELECT value FROM fixture'),
      [{ value: 'committed' }],
    )
  } finally {
    snapshot.cleanup()
  }
  assert.equal(existsSync(snapshot.path), false)
})

test('Chromium adapters decode passwords, schema-24 cookies and payment data with one key', async (t) => {
  const path = temp(t)
  sql(
    join(path, 'Login Data'),
    `CREATE TABLE logins(origin_url TEXT, username_value TEXT, password_value BLOB, blacklisted_by_user INTEGER); INSERT INTO logins VALUES ('https://fixture.invalid','user',X'${encrypt(Buffer.from('synthetic password'))}',0);`,
  )
  const host = '.fixture.invalid'
  const cookie = encrypt(
    Buffer.concat([
      createHash('sha256').update(host).digest(),
      Buffer.from('synthetic cookie'),
    ]),
  )
  sql(
    join(path, 'Cookies'),
    `CREATE TABLE meta(key TEXT,value TEXT); INSERT INTO meta VALUES ('version','24'); CREATE TABLE cookies(host_key TEXT,name TEXT,path TEXT,value TEXT,encrypted_value BLOB,expires_utc INTEGER,is_secure INTEGER,is_httponly INTEGER,samesite INTEGER,has_expires INTEGER,top_frame_site_key TEXT); INSERT INTO cookies VALUES ('${host}','good','/','',X'${cookie}',0,1,1,1,0,''); INSERT INTO cookies VALUES ('.wrong.invalid','wrong','/','',X'${cookie}',0,1,1,1,0,''); INSERT INTO cookies VALUES ('${host}','partitioned','/','',X'${cookie}',0,1,1,1,0,'https://partition.invalid');`,
  )
  sql(
    join(path, 'Web Data'),
    `CREATE TABLE address_type_tokens(guid TEXT,type INTEGER,value TEXT); INSERT INTO address_type_tokens VALUES ('a',7,'Synthetic Person'),('a',77,'123 Test Street'),('a',36,'US'); CREATE TABLE credit_cards(name_on_card TEXT,expiration_month INTEGER,expiration_year INTEGER,card_number_encrypted BLOB,nickname TEXT); INSERT INTO credit_cards VALUES ('Synthetic Person',12,2030,X'${encrypt(Buffer.from('4111111111111111'))}','Fixture');`,
  )
  let loads = 0
  const context = new ImportContext(async () => {
    loads++
    return Buffer.from('fixture key')
  })
  const reader = new ChromiumImportReader('arc', path, context)
  const addresses = await reader.read('addresses')
  assert.equal(loads, 0)
  assert.equal(addresses.batch.entries.length, 1)
  const passwords = await reader.read('passwords')
  assert.equal(passwords.batch.kind, 'passwords')
  if (passwords.batch.kind === 'passwords')
    assert.equal(passwords.batch.entries[0].password, 'synthetic password')
  const cookies = await reader.read('cookies')
  assert.equal(cookies.skipped, 1)
  assert.equal(cookies.batch.entries.length, 2)
  if (cookies.batch.kind === 'cookies')
    assert.deepEqual(cookies.batch.entries[1].partitionKey, {
      topLevelSite: 'https://partition.invalid',
    })
  if (cookies.batch.kind === 'cookies')
    assert.equal(cookies.batch.entries[0].value, 'synthetic cookie')
  const cards = await reader.read('cards')
  if (cards.batch.kind === 'cards')
    assert.equal(cards.batch.entries[0].cardNumber, '4111111111111111')
  assert.equal(loads, 1)
  await context.dispose()
})

test('legacy addresses and missing stores never ask for keys', async (t) => {
  const path = temp(t)
  sql(
    join(path, 'Web Data'),
    `CREATE TABLE autofill_profiles(guid TEXT,company_name TEXT,street_address TEXT,city TEXT,state TEXT,zipcode TEXT,country_code TEXT); INSERT INTO autofill_profiles VALUES ('a','Company','123 Test Street','Test City','CA','94105','US'); CREATE TABLE autofill_profile_names(guid TEXT,full_name TEXT); INSERT INTO autofill_profile_names VALUES ('a','Synthetic Person');`,
  )
  const context = new ImportContext(async () => {
    throw new Error('Unexpected key access')
  })
  const reader = new ChromiumImportReader('chrome', path, context)
  assert.equal((await reader.read('addresses')).batch.entries.length, 1)
  assert.equal((await reader.read('passwords')).batch.entries.length, 0)
  await context.dispose()
})

test('Safari ZIP feeds password, bookmark, history and card batches', () => {
  const zip = fixtureZIP({
    'Export/Passwords.csv':
      'URL,Username,Password\nhttps://fixture.invalid,synthetic,fixture',
    'Export/Bookmarks.html':
      '<DL><DT><H3>Folder</H3><DL><DT><A HREF="https://fixture.invalid">Fixture</A></DL></DL>',
    'Export/History.json': JSON.stringify({
      history: [
        { url: 'https://fixture.invalid', time_usec: 1700000000000000 },
      ],
    }),
    'Export/PaymentCards.json': JSON.stringify({
      metadata: { data_type: 'payment_cards' },
      payment_cards: [
        {
          cardholder_name: 'Synthetic',
          card_number: '4111111111111111',
          card_expiration_month: 12,
          card_expiration_year: 2030,
        },
      ],
    }),
  })
  const batches = parseSafariArchive(zip)
  assert.deepEqual(
    batches.map((batch) => batch.kind),
    ['passwords', 'bookmarks', 'history', 'cards'],
  )
  assert.equal(listImportZIP(zip).length, 4)
  assert.deepEqual(batches.find(batch => batch.kind === 'cards')?.entries, [{
    name: 'Synthetic', cardNumber: '4111111111111111', expirationMonth: '12', expirationYear: '2030', nickname: '',
  }])
})

for (const cards of ['{broken JSON', JSON.stringify({ metadata: { data_type: 'payment_cards' }, payment_cards: 'invalid' })]) {
  test(`unselected Safari card data cannot block passwords or history (${cards.startsWith('{broken') ? 'syntax' : 'shape'})`, () => {
    const zip = fixtureZIP({
      'Export/Passwords.csv': 'URL,Username,Password\nhttps://fixture.invalid,synthetic,fixture',
      'Export/History.json': JSON.stringify({ history: [{ url: 'https://fixture.invalid', time_usec: 1700000000000000 }] }),
      'Export/PaymentCards.json': cards,
    })
    assert.deepEqual(parseSafariArchive(zip, ['passwords']).map(batch => batch.kind), ['passwords'])
    assert.deepEqual(parseSafariArchive(zip, ['history']).map(batch => batch.kind), ['history'])
    assert.throws(() => parseSafariArchive(zip, ['cards']))
    assert.throws(() => parseSafariArchive(zip))
  })
}

test('Safari selected-store parsing reports missing data without parsing unselected files', () => {
  const zip = fixtureZIP({ 'Export/PaymentCards.json': '{not selected' })
  assert.deepEqual(parseSafariArchive(zip, ['passwords']), [])
})

test('ZIP rejects traversal, damaged data, truncation and expansion limits', () => {
  assert.throws(() => readImportZIP(fixtureZIP({ '../secret': 'no' })))
  assert.throws(() => readImportZIP(fixtureZIP({ '/absolute': 'no' })))
  assert.throws(() => readImportZIP(fixtureZIP({ 'large.txt': 'abc' }), 2))
  const zip = fixtureZIP({ 'fixture.txt': 'abcd' }, false)
  zip[30 + 'fixture.txt'.length] ^= 1
  assert.throws(() => readImportZIP(zip), /damaged/)
  assert.throws(() => readImportZIP(zip.subarray(0, zip.length - 2)))
})

test('Safari watcher waits for a stable new ZIP and only selects it', async (t) => {
  const path = temp(t),
    files: string[] = []
  let now = Date.now() - 1000
  const watch = new SafariExportWatch(
    path,
    (file) => files.push(file),
    () => now,
  )
  const archive = join(path, 'Safari.zip')
  const zip = fixtureZIP({
    'Passwords.csv': 'URL,Password\nhttps://fixture.invalid,synthetic',
  })
  writeFileSync(archive, zip.subarray(0, 20))
  await watch.scan()
  now += 2000
  await watch.scan()
  assert.equal(files.length, 0)
  writeFileSync(archive, zip)
  await watch.scan()
  assert.equal(files.length, 0)
  now += 2000
  await watch.scan()
  assert.deepEqual(files, [archive])
  await watch.scan()
  assert.equal(files.length, 1)
  const stopped = new SafariExportWatch(
    path,
    () => assert.fail('Stopped watch selected an export'),
    () => now - 5000,
  )
  stopped.stop()
  await stopped.scan()
})

test('Chromium bookmarks come from both the profile and the account store', async (t) => {
  const bookmarks = (links: Record<string, Array<{ name: string; url: string }>>) => JSON.stringify({
    version: 1,
    roots: Object.fromEntries(Object.entries(links).map(([root, children]) => [root, {
      type: 'folder',
      name: root === 'bookmark_bar' ? 'Bookmarks bar' : 'Other bookmarks',
      children: children.map((child) => ({ type: 'url', ...child })),
    }])),
  })
  const context = new ImportContext(async () => {
    throw new Error('Unexpected key access')
  })
  const urls = async (path: string) => {
    const { batch } = await new ChromiumImportReader('chrome', path, context).read('bookmarks')
    assert.equal(batch.kind, 'bookmarks')
    return batch.kind === 'bookmarks'
      ? batch.entries.map((root) => [root.title, (root.children ?? []).map((child) => child.url)])
      : []
  }

  // Signed in, everything saved to the account: no local Bookmarks file at all.
  const accountOnly = temp(t)
  writeFileSync(join(accountOnly, 'AccountBookmarks'), bookmarks({
    bookmark_bar: [{ name: 'Account', url: 'https://account.example/' }],
  }))
  assert.deepEqual(await urls(accountOnly), [['Bookmarks bar', ['https://account.example/']]])

  // Both stores: each root arrives once, with the links of both.
  const both = temp(t)
  writeFileSync(join(both, 'Bookmarks'), bookmarks({
    bookmark_bar: [{ name: 'Local', url: 'https://local.example/' }],
    other: [{ name: 'Local other', url: 'https://other.example/' }],
  }))
  writeFileSync(join(both, 'AccountBookmarks'), bookmarks({
    bookmark_bar: [{ name: 'Account', url: 'https://account.example/' }],
  }))
  assert.deepEqual(await urls(both), [
    ['Bookmarks bar', ['https://local.example/', 'https://account.example/']],
    ['Other bookmarks', ['https://other.example/']],
  ])

  // Neither store: an empty batch, as before.
  assert.deepEqual(await urls(temp(t)), [])
  await context.dispose()
})

test('bookmark export merges the local and account stores into one HTML tree', (t) => {
  const bookmarks = (links: Record<string, Array<{ name: string; url: string }>>) => JSON.stringify({
    version: 1,
    roots: Object.fromEntries(Object.entries(links).map(([root, children]) => [root, {
      type: 'folder',
      name: root === 'bookmark_bar' ? 'Bookmarks bar' : 'Other bookmarks',
      children: children.map((child) => ({ type: 'url', ...child })),
    }])),
  })

  const both = temp(t)
  writeFileSync(join(both, 'Bookmarks'), bookmarks({
    bookmark_bar: [{ name: 'Local', url: 'https://local.example/' }],
    other: [{ name: 'Local other', url: 'https://other.example/' }],
  }))
  writeFileSync(join(both, 'AccountBookmarks'), bookmarks({
    bookmark_bar: [{ name: 'Account', url: 'https://account.example/' }],
    other: [{ name: 'Account other', url: 'https://account-other.example/' }],
  }))
  const nodes = readChromiumBookmarkStores(both)
  assert.deepEqual(nodes.map((root) => [
    root.title,
    (root.children ?? []).map((child) => [child.title, child.url]),
  ]), [
    ['Bookmarks bar', [['Local', 'https://local.example/'], ['Account', 'https://account.example/']]],
    ['Other bookmarks', [
      ['Local other', 'https://other.example/'],
      ['Account other', 'https://account-other.example/'],
    ]],
  ])
  const exported = parseBookmarkFile(bookmarksHTML(nodes))
  const exportedUrls = exported.flatMap((root) => (root.children ?? []).map((child) => child.url))
  assert.deepEqual(exportedUrls, [
    'https://local.example/',
    'https://account.example/',
    'https://other.example/',
    'https://account-other.example/',
  ])

  // Signed-in profiles may have no local Bookmarks file at all.
  const accountOnly = temp(t)
  writeFileSync(join(accountOnly, 'AccountBookmarks'), bookmarks({
    bookmark_bar: [{ name: 'Account', url: 'https://account-only.example/' }],
  }))
  assert.deepEqual(readChromiumBookmarkStores(accountOnly).map((root) => root.title), ['Bookmarks bar'])
  assert.match(bookmarksHTML(readChromiumBookmarkStores(accountOnly)), /https:\/\/account-only\.example\//)

  assert.deepEqual(readChromiumBookmarkStores(temp(t)), [])
})
