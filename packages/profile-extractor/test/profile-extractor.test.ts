import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { createCipheriv, pbkdf2Sync } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import {
  classifyProfileExtractorWarning,
  discoverBrowserProfiles,
  extractBrowserProfiles,
  parseChromiumSessionBuffer,
  readChromiumLastTabsSnapshot,
  toRadiusDiscoveredBrowserImportProfile,
  toRadiusImportBrowserProfileInput,
} from '../src/index.ts'

type AnyBuffer = Buffer<ArrayBufferLike>

function encryptedChromiumFixtureValue(value: string, safeStoragePassword = 'fixture-safe-storage'): string {
  const secret = pbkdf2Sync(Buffer.from(safeStoragePassword), Buffer.from('saltysalt'), 1003, 16, 'sha1')
  const cipher = createCipheriv('aes-128-cbc', secret, Buffer.alloc(16, 0x20))
  return Buffer.concat([
    Buffer.from('v10'),
    cipher.update(Buffer.from(value, 'utf8')),
    cipher.final(),
  ]).toString('hex')
}

function binaryCookiesFixture(cookie: {
  host: string
  name: string
  path: string
  value: string
  flags?: number
  expiresAtSeconds?: number
  createdAtSeconds?: number
}): Buffer {
  const strings = [
    Buffer.from(`${cookie.host}\0`, 'utf8'),
    Buffer.from(`${cookie.name}\0`, 'utf8'),
    Buffer.from(`${cookie.path}\0`, 'utf8'),
    Buffer.from(`${cookie.value}\0`, 'utf8'),
  ]
  const headerSize = 56
  const offsets: number[] = []
  let cursor = headerSize
  for (const value of strings) {
    offsets.push(cursor)
    cursor += value.length
  }
  const cookieSize = cursor
  const cookieRecord = Buffer.alloc(cookieSize)
  cookieRecord.writeUInt32LE(cookieSize, 0)
  cookieRecord.writeUInt32LE(cookie.flags ?? 0, 8)
  cookieRecord.writeUInt32LE(offsets[0], 16)
  cookieRecord.writeUInt32LE(offsets[1], 20)
  cookieRecord.writeUInt32LE(offsets[2], 24)
  cookieRecord.writeUInt32LE(offsets[3], 28)
  cookieRecord.writeDoubleLE(cookie.expiresAtSeconds ?? 0, 40)
  cookieRecord.writeDoubleLE(cookie.createdAtSeconds ?? 0, 48)
  Buffer.concat(strings).copy(cookieRecord, headerSize)

  const pageHeader = Buffer.alloc(12)
  pageHeader.writeUInt32LE(0, 0)
  pageHeader.writeUInt32LE(1, 4)
  pageHeader.writeUInt32LE(12, 8)
  const page = Buffer.concat([pageHeader, cookieRecord])
  const fileHeader = Buffer.alloc(12)
  fileHeader.write('cook', 0, 'ascii')
  fileHeader.writeUInt32BE(1, 4)
  fileHeader.writeUInt32BE(page.length, 8)
  return Buffer.concat([fileHeader, page])
}

function int32(value: number): AnyBuffer {
  const buffer = Buffer.alloc(4)
  buffer.writeInt32LE(value)
  return buffer
}

function uint32(value: number): AnyBuffer {
  const buffer = Buffer.alloc(4)
  buffer.writeUInt32LE(value)
  return buffer
}

function uint64(value: bigint): AnyBuffer {
  const buffer = Buffer.alloc(8)
  buffer.writeBigUInt64LE(value)
  return buffer
}

function double(value: number): AnyBuffer {
  const buffer = Buffer.alloc(8)
  buffer.writeDoubleLE(value)
  return buffer
}

function alignPickleValue(value: AnyBuffer): AnyBuffer {
  const paddingLength = (4 - (value.length % 4)) % 4
  return paddingLength === 0 ? value : Buffer.concat([value, Buffer.alloc(paddingLength)])
}

function pickleString(value: string): AnyBuffer {
  const encoded = Buffer.from(value, 'utf8')
  return alignPickleValue(Buffer.concat([int32(encoded.length), encoded]))
}

function pickleString16(value: string): AnyBuffer {
  const encoded = Buffer.from(value, 'utf16le')
  return alignPickleValue(Buffer.concat([int32(value.length), encoded]))
}

function pickleBool(value: boolean): AnyBuffer {
  return int32(value ? 1 : 0)
}

function pickle(parts: AnyBuffer[]): AnyBuffer {
  const payload = Buffer.concat(parts)
  const header = Buffer.alloc(4)
  header.writeUInt32LE(payload.length)
  return Buffer.concat([header, payload])
}

function command(id: number, payload: AnyBuffer = Buffer.alloc(0)): AnyBuffer {
  const header = Buffer.alloc(3)
  header.writeUInt16LE(payload.length + 1, 0)
  header[2] = id
  return Buffer.concat([header, payload])
}

function session(commands: AnyBuffer[]): AnyBuffer {
  const header = Buffer.alloc(8)
  header.write('SNSS', 0, 'ascii')
  header.writeInt32LE(3, 4)
  return Buffer.concat([header, ...commands])
}

function idAndIndex(id: number, index: number): AnyBuffer {
  return Buffer.concat([int32(id), int32(index)])
}

function setTabWindow(windowId: number, tabId: number): AnyBuffer {
  return Buffer.concat([int32(windowId), int32(tabId)])
}

function updateTabNavigation(tabId: number, index: number, url: string, title: string): AnyBuffer {
  return pickle([
    int32(tabId),
    int32(index),
    pickleString(url),
    pickleString16(title),
    pickleString(''),
    int32(0),
  ])
}

function setPinnedState(tabId: number, pinned: boolean): AnyBuffer {
  const payload = Buffer.alloc(8)
  payload.writeInt32LE(tabId, 0)
  payload[4] = pinned ? 1 : 0
  return payload
}

function setTabGroup(tabId: number, high: bigint, low: bigint): AnyBuffer {
  const payload = Buffer.alloc(32)
  payload.writeInt32LE(tabId, 0)
  payload.writeBigUInt64LE(high, 8)
  payload.writeBigUInt64LE(low, 16)
  payload[24] = 1
  return payload
}

function setTabGroupMetadata(high: bigint, low: bigint, title: string, collapsed: boolean): AnyBuffer {
  return pickle([
    uint64(high),
    uint64(low),
    pickleString16(title),
    uint32(0),
    pickleBool(collapsed),
    pickleBool(false),
  ])
}

function setTabSplit(tabId: number, high: bigint, low: bigint): AnyBuffer {
  const payload = Buffer.alloc(32)
  payload.writeInt32LE(tabId, 0)
  payload.writeBigUInt64LE(high, 8)
  payload.writeBigUInt64LE(low, 16)
  payload.writeUInt32LE(1, 24)
  return payload
}

function setTabSplitMetadata(high: bigint, low: bigint, ratio: number, orientation: string): AnyBuffer {
  return pickle([
    uint64(high),
    uint64(low),
    double(ratio),
    pickleString(orientation),
  ])
}

test('Chromium SNSS parser extracts active tab, pinned tabs, and tab groups', () => {
  const groupHigh = 0x11n
  const groupLow = 0x22n
  const snapshot = parseChromiumSessionBuffer(session([
    command(0, setTabWindow(7, 101)),
    command(2, idAndIndex(101, 0)),
    command(6, updateTabNavigation(101, 0, 'https://pinned.example/', 'Pinned')),
    command(7, idAndIndex(101, 0)),
    command(12, setPinnedState(101, true)),
    command(0, setTabWindow(7, 202)),
    command(2, idAndIndex(202, 1)),
    command(6, updateTabNavigation(202, 0, 'https://grouped.example/', 'Grouped')),
    command(7, idAndIndex(202, 0)),
    command(25, setTabGroup(202, groupHigh, groupLow)),
    command(27, setTabGroupMetadata(groupHigh, groupLow, 'Research', true)),
    command(8, idAndIndex(7, 1)),
    command(20, int32(7)),
  ]))

  assert.equal(snapshot?.activeTabIndex, 1)
  assert.equal(snapshot?.tabs[0]?.pinned, true)
  assert.equal(snapshot?.tabs[1]?.groupId, 'chromium-11-22')
  assert.equal(snapshot?.groups[0]?.name, 'Research')
  assert.deepEqual(snapshot?.groups[0]?.tabIndexes, [1])
})

test('Chromium SNSS parser extracts Chrome split tab metadata', () => {
  const splitHigh = 0x33n
  const splitLow = 0x44n
  const snapshot = parseChromiumSessionBuffer(session([
    command(0, setTabWindow(7, 101)),
    command(2, idAndIndex(101, 0)),
    command(6, updateTabNavigation(101, 0, 'https://left.example/', 'Left')),
    command(7, idAndIndex(101, 0)),
    command(36, setTabSplit(101, splitHigh, splitLow)),
    command(0, setTabWindow(7, 202)),
    command(2, idAndIndex(202, 1)),
    command(6, updateTabNavigation(202, 0, 'https://right.example/', 'Right')),
    command(7, idAndIndex(202, 0)),
    command(36, setTabSplit(202, splitHigh, splitLow)),
    command(37, setTabSplitMetadata(splitHigh, splitLow, 0.35, 'Vertical')),
    command(8, idAndIndex(7, 0)),
    command(20, int32(7)),
  ]))

  assert.deepEqual(snapshot?.splits, [
    {
      id: 'chromium-33-44',
      axis: 'horizontal',
      tabIndexes: [0, 1],
      sizes: [0.35, 0.65],
      activeTabIndex: 0,
    },
  ])
})

test('extractBrowserProfiles discovers and extracts a Chrome fixture', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-extractor-home-'))
  const userDataPath = join(home, 'Library', 'Application Support', 'Google', 'Chrome')
  const profilePath = join(userDataPath, 'Default')
  mkdirSync(join(profilePath, 'Sessions'), { recursive: true })
  writeFileSync(join(userDataPath, 'Local State'), JSON.stringify({
    profile: {
      last_used: 'Default',
      info_cache: {
        Default: {
          name: 'Fixture',
          user_name: 'fixture@example.com',
        },
      },
    },
  }))
  writeFileSync(join(profilePath, 'Preferences'), JSON.stringify({
    browser: { show_home_button: true },
  }))
  writeFileSync(join(profilePath, 'Bookmarks'), JSON.stringify({
    roots: {
      bookmark_bar: {
        type: 'folder',
        name: 'Bookmarks Bar',
        children: [
          { type: 'url', name: 'Example', url: 'https://example.com/' },
          {
            type: 'folder',
            name: 'Folder',
            children: [{ type: 'url', name: 'Nested', url: 'https://nested.example/' }],
          },
        ],
      },
    },
  }))
  mkdirSync(join(profilePath, 'Network'), { recursive: true })
  writeFileSync(join(profilePath, 'Network', 'Cookies'), '')
  execFileSync('sqlite3', [join(profilePath, 'Login Data'), `
    CREATE TABLE logins (
      origin_url TEXT,
      signon_realm TEXT,
      username_value TEXT,
      password_value BLOB,
      blacklisted_by_user INTEGER
    );
    INSERT INTO logins VALUES ('https://password.example/', 'https://password.example/', 'fixture', X'010203', 0);
  `])
  execFileSync('sqlite3', [join(profilePath, 'Web Data'), `
    CREATE TABLE autofill (name TEXT, value TEXT);
    CREATE TABLE addresses (guid TEXT);
    CREATE TABLE credit_cards (guid TEXT);
    CREATE TABLE masked_credit_cards (id TEXT);
    CREATE TABLE plus_addresses (facet TEXT);
    INSERT INTO autofill VALUES ('email', 'fixture@example.com');
    INSERT INTO addresses VALUES ('address-1');
  `])
  execFileSync('sqlite3', [join(profilePath, 'Favicons'), `
    CREATE TABLE favicons (
      id INTEGER PRIMARY KEY,
      url TEXT,
      icon_type INTEGER
    );
    CREATE TABLE icon_mapping (
      id INTEGER PRIMARY KEY,
      page_url TEXT,
      icon_id INTEGER
    );
    CREATE TABLE favicon_bitmaps (
      id INTEGER PRIMARY KEY,
      icon_id INTEGER,
      last_updated INTEGER,
      image_data BLOB,
      width INTEGER,
      height INTEGER,
      last_requested INTEGER
    );
    INSERT INTO favicons VALUES (1, 'https://history.example/favicon.ico', 1);
    INSERT INTO icon_mapping VALUES (1, 'https://history.example/', 1);
    INSERT INTO favicon_bitmaps VALUES (1, 1, 13344473600000000, X'89504E47', 16, 16, 13344473600000000);
  `])
  execFileSync('sqlite3', [join(profilePath, 'History'), `
    CREATE TABLE urls (
      id INTEGER PRIMARY KEY,
      url TEXT,
      title TEXT,
      visit_count INTEGER,
      typed_count INTEGER,
      last_visit_time INTEGER,
      hidden INTEGER
    );
    CREATE TABLE visits (
      id INTEGER PRIMARY KEY,
      url INTEGER,
      visit_time INTEGER,
      from_visit INTEGER,
      transition INTEGER,
      visit_duration INTEGER
    );
    CREATE TABLE downloads (
      id INTEGER PRIMARY KEY,
      current_path TEXT,
      target_path TEXT,
      start_time INTEGER,
      received_bytes INTEGER,
      total_bytes INTEGER,
      state INTEGER,
      danger_type INTEGER,
      interrupt_reason INTEGER,
      end_time INTEGER,
      opened INTEGER,
      referrer TEXT,
      site_url TEXT,
      tab_url TEXT,
      tab_referrer_url TEXT,
      mime_type TEXT,
      original_mime_type TEXT
    );
    CREATE TABLE downloads_url_chains (
      id INTEGER,
      chain_index INTEGER,
      url TEXT
    );
    INSERT INTO urls VALUES (1, 'https://history.example/', 'History', 2, 1, 13344473600000000, 0);
    INSERT INTO visits VALUES (10, 1, 13344473600000000, 0, 805306368, 1000000);
    INSERT INTO downloads VALUES (
      20,
      '/tmp/current.dmg',
      '/Users/test/Downloads/fixture.dmg',
      13344473610000000,
      1024,
      2048,
      1,
      0,
      0,
      13344473620000000,
      1,
      'https://referrer.example/',
      'https://site.example/',
      'https://tab.example/',
      'https://tab-referrer.example/',
      'application/octet-stream',
      'application/x-apple-diskimage'
    );
    INSERT INTO downloads_url_chains VALUES (20, 0, 'https://download.example/fixture.dmg');
  `])
  mkdirSync(join(profilePath, 'IndexedDB', 'https_history.example_0.indexeddb.leveldb'), { recursive: true })
  writeFileSync(join(profilePath, 'IndexedDB', 'https_history.example_0.indexeddb.leveldb', '000003.log'), 'leveldb')
  mkdirSync(join(profilePath, 'Local Storage', 'leveldb'), { recursive: true })
  writeFileSync(join(profilePath, 'Local Storage', 'leveldb', '000004.log'), 'local')
  writeFileSync(join(profilePath, 'Sessions', 'Session_10'), session([
    command(0, setTabWindow(1, 10)),
    command(2, idAndIndex(10, 0)),
    command(6, updateTabNavigation(10, 0, 'https://tabs.example/', 'Tab')),
    command(7, idAndIndex(10, 0)),
    command(8, idAndIndex(1, 0)),
    command(20, int32(1)),
  ]))

  const discovery = discoverBrowserProfiles({ homeDir: home, browsers: ['chrome'] })
  assert.equal(discovery.profiles.length, 1)
  assert.equal(discovery.profiles[0]?.profileName, 'Fixture')
  assert.equal(discovery.profiles[0]?.availability.find((entry) => entry.surface === 'cookies')?.available, true)
  assert.equal(discovery.profiles[0]?.availability.find((entry) => entry.surface === 'cookies')?.requiresUserConsent, true)
  assert.equal(discovery.profiles[0]?.availability.find((entry) => entry.surface === 'passwords')?.available, true)
  assert.equal(discovery.profiles[0]?.availability.find((entry) => entry.surface === 'passwords')?.requiresUserConsent, true)
  assert.equal(discovery.profiles[0]?.availability.find((entry) => entry.surface === 'autofill')?.available, true)
  assert.equal(discovery.profiles[0]?.availability.find((entry) => entry.surface === 'favicons')?.available, true)
  assert.equal(discovery.profiles[0]?.availability.find((entry) => entry.surface === 'siteStorage')?.available, true)

  const extraction = extractBrowserProfiles({ homeDir: home, browsers: ['chrome'] })
  const profile = extraction.profiles[0]
  assert.equal(profile?.tabs?.tabs[0]?.url, 'https://tabs.example/')
  assert.equal(profile?.bookmarks.length, 1)
  assert.equal(profile?.bookmarkFolders.some((folder) => folder.title === 'Folder'), true)
  assert.equal(profile?.preferences?.browser && typeof profile.preferences.browser === 'object', true)
  assert.equal(profile?.history?.count, 1)
  assert.equal(profile?.history?.entries?.[0]?.url, 'https://history.example/')
  assert.equal(profile?.history?.entries?.[0]?.visits?.[0]?.visitTime, 1700000000000)
  assert.equal(profile?.downloadHistory?.count, 1)
  assert.equal(profile?.downloadHistory?.entries?.[0]?.targetPath, '/Users/test/Downloads/fixture.dmg')
  assert.deepEqual(profile?.downloadHistory?.entries?.[0]?.urlChain, ['https://download.example/fixture.dmg'])
  assert.equal(profile?.favicons?.count, 1)
  assert.equal(profile?.favicons?.entries?.[0]?.pageUrl, 'https://history.example/')
  assert.equal(profile?.favicons?.entries?.[0]?.bitmaps[0]?.imageDataBase64, 'iVBORw==')
  assert.ok((profile?.siteStorage?.count ?? 0) >= 2)
  assert.equal(profile?.siteStorage?.entries.some((entry) => entry.type === 'indexedDB' && entry.originKey === 'https_history.example'), true)
  assert.deepEqual(profile?.autofill, {
    formEntryCount: 1,
    addressCount: 1,
    creditCardCount: 0,
    maskedCreditCardCount: 0,
    plusAddressCount: 0,
  })
})

test('extractBrowserProfiles extracts selected Chromium cookies, passwords, and credit cards', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-extractor-secrets-home-'))
  const binDir = join(home, 'bin')
  const userDataPath = join(home, 'Library', 'Application Support', 'Google', 'Chrome')
  const profilePath = join(userDataPath, 'Default')
  mkdirSync(join(profilePath, 'Network'), { recursive: true })
  mkdirSync(binDir, { recursive: true })
  writeFileSync(join(binDir, 'security'), '#!/bin/sh\nprintf "%s\\n" "fixture-safe-storage"\n')
  chmodSync(join(binDir, 'security'), 0o755)
  writeFileSync(join(userDataPath, 'Local State'), JSON.stringify({ profile: { info_cache: { Default: { name: 'Secrets' } } } }))
  writeFileSync(join(profilePath, 'Preferences'), '{}')

  const cookieHex = encryptedChromiumFixtureValue('cookie-secret')
  const passwordHex = encryptedChromiumFixtureValue('password-secret')
  const cardHex = encryptedChromiumFixtureValue('4111111111111111')
  execFileSync('sqlite3', [join(profilePath, 'Network', 'Cookies'), `
    CREATE TABLE cookies (
      host_key TEXT,
      path TEXT,
      name TEXT,
      value TEXT,
      encrypted_value BLOB,
      is_secure INTEGER,
      is_httponly INTEGER,
      has_expires INTEGER,
      is_persistent INTEGER,
      samesite INTEGER,
      priority INTEGER,
      top_frame_site_key TEXT,
      partition_key TEXT,
      has_cross_site_ancestor INTEGER,
      expires_utc INTEGER,
      creation_utc INTEGER,
      last_access_utc INTEGER
    );
    INSERT INTO cookies VALUES (
      '.example.com',
      '/',
      'session',
      '',
      X'${cookieHex}',
      1,
      1,
      1,
      1,
      0,
      1,
      'https://frame.example',
      '',
      0,
      13344473600000000,
      13344473500000000,
      13344473550000000
    );
  `])
  execFileSync('sqlite3', [join(profilePath, 'Login Data'), `
    CREATE TABLE logins (
      origin_url TEXT,
      action_url TEXT,
      signon_realm TEXT,
      username_value TEXT,
      password_value BLOB,
      blacklisted_by_user INTEGER,
      date_created INTEGER,
      date_last_used INTEGER,
      times_used INTEGER
    );
    INSERT INTO logins VALUES (
      'https://login.example/',
      'https://login.example/session',
      'https://login.example/',
      'fixture-user',
      X'${passwordHex}',
      0,
      13344473600000000,
      13344473700000000,
      3
    );
  `])
  execFileSync('sqlite3', [join(profilePath, 'Web Data'), `
    CREATE TABLE credit_cards (
      guid TEXT,
      name_on_card TEXT,
      card_number_encrypted BLOB,
      expiration_month INTEGER,
      expiration_year INTEGER,
      nickname TEXT,
      billing_address_id TEXT,
      use_count INTEGER,
      use_date INTEGER,
      date_modified INTEGER
    );
    INSERT INTO credit_cards VALUES (
      'card-guid',
      'Fixture User',
      X'${cardHex}',
      12,
      2030,
      'Personal',
      'billing-guid',
      4,
      1700000000,
      1700000100
    );
  `])

  const originalPath = process.env.PATH
  process.env.PATH = `${binDir}:${originalPath ?? ''}`
  try {
    const extraction = extractBrowserProfiles({
      homeDir: home,
      browsers: ['chrome'],
      includeCookies: true,
      includePasswords: true,
      includeCreditCards: true,
      allowKeychainAccess: true,
      includeBookmarks: false,
      includeHistory: false,
      includeDownloadHistory: false,
      includeAutofill: false,
      includeFavicons: false,
      includeSiteStorage: false,
    })
    const profile = extraction.profiles[0]
    assert.equal(profile?.cookies?.entries[0]?.value, 'cookie-secret')
    assert.equal(profile?.cookies?.entries[0]?.host, '.example.com')
    assert.equal(profile?.cookies?.entries[0]?.sameSite, 0)
    assert.deepEqual(profile?.cookies?.entries[0]?.partitionKey, {
      topLevelSite: 'https://frame.example',
      hasCrossSiteAncestor: false,
    })
    assert.equal(profile?.passwords?.entries[0]?.username, 'fixture-user')
    assert.equal(profile?.passwords?.entries[0]?.password, 'password-secret')
    assert.equal(profile?.creditCards?.entries[0]?.nameOnCard, 'Fixture User')
    assert.equal(profile?.creditCards?.entries[0]?.cardNumber, '4111111111111111')
    assert.equal(profile?.creditCards?.entries[0]?.expirationMonth, 12)
    assert.equal(profile?.warnings.length, 0)
  } finally {
    process.env.PATH = originalPath
  }
})

test('Chromium SNSS parser accepts tab-restore command ids', () => {
  const snapshot = parseChromiumSessionBuffer(session([
    command(4, Buffer.concat([idAndIndex(10, 0), uint64(0n)])),
    command(5, Buffer.from([1])),
    command(1, updateTabNavigation(10, 0, 'https://restore.example/', 'Restore Tab')),
  ]))

  assert.equal(snapshot?.tabs[0]?.url, 'https://restore.example/')
  assert.equal(snapshot?.tabs[0]?.pinned, true)
  assert.equal(snapshot?.activeTabIndex, 0)
})

test('extractBrowserProfiles does not treat modern Chromium Tabs files as active tabs', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-extractor-chromium-tabs-home-'))
  const userDataPath = join(home, 'Library', 'Application Support', 'Google', 'Chrome')
  const profilePath = join(userDataPath, 'Default')
  mkdirSync(join(profilePath, 'Sessions'), { recursive: true })
  writeFileSync(join(userDataPath, 'Local State'), JSON.stringify({
    profile: {
      last_used: 'Default',
      info_cache: { Default: { name: 'Split Session' } },
    },
  }))
  writeFileSync(join(profilePath, 'Sessions', 'Session_20'), session([
    command(0, setTabWindow(1, 10)),
    command(2, idAndIndex(10, 0)),
    command(6, updateTabNavigation(10, 0, 'chrome://newtab/', 'New Tab')),
    command(7, idAndIndex(10, 0)),
    command(8, idAndIndex(1, 0)),
    command(20, int32(1)),
  ]))
  writeFileSync(join(profilePath, 'Sessions', 'Tabs_20'), session([
    command(4, Buffer.concat([idAndIndex(11, 0), uint64(0n)])),
    command(1, updateTabNavigation(10, 0, 'https://split.example/', 'Split Tab')),
  ]))

  const extraction = extractBrowserProfiles({ homeDir: home, browsers: ['chrome'] })
  const profile = extraction.profiles[0]
  assert.equal(profile?.tabs, null)
  assert.equal(readChromiumLastTabsSnapshot(profilePath), null)
})

test('extractBrowserProfiles does not require browsers to be open for live-tab overlay', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-extractor-closed-browser-home-'))
  const userDataPath = join(home, 'Library', 'Application Support', 'Google', 'Chrome')
  const profilePath = join(userDataPath, 'Default')
  mkdirSync(profilePath, { recursive: true })
  writeFileSync(join(userDataPath, 'Local State'), JSON.stringify({
    profile: {
      last_used: 'Default',
      info_cache: { Default: { name: 'Closed Browser' } },
    },
  }))
  writeFileSync(join(profilePath, 'Preferences'), JSON.stringify({}))

  const extraction = extractBrowserProfiles({
    homeDir: home,
    browsers: ['chrome'],
    includeLiveTabs: true,
    includeBookmarks: false,
    includeHistory: false,
    includeDownloadHistory: false,
    includeAutofill: false,
    includeFavicons: false,
    includeSiteStorage: false,
    osascriptTimeoutMs: 250,
  })
  const profile = extraction.profiles[0]

  assert.equal(extraction.profiles.length, 1)
  assert.deepEqual(profile?.liveWindows, [])
  assert.equal(profile?.warnings.some((entry) => entry.code === 'browser_not_running'), false)
  assert.equal(profile?.warnings.some((entry) => entry.code === 'live_tabs_empty'), false)
})

test('discoverBrowserProfiles preserves Arc split rows and duplicate sidebar URLs', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-extractor-arc-splits-home-'))
  const arcRoot = join(home, 'Library', 'Application Support', 'Arc')
  const userDataPath = join(arcRoot, 'User Data')
  const profilePath = join(userDataPath, 'Default')
  mkdirSync(profilePath, { recursive: true })
  writeFileSync(join(userDataPath, 'Local State'), JSON.stringify({
    profile: {
      last_used: 'Default',
      info_cache: {
        Default: { name: 'Quentin' },
      },
    },
  }))
  writeFileSync(join(arcRoot, 'StorableSidebar.json'), JSON.stringify({
    sidebar: {
      containers: {
        main: {
          spaces: {
            workspace: {
              id: 'workspace-1',
              title: 'Quentin',
              profile: { default: true },
              containerIDs: ['pinned', 'pinned-root'],
            },
          },
          items: {
            'pinned-root': {
              id: 'pinned-root',
              data: { list: {} },
              childrenIds: ['arc-basics'],
            },
            'arc-basics': {
              id: 'arc-basics',
              title: 'Arc Basics',
              data: { list: {} },
              childrenIds: [
                'split-top',
                'getting-started',
                'import-logins',
                'browser-duplicate',
                'split-bottom',
              ],
            },
            'split-top': {
              id: 'split-top',
              data: {
                splitView: {
                  layoutOrientation: 'horizontal',
                  focusItemID: 'browser-youtube',
                  itemWidthFactors: ['browser-youtube', 0.5, 'try-arc', 0.25],
                },
              },
              childrenIds: ['try-arc', 'browser-youtube', 'arc-resources'],
            },
            'try-arc': {
              id: 'try-arc',
              title: 'Try Arc Max',
              data: {
                tab: {
                  savedURL: 'https://arc.net/max/tutorial',
                  savedTitle: 'Try Arc Max',
                },
              },
            },
            'browser-youtube': {
              id: 'browser-youtube',
              title: 'The Browser Company',
              data: {
                tab: {
                  savedURL: 'https://www.youtube.com/@TheBrowserCompany/videos',
                  savedTitle: 'The Browser Company - YouTube',
                },
              },
            },
            'arc-resources': {
              id: 'arc-resources',
              title: 'Arc Resources',
              data: {
                tab: {
                  savedURL: 'https://resources.arc.net/',
                  savedTitle: 'Arc Resources',
                },
              },
            },
            'getting-started': {
              id: 'getting-started',
              title: 'Getting Started',
              data: {},
            },
            'import-logins': {
              id: 'import-logins',
              title: 'Import Logins & Bookmarks',
              data: {
                tab: {
                  savedURL: 'https://resources.arc.net/hc/en-us/articles/import-bookmarks',
                  savedTitle: 'Import Logins & Bookmarks',
                },
              },
            },
            'browser-duplicate': {
              id: 'browser-duplicate',
              title: 'The Browser Company',
              data: {
                tab: {
                  savedURL: 'https://www.youtube.com/@TheBrowserCompany/videos',
                  savedTitle: 'The Browser Company',
                },
              },
            },
            'split-bottom': {
              id: 'split-bottom',
              data: {
                splitView: {
                  layoutOrientation: 'horizontal',
                  itemWidthFactors: ['keeping-tabs', 0.5],
                },
              },
              childrenIds: ['keeping-tabs', 'arc-twitter'],
            },
            'keeping-tabs': {
              id: 'keeping-tabs',
              title: 'Keeping Tabs',
              data: {
                tab: {
                  savedURL: 'https://browsercompany.substack.com/archive',
                  savedTitle: 'Keeping Tabs',
                },
              },
            },
            'arc-twitter': {
              id: 'arc-twitter',
              title: 'Arc',
              data: {
                tab: {
                  savedURL: 'https://twitter.com/arcinternet',
                  savedTitle: 'Arc',
                },
              },
            },
          },
        },
      },
    },
  }))

  const discovery = discoverBrowserProfiles({ homeDir: home, browsers: ['arc'] })
  const profile = discovery.profiles.find((entry) => entry.workspaceId === 'workspace-1')
  const snapshot = profile?.pendingTabsSnapshot

  assert.equal(profile?.browser, 'arc')
  assert.equal(snapshot?.tabs.length, 7)
  assert.deepEqual(snapshot?.tabs.map((tab) => tab.sourceId), [
    'try-arc',
    'browser-youtube',
    'arc-resources',
    'import-logins',
    'browser-duplicate',
    'keeping-tabs',
    'arc-twitter',
  ])
  assert.deepEqual(snapshot?.groups[0]?.tabIndexes, [0, 1, 2, 3, 4, 5, 6])
  assert.equal(snapshot?.tabs[1]?.url, snapshot?.tabs[4]?.url)
  assert.deepEqual(snapshot?.splits, [
    {
      id: 'split-top',
      axis: 'horizontal',
      tabIndexes: [0, 1, 2],
      sizes: [0.25, 0.5, 0.25],
      activeTabIndex: 1,
    },
    {
      id: 'split-bottom',
      axis: 'horizontal',
      tabIndexes: [5, 6],
      sizes: [0.5, 0.5],
    },
  ])
})

test('Radius compatibility helpers preserve selected profile inputs and filter unsupported surfaces', () => {
  const pendingTabsSnapshot = {
    version: 1 as const,
    tabs: [{ url: 'https://radius.example/', title: 'Radius', pinned: true }],
    groups: [],
    activeTabIndex: 0,
  }
  const candidate = {
    id: 'arc:/profile:workspace-1',
    browser: 'arc' as const,
    browserName: 'Arc',
    profileName: 'Quentin',
    profileDetail: 'dev@example.com',
    profilePath: '/Users/test/Library/Application Support/Arc/User Data/Default',
    userDataPath: '/Users/test/Library/Application Support/Arc/User Data',
    workspaceId: 'workspace-1',
    workspaceName: 'Work',
    isWorkspaceProfile: true,
    pendingTabsSnapshot,
    supportedSurfaces: ['tabs', 'tabGroups', 'bookmarks', 'cookies', 'passwords', 'folders', 'liveTabs', 'diaPinnedTabs'] as const,
    availability: [
      { surface: 'tabs' as const, available: true },
      { surface: 'cookies' as const, available: true, requiresUserConsent: true },
      { surface: 'passwords' as const, available: true, requiresUserConsent: true },
      { surface: 'folders' as const, available: true },
      { surface: 'liveTabs' as const, available: true, requiresUserConsent: true },
    ],
    warnings: [{ code: 'note', message: 'Non-fatal note' }],
  }

  const radiusProfile = toRadiusDiscoveredBrowserImportProfile(candidate)
  assert.deepEqual(radiusProfile.supportedSurfaces, ['tabs', 'tabGroups', 'bookmarks', 'cookies', 'passwords'])
  assert.deepEqual(radiusProfile.availability.map((entry) => entry.surface), ['tabs', 'cookies', 'passwords'])
  assert.equal(radiusProfile.availability.find((entry) => entry.surface === 'cookies')?.requiresUserConsent, true)
  assert.equal(radiusProfile.pendingImportedTabsSnapshot, pendingTabsSnapshot)
  assert.deepEqual(radiusProfile.warnings, ['note: Non-fatal note'])

  const radiusInput = toRadiusImportBrowserProfileInput(candidate, { tabs: true, bookmarks: true })
  assert.deepEqual(radiusInput, {
    sourceBrowser: 'arc',
    sourceProfilePath: candidate.profilePath,
    sourceUserDataPath: candidate.userDataPath,
    sourceProfileName: 'Quentin',
    sourceWorkspaceId: 'workspace-1',
    sourceWorkspaceName: 'Work',
    importOptions: { tabs: true, bookmarks: true },
    pendingImportedTabsSnapshot: pendingTabsSnapshot,
  })

  const safariInput = toRadiusImportBrowserProfileInput({
    ...candidate,
    id: 'safari:/Users/test/Library/Safari',
    browser: 'safari',
    browserName: 'Safari',
    profileName: 'Default',
    profilePath: '/Users/test/Library/Safari',
    userDataPath: undefined,
    workspaceId: undefined,
    workspaceName: undefined,
    isWorkspaceProfile: false,
    pendingTabsSnapshot: undefined,
  }, {
    safariArchivePath: '/Users/test/Downloads/Safari Export.zip',
    importOptions: { bookmarks: true, history: true },
  })
  assert.equal(safariInput.sourceProfilePath, '/Users/test/Downloads/Safari Export.zip')
  assert.deepEqual(safariInput.importOptions, { bookmarks: true, history: true })
})

test('discoverBrowserProfiles does not attach empty Dia pending tab snapshots', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-extractor-dia-empty-home-'))
  const userDataPath = join(home, 'Library', 'Application Support', 'Dia', 'User Data')
  const profilePath = join(userDataPath, 'Default')
  mkdirSync(profilePath, { recursive: true })
  writeFileSync(join(userDataPath, 'Local State'), JSON.stringify({
    profile: {
      last_used: 'Default',
      info_cache: {
        Default: { name: 'Empty Dia' },
      },
    },
  }))

  const discovery = discoverBrowserProfiles({ homeDir: home, browsers: ['dia'] })
  assert.equal(discovery.profiles.length, 1)
  assert.equal(discovery.profiles[0]?.pendingTabsSnapshot, undefined)
  assert.equal(discovery.profiles[0]?.supportedSurfaces.includes('tabs'), false)
})

test('discoverBrowserProfiles advertises Dia encrypted tab groups without reading Keychain data', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-extractor-dia-groups-home-'))
  const userDataPath = join(home, 'Library', 'Application Support', 'Dia', 'User Data')
  const profilePath = join(userDataPath, 'Default')
  mkdirSync(profilePath, { recursive: true })
  writeFileSync(join(userDataPath, 'Local State'), JSON.stringify({
    profile: {
      last_used: 'Default',
      info_cache: {
        Default: { name: 'Dia Groups' },
      },
    },
  }))
  writeFileSync(join(profilePath, 'tabs.db'), '')

  const discovery = discoverBrowserProfiles({ homeDir: home, browsers: ['dia'] })
  const profile = discovery.profiles[0]
  const tabGroups = profile?.availability.find((entry) => entry.surface === 'tabGroups')

  assert.equal(discovery.profiles.length, 1)
  assert.equal(profile?.pendingTabsSnapshot, undefined)
  assert.equal(profile?.supportedSurfaces.includes('tabGroups'), true)
  assert.equal(tabGroups?.available, true)
  assert.equal(tabGroups?.requiresUserConsent, true)
  assert.match(tabGroups?.warning ?? '', /Dia encrypted tab groups/)
})

test('extractBrowserProfiles reads Safari LastSession titles, active tab, and pinned state', { skip: process.platform !== 'darwin' }, () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-extractor-safari-session-'))
  try {
    const safariPath = join(home, 'Library', 'Safari')
    mkdirSync(safariPath, { recursive: true })
    writeFileSync(join(safariPath, 'LastSession.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>SessionWindows</key><array><dict>
<key>SelectedTabIndex</key><integer>1</integer>
<key>TabStates</key><array>
<dict><key>TabURL</key><string>https://apple.example/</string><key>TITLE</key><string>Apple</string></dict>
<dict><key>TabURL</key><string>https://news.example/</string><key>TITLE</key><string>News Today</string><key>TabIsPinned</key><true/></dict>
<dict><key>TabURL</key><string>favorites://</string><key>TITLE</key><string>Favorites</string></dict>
</array>
</dict></array></dict></plist>`)

    const extraction = extractBrowserProfiles({ homeDir: home, browsers: ['safari'] })
    const snapshot = extraction.profiles[0]?.tabs
    assert.ok(snapshot)
    assert.deepEqual(snapshot.tabs.map((tab) => ({
      url: tab.url,
      title: tab.title,
      pinned: tab.pinned,
      active: tab.active,
    })), [
      { url: 'https://apple.example/', title: 'Apple', pinned: undefined, active: undefined },
      { url: 'https://news.example/', title: 'News Today', pinned: true, active: true },
    ])
    assert.equal(snapshot.activeTabIndex, 1)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('extractBrowserProfiles reads Safari BrowserState.db tabs and groups when available', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-extractor-safari-home-'))
  const safariPath = join(home, 'Library', 'Safari')
  mkdirSync(safariPath, { recursive: true })
  const dbPath = join(safariPath, 'BrowserState.db')
  execFileSync('sqlite3', [dbPath, `
    CREATE TABLE tabs (
      id TEXT,
      url TEXT,
      title TEXT,
      tab_group_uuid TEXT,
      display_order INTEGER
    );
    INSERT INTO tabs VALUES ('tab-1', 'https://safari.example/', 'Safari Tab', 'group-1', 1);
    INSERT INTO tabs VALUES ('tab-2', 'https://grouped.example/', 'Grouped Tab', 'group-1', 2);
  `])

  const extraction = extractBrowserProfiles({
    homeDir: home,
    browsers: ['safari'],
    includeBookmarks: false,
    includeHistory: false,
    includePreferences: false,
  })
  const profile = extraction.profiles[0]

  assert.equal(profile?.browser, 'safari')
  assert.deepEqual(profile?.tabs?.tabs.map((tab) => ({
    url: tab.url,
    title: tab.title,
    groupId: tab.groupId,
  })), [
    { url: 'https://safari.example/', title: 'Safari Tab', groupId: 'safari-group-1' },
    { url: 'https://grouped.example/', title: 'Grouped Tab', groupId: 'safari-group-1' },
  ])
  assert.equal(profile?.tabs?.groups.length, 1)
  assert.deepEqual(profile?.tabs?.groups[0]?.tabIndexes, [0, 1])
})

test('extractBrowserProfiles reads Safari CloudTabs.db as a final tab fallback', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-extractor-safari-cloud-home-'))
  const safariPath = join(home, 'Library', 'Safari')
  mkdirSync(safariPath, { recursive: true })
  const dbPath = join(safariPath, 'CloudTabs.db')
  execFileSync('sqlite3', [dbPath, `
    CREATE TABLE cloud_tabs (
      id TEXT,
      url TEXT,
      title TEXT,
      device_uuid TEXT,
      last_viewed_time INTEGER
    );
    INSERT INTO cloud_tabs VALUES ('tab-1', 'https://icloud.example/', 'iCloud Tab', 'device-1', 20);
    INSERT INTO cloud_tabs VALUES ('tab-2', 'https://device.example/', 'Device Tab', 'device-1', 10);
  `])

  const extraction = extractBrowserProfiles({
    homeDir: home,
    browsers: ['safari'],
    includeBookmarks: false,
    includeHistory: false,
    includePreferences: false,
  })
  const profile = extraction.profiles[0]

  assert.equal(profile?.browser, 'safari')
  assert.deepEqual(profile?.tabs?.tabs.map((tab) => ({
    url: tab.url,
    title: tab.title,
    groupId: tab.groupId,
  })), [
    { url: 'https://device.example/', title: 'Device Tab', groupId: 'safari-device-1' },
    { url: 'https://icloud.example/', title: 'iCloud Tab', groupId: 'safari-device-1' },
  ])
  assert.equal(profile?.tabs?.groups[0]?.name, 'iCloud Tabs Group 1')
})

test('extractBrowserProfiles reads Safari History.db entries and visits when available', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-extractor-safari-history-home-'))
  const safariPath = join(home, 'Library', 'Safari')
  mkdirSync(safariPath, { recursive: true })
  const dbPath = join(safariPath, 'History.db')
  execFileSync('sqlite3', [dbPath, `
    CREATE TABLE history_items (
      id INTEGER PRIMARY KEY,
      url TEXT,
      title TEXT,
      visit_count INTEGER
    );
    CREATE TABLE history_visits (
      id INTEGER PRIMARY KEY,
      history_item INTEGER,
      title TEXT,
      visit_time REAL,
      load_successful INTEGER,
      origin INTEGER,
      attributes INTEGER
    );
    INSERT INTO history_items VALUES (1, 'https://safari-history.example/', 'Safari History', 3);
    INSERT INTO history_visits VALUES (2, 1, 'Visited Safari History', 721692800, 1, 0, 0);
  `])

  const extraction = extractBrowserProfiles({
    homeDir: home,
    browsers: ['safari'],
    includeBookmarks: false,
    includePreferences: false,
  })
  const profile = extraction.profiles[0]

  assert.equal(profile?.history?.count, 1)
  assert.equal(profile?.history?.entries?.[0]?.url, 'https://safari-history.example/')
  assert.equal(profile?.history?.entries?.[0]?.title, 'Visited Safari History')
  assert.equal(profile?.history?.entries?.[0]?.lastVisitTime, 1700000000000)
  assert.equal(profile?.history?.entries?.[0]?.visits?.[0]?.visitTime, 1700000000000)
})

// Runs the real /usr/bin/plutil, which only exists on macOS.
test('extractBrowserProfiles reads Safari Bookmarks.plist through XML fallback when data blobs block JSON', { skip: process.platform !== 'darwin' }, () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-extractor-safari-bookmarks-home-'))
  const safariPath = join(home, 'Library', 'Safari')
  mkdirSync(safariPath, { recursive: true })
  writeFileSync(join(safariPath, 'Bookmarks.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Children</key>
  <array>
    <dict>
      <key>Title</key>
      <string>Bookmarks Bar</string>
      <key>WebBookmarkType</key>
      <string>WebBookmarkTypeList</string>
      <key>Children</key>
      <array>
        <dict>
          <key>Title</key>
          <string>Apple</string>
          <key>URLString</key>
          <string>https://www.apple.com/</string>
          <key>Sync</key>
          <dict>
            <key>Data</key>
            <data>AAECAwQ=</data>
            <key>EmptyArray</key>
            <array/>
          </dict>
          <key>WebBookmarkType</key>
          <string>WebBookmarkTypeLeaf</string>
        </dict>
      </array>
    </dict>
  </array>
</dict>
</plist>
`)

  const extraction = extractBrowserProfiles({
    homeDir: home,
    browsers: ['safari'],
    includeHistory: false,
    includePreferences: false,
  })
  const profile = extraction.profiles[0]

  assert.equal(profile?.bookmarks.length, 1)
  assert.equal(profile?.bookmarks[0]?.type, 'folder')
  assert.equal(profile?.bookmarkFolders.some((folder) => folder.title === 'Bookmarks Bar'), true)
})

test('extractBrowserProfiles reads Safari favicon records and site-storage inventory when available', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-extractor-safari-favicons-home-'))
  const safariPath = join(home, 'Library', 'Safari')
  mkdirSync(join(safariPath, 'Favicon Cache'), { recursive: true })
  const faviconsPath = join(safariPath, 'Favicon Cache', 'favicons.db')
  execFileSync('sqlite3', [faviconsPath, `
    CREATE TABLE page_url (
      url TEXT,
      icon_info_uuid TEXT
    );
    CREATE TABLE icon_info (
      uuid TEXT,
      url TEXT
    );
    CREATE TABLE icon_data (
      uuid TEXT,
      timestamp REAL,
      data BLOB,
      width INTEGER,
      height INTEGER,
      mime_type TEXT
    );
    INSERT INTO page_url VALUES ('https://safari-icon.example/', 'icon-1');
    INSERT INTO icon_info VALUES ('icon-1', 'https://safari-icon.example/favicon.ico');
    INSERT INTO icon_data VALUES ('icon-1', 721692800, X'00010203', 32, 32, 'image/png');
  `])
  mkdirSync(join(safariPath, 'LocalStorage', 'https_safari-icon.example_0'), { recursive: true })
  writeFileSync(join(safariPath, 'LocalStorage', 'https_safari-icon.example_0', 'localstorage.sqlite3'), 'storage')

  const extraction = extractBrowserProfiles({
    homeDir: home,
    browsers: ['safari'],
    includeBookmarks: false,
    includeHistory: false,
    includePreferences: false,
  })
  const profile = extraction.profiles[0]

  assert.equal(profile?.favicons?.count, 1)
  assert.equal(profile?.favicons?.entries?.[0]?.pageUrl, 'https://safari-icon.example/')
  assert.equal(profile?.favicons?.entries?.[0]?.bitmaps[0]?.mimeType, 'image/png')
  assert.equal(profile?.favicons?.entries?.[0]?.bitmaps[0]?.imageDataBase64, 'AAECAw==')
  assert.equal(profile?.siteStorage?.entries.some((entry) => entry.type === 'localStorage' && entry.originKey === 'https_safari-icon.example'), true)
})

test('extractBrowserProfiles reads Safari binarycookies when cookie extraction is requested', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-extractor-safari-cookies-home-'))
  const cookiePath = join(home, 'Library', 'Containers', 'com.apple.Safari', 'Data', 'Library', 'Cookies', 'Cookies.binarycookies')
  mkdirSync(join(home, 'Library', 'Safari'), { recursive: true })
  mkdirSync(resolve(cookiePath, '..'), { recursive: true })
  writeFileSync(cookiePath, binaryCookiesFixture({
    host: '.safari-cookie.example',
    name: 'session',
    path: '/',
    value: 'safari-cookie-secret',
    flags: 0x05,
    expiresAtSeconds: 7200,
    createdAtSeconds: 3600,
  }))

  const extraction = extractBrowserProfiles({
    homeDir: home,
    browsers: ['safari'],
    includeCookies: true,
    includeBookmarks: false,
    includeHistory: false,
    includeFavicons: false,
    includeSiteStorage: false,
  })
  const cookie = extraction.profiles[0]?.cookies?.entries[0]
  assert.equal(cookie?.host, '.safari-cookie.example')
  assert.equal(cookie?.name, 'session')
  assert.equal(cookie?.value, 'safari-cookie-secret')
  assert.equal(cookie?.secure, true)
  assert.equal(cookie?.httpOnly, true)
  assert.equal(extraction.profiles[0]?.warnings.length, 0)
})

test('extractBrowserProfiles reads non-secret Safari export archive data', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-extractor-safari-archive-home-'))
  const archiveDir = mkdtempSync(join(tmpdir(), 'profile-extractor-safari-archive-'))
  const archivePath = join(archiveDir, 'Safari Export.zip')
  writeFileSync(join(archiveDir, 'Bookmarks.html'), `
    <!DOCTYPE NETSCAPE-Bookmark-file-1>
    <DL><p>
      <DT><H3>Bookmarks Bar</H3>
      <DL><p>
        <DT><A HREF="https://example.com/">Example</A>
        <DT><H3>Nested</H3>
        <DL><p>
          <DT><A HREF="https://nested.example/">Nested Example</A>
        </DL><p>
      </DL><p>
    </DL><p>
  `)
  writeFileSync(join(archiveDir, 'History.json'), JSON.stringify({
    history: [
      { url: 'https://history.example/', title: 'History', time_usec: 1_700_000_000_000_000 },
      { url: 'about:blank', title: 'Ignored', time_usec: 1_700_000_000_000_001 },
    ],
  }))
  execFileSync('zip', ['-q', archivePath, 'Bookmarks.html', 'History.json'], { cwd: archiveDir })

  const discovery = discoverBrowserProfiles({
    homeDir: home,
    browsers: ['safari'],
    safariArchivePath: archivePath,
  })
  assert.equal(discovery.profiles.length, 1)
  assert.equal(discovery.profiles[0]?.supportedSurfaces.includes('bookmarks'), true)
  assert.equal(discovery.profiles[0]?.supportedSurfaces.includes('history'), true)

  const extraction = extractBrowserProfiles({
    homeDir: home,
    browsers: ['safari'],
    safariArchivePath: archivePath,
    includePreferences: false,
  })
  const profile = extraction.profiles[0]
  assert.equal(profile?.bookmarks.length, 1)
  assert.equal(profile?.bookmarkFolders.some((folder) => folder.title === 'Nested'), true)
  assert.equal(profile?.history?.count, 1)
  assert.equal(profile?.history?.entries?.[0]?.url, 'https://history.example/')
  assert.equal(profile?.history?.entries?.[0]?.visits?.[0]?.visitTime, 1700000000000)
})

test('classifyProfileExtractorWarning marks macOS consent failures', () => {
  assert.deepEqual(classifyProfileExtractorWarning({
    code: 'sqlite_read_failed',
    message: 'Could not read Safari History.db: Error: stepping, authorization denied',
    path: '/Users/test/Library/Safari/History.db',
    surface: 'history',
  }), {
    code: 'macos_full_disk_access_required',
    permission: 'fullDiskAccess',
    requiresUserConsent: true,
    suggestedAction: 'Grant Full Disk Access to the calling app, then rerun extraction.',
  })

  assert.equal(classifyProfileExtractorWarning({
    code: 'plist_read_failed',
    message: 'Could not read Bookmarks.plist with plutil: Command failed: /usr/bin/plutil -convert json -o - /Users/test/Library/Safari/Bookmarks.plist',
    path: '/Users/test/Library/Safari/Bookmarks.plist',
    surface: 'bookmarks',
  }).permission, 'fullDiskAccess')

  assert.equal(classifyProfileExtractorWarning({
    code: 'live_tabs_failed',
    message: 'Could not read live tabs from Safari: spawnSync /usr/bin/osascript ETIMEDOUT',
    surface: 'liveTabs',
    browser: 'safari',
  }).permission, 'automation')

  assert.equal(classifyProfileExtractorWarning({
    code: 'dia_encrypted_pinned_tabs_failed',
    message: 'Could not retrieve dia Safe Storage password from Keychain. spawnSync security ETIMEDOUT',
    surface: 'diaPinnedTabs',
    browser: 'dia',
  }).permission, 'keychain')

  assert.deepEqual(classifyProfileExtractorWarning({
    code: 'discovery_failed',
    message: 'Could not discover Chrome profiles: EPERM: operation not permitted, scandir',
    path: '/Users/test/Library/Application Support/Google/Chrome',
    surface: 'profiles',
    browser: 'chrome',
  }), {
    code: 'macos_chrome_data_access_required',
    permission: 'browserData',
    requiresUserConsent: true,
    suggestedAction: 'Choose the Chrome profile folder once, then retry discovery.',
  })
})

test('discoverBrowserProfiles preserves recovery for a Chrome root that cannot be statted', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-extractor-chrome-stat-denied-'))
  const googleRoot = join(home, 'Library', 'Application Support', 'Google')
  const chromeRoot = join(googleRoot, 'Chrome')
  try {
    mkdirSync(join(chromeRoot, 'Default'), { recursive: true })
    // Deny traversal of the parent so even stat/exists on Chrome fails.
    chmodSync(googleRoot, 0o000)
    assert.equal(existsSync(chromeRoot), false)
    assert.throws(() => statSync(chromeRoot), { code: 'EACCES' })

    const denied = discoverBrowserProfiles({ homeDir: home, browsers: ['chrome'] })
    assert.deepEqual(denied.profiles, [])
    assert.equal(denied.warnings.length, 4)
    assert.deepEqual(denied.warnings.map(warning => warning.path), ['Chrome', 'Chrome Beta', 'Chrome Dev', 'Chrome Canary'].map(name => join(googleRoot, name)))
    assert.equal(denied.warnings[0]?.path, chromeRoot)
    assert.equal(denied.warnings[0]?.code, 'macos_chrome_data_access_required')
    assert.equal(denied.warnings[0]?.requiresUserConsent, true)

    chmodSync(googleRoot, 0o700)
    const recovered = discoverBrowserProfiles({ homeDir: home, browsers: ['chrome'] })
    assert.equal(recovered.profiles.length, 1)
    assert.deepEqual(recovered.warnings, [])
    rmSync(chromeRoot, { recursive: true })
    // Truly absent Chrome is still absent, rather than a permission problem.
    assert.deepEqual(discoverBrowserProfiles({ homeDir: home, browsers: ['chrome'] }), { profiles: [], warnings: [] })
  } finally {
    chmodSync(googleRoot, 0o700)
    rmSync(home, { recursive: true, force: true })
  }
})

test('discoverBrowserProfiles reports a stat-visible but unreadable Chrome root', () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-extractor-chrome-unreadable-home-'))
  const chromeRoot = join(home, 'Library', 'Application Support', 'Google', 'Chrome')
  try {
    mkdirSync(join(chromeRoot, 'Default'), { recursive: true })
    chmodSync(chromeRoot, 0o000)

    const discovery = discoverBrowserProfiles({ homeDir: home, browsers: ['chrome'] })

    assert.deepEqual(discovery.profiles, [])
    assert.equal(discovery.warnings.length, 1)
    assert.equal(discovery.warnings[0]?.code, 'macos_chrome_data_access_required')
    assert.equal(discovery.warnings[0]?.permission, 'browserData')
    assert.equal(discovery.warnings[0]?.requiresUserConsent, true)
    assert.match(discovery.warnings[0]?.message ?? '', /EACCES|EPERM|permission denied|operation not permitted/i)
  } finally {
    chmodSync(chromeRoot, 0o700)
    rmSync(home, { recursive: true, force: true })
  }
})

for (const blockedPath of ['Default', 'Local State', 'Default/History', 'Default/Login Data', 'Default/Network']) {
  test(`Chrome discovery reports blocked ${blockedPath} even when its root is readable`, () => {
    const home = mkdtempSync(join(tmpdir(), 'profile-extractor-chrome-store-access-'))
    const root = join(home, 'Library', 'Application Support', 'Google', 'Chrome')
    const blocked = join(root, blockedPath)
    try {
      mkdirSync(join(root, 'Default', 'Network'), { recursive: true })
      writeFileSync(join(root, 'Local State'), '{}')
      writeFileSync(join(root, 'Default', 'History'), '')
      writeFileSync(join(root, 'Default', 'Login Data'), '')
      chmodSync(blocked, 0o000)

      const denied = discoverBrowserProfiles({ homeDir: home, browsers: ['chrome'] })
      assert.deepEqual(denied.profiles, [])
      assert.equal(denied.warnings[0]?.code, 'macos_chrome_data_access_required')

      chmodSync(blocked, 0o700)
      const readable = discoverBrowserProfiles({ homeDir: home, browsers: ['chrome'] })
      assert.equal(readable.profiles.length, 1)
      assert.equal(readable.warnings.some((warning) => warning.code === 'macos_chrome_data_access_required'), false)
    } finally {
      chmodSync(blocked, 0o700)
      rmSync(home, { recursive: true, force: true })
    }
  })
}

test('discovery code does not touch Keychain or encrypted safe storage APIs', () => {
  const source = readFileSync(resolve(import.meta.dirname, '../src/profile-extractor.ts'), 'utf8')
  const discoverySource = [
    functionSource(source, 'discoverBrowserProfiles'),
    functionSource(source, 'discoverChromiumProfiles'),
    readFileSync(resolve(import.meta.dirname, '../src/dia-reader.ts'), 'utf8'),
  ].join('\n')
  assert.doesNotMatch(discoverySource, /find-generic-password/)
  assert.doesNotMatch(discoverySource, /getChromiumSafeStoragePassword/)
  assert.doesNotMatch(discoverySource, /readDiaEncryptedPinnedTabsSnapshot/)
})

test('Dia tree query excludes deleted nodes before traversing parent links', () => {
  const source = readFileSync(resolve(import.meta.dirname, '../src/dia-tab-tree.ts'), 'utf8')
  assert.match(source, /FROM nodes WHERE deleted_at IS NULL/)
})

function functionSource(source: string, name: string): string {
  const start = source.indexOf(`function ${name}`)
  const exportStart = source.indexOf(`export function ${name}`)
  const offset = exportStart >= 0 ? exportStart : start
  assert.ok(offset >= 0, `missing ${name}`)
  const braceStart = source.indexOf('{', offset)
  assert.ok(braceStart >= 0, `missing opening brace for ${name}`)

  let depth = 0
  for (let index = braceStart; index < source.length; index += 1) {
    const char = source[index]
    if (char === '{') depth += 1
    if (char === '}') {
      depth -= 1
      if (depth === 0) return source.slice(offset, index + 1)
    }
  }
  throw new Error(`missing closing brace for ${name}`)
}

/** The databases sqlite3 was started on while `run` executed, by file name. */
function sqliteLaunches(run: () => void): Record<string, number> {
  const childProcess = createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process')
  const original = childProcess.execFileSync
  const launches: Record<string, number> = {}
  childProcess.execFileSync = ((...args: Parameters<typeof original>) => {
    const database = (args[1] as string[] | undefined)?.find((arg) => arg.startsWith('/'))
    if (String(args[0]).includes('sqlite3') && database) {
      const name = database.split('/').pop()!.replace(/^\d+-/, '')
      launches[name] = (launches[name] ?? 0) + 1
    }
    return original(...args)
  }) as typeof original
  syncBuiltinESMExports()
  try {
    run()
  } finally {
    childProcess.execFileSync = original
    syncBuiltinESMExports()
  }
  return launches
}

function chromiumProbeFixture(webDataSql: string | null): string {
  const home = mkdtempSync(join(tmpdir(), 'profile-extractor-probes-home-'))
  const userDataPath = join(home, 'Library', 'Application Support', 'Dia', 'User Data')
  const profilePath = join(userDataPath, 'Default')
  mkdirSync(profilePath, { recursive: true })
  writeFileSync(join(userDataPath, 'Local State'), JSON.stringify({ profile: { info_cache: { Default: { name: 'Probes' } } } }))
  if (webDataSql !== null) execFileSync('sqlite3', [join(profilePath, 'Web Data'), webDataSql])
  execFileSync('sqlite3', [join(profilePath, 'Login Data'), `
    CREATE TABLE logins (origin_url TEXT, signon_realm TEXT, username_value TEXT, password_value BLOB, blacklisted_by_user INTEGER);
    INSERT INTO logins VALUES ('https://login.example/', 'https://login.example/', 'someone', x'01', 0);
  `])
  execFileSync('sqlite3', [join(profilePath, 'History'), 'CREATE TABLE downloads (id INTEGER); INSERT INTO downloads VALUES (1);'])
  return home
}

const available = (profile: { availability: Array<{ surface: string; available: boolean }> } | undefined, surface: string) =>
  profile?.availability.find((entry) => entry.surface === surface)?.available

test('discovery reads the autofill database once for saved cards and autofill together', () => {
  const cases: Array<{ name: string; sql: string | null; cards: boolean; autofill: boolean; webDataLaunches: number | undefined }> = [
    { name: 'cards and form entries', cards: true, autofill: true, webDataLaunches: 2,
      sql: `CREATE TABLE credit_cards (guid TEXT); INSERT INTO credit_cards VALUES ('card');
            CREATE TABLE autofill (name TEXT); INSERT INTO autofill VALUES ('email');
            CREATE TABLE addresses (guid TEXT); CREATE TABLE masked_credit_cards (id TEXT);` },
    { name: 'an older address table only', cards: false, autofill: true, webDataLaunches: 2,
      sql: `CREATE TABLE autofill_profiles (guid TEXT); INSERT INTO autofill_profiles VALUES ('address');
            CREATE TABLE credit_cards (guid TEXT);` },
    { name: 'none of the tables', cards: false, autofill: false, webDataLaunches: 1, sql: 'CREATE TABLE meta (key TEXT);' },
    { name: 'no autofill database', cards: false, autofill: false, webDataLaunches: undefined, sql: null },
  ]
  for (const entry of cases) {
    const home = chromiumProbeFixture(entry.sql)
    let profile: ReturnType<typeof discoverBrowserProfiles>['profiles'][number] | undefined
    const launches = sqliteLaunches(() => { profile = discoverBrowserProfiles({ homeDir: home, browsers: ['dia'] }).profiles[0] })
    assert.equal(available(profile, 'creditCards'), entry.cards, entry.name)
    assert.equal(available(profile, 'autofill'), entry.autofill, entry.name)
    assert.equal(available(profile, 'passwords'), true, entry.name)
    assert.equal(available(profile, 'downloadHistory'), true, entry.name)
    assert.equal(launches['Web Data'], entry.webDataLaunches, entry.name)
    rmSync(home, { recursive: true, force: true })
  }
})

test('a database that cannot be opened reports no cards or autofill instead of failing discovery', () => {
  const home = chromiumProbeFixture(null)
  writeFileSync(join(home, 'Library', 'Application Support', 'Dia', 'User Data', 'Default', 'Web Data'), 'not a database')
  const profile = discoverBrowserProfiles({ homeDir: home, browsers: ['dia'] }).profiles[0]
  assert.equal(available(profile, 'creditCards'), false)
  assert.equal(available(profile, 'autofill'), false)
  assert.equal(available(profile, 'passwords'), true)
  rmSync(home, { recursive: true, force: true })
})

test('discovery that skips surface probes opens no database and reports no availability', () => {
  const home = chromiumProbeFixture(`CREATE TABLE credit_cards (guid TEXT); INSERT INTO credit_cards VALUES ('card');`)
  let discovery!: ReturnType<typeof discoverBrowserProfiles>
  const launches = sqliteLaunches(() => { discovery = discoverBrowserProfiles({ homeDir: home, browsers: ['dia'], skipSurfaceProbes: true }) })
  assert.deepEqual(launches, {})
  assert.equal(discovery.profiles.length, 1)
  assert.equal(discovery.profiles[0]?.profileName, 'Probes')
  assert.deepEqual(discovery.profiles[0]?.availability, [])
  assert.deepEqual(discovery.profiles[0]?.supportedSurfaces, [])
  rmSync(home, { recursive: true, force: true })
})
