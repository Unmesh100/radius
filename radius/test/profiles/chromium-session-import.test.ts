import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  parseChromiumSessionBuffer,
  readChromiumLastTabsSnapshot,
} from '../../src/main/features/profiles/import/chromium-session-import.ts'

type AnyBuffer = Buffer<ArrayBufferLike>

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

function oneTabSession(url: string): AnyBuffer {
  return session([
    command(0, setTabWindow(1, 10)),
    command(2, idAndIndex(10, 0)),
    command(6, updateTabNavigation(10, 0, url, 'Restored')),
    command(7, idAndIndex(10, 0)),
    command(8, idAndIndex(1, 0)),
    command(20, int32(1)),
  ])
}

test('Chromium session import restores last tabs, active tab, pinned state, and tab groups', () => {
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
  assert.deepEqual(snapshot?.tabs, [
    {
      url: 'https://pinned.example/',
      sourceSessionId: 101,
      title: 'Pinned',
      pinned: true,
    },
    {
      url: 'https://grouped.example/',
      sourceSessionId: 202,
      title: 'Grouped',
      groupId: 'chromium-11-22',
    },
  ])
  assert.equal(snapshot?.groups.length, 1)
  assert.equal(snapshot?.groups[0]?.id, 'chromium-11-22')
  assert.equal(snapshot?.groups[0]?.name, 'Research')
  assert.equal(snapshot?.groups[0]?.collapsed, true)
  assert.deepEqual(snapshot?.groups[0]?.tabIndexes, [1])
})

test('Chromium session import restores Chrome split tab metadata', () => {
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

test('Chromium session import reads the newest session file from a profile', () => {
  const profilePath = mkdtempSync(join(tmpdir(), 'chromium-session-import-'))
  const sessionsPath = join(profilePath, 'Sessions')
  mkdirSync(sessionsPath)
  writeFileSync(join(sessionsPath, 'Session_1'), oneTabSession('https://old.example/'))
  writeFileSync(join(sessionsPath, 'Session_10'), oneTabSession('https://new.example/'))

  const snapshot = readChromiumLastTabsSnapshot(profilePath)

  assert.equal(snapshot?.tabs.length, 1)
  assert.equal(snapshot?.tabs[0]?.url, 'https://new.example/')
})

test('Chromium session import keeps the selected internal page instead of reviving another navigation', () => {
  const internalSelected = parseChromiumSessionBuffer(session([
    command(0, setTabWindow(1, 10)),
    command(2, idAndIndex(10, 0)),
    command(6, updateTabNavigation(10, 0, 'https://stale.example/', 'Old')),
    command(6, updateTabNavigation(10, 1, 'chrome://settings/', 'Settings')),
    command(7, idAndIndex(10, 1)),
    command(8, idAndIndex(1, 0)),
    command(20, int32(1)),
  ]))
  assert.equal(internalSelected, null)

  const webSelected = parseChromiumSessionBuffer(session([
    command(0, setTabWindow(1, 10)),
    command(2, idAndIndex(10, 0)),
    command(6, updateTabNavigation(10, 0, 'chrome://newtab/', 'New Tab')),
    command(6, updateTabNavigation(10, 1, 'https://current.example/', 'Current')),
    command(7, idAndIndex(10, 1)),
    command(8, idAndIndex(1, 0)),
    command(20, int32(1)),
  ]))
  assert.deepEqual(webSelected?.tabs.map((tab) => tab.url), ['https://current.example/'])
})

test('Chromium session navigation pruning renumbers entries and keeps the selected entry in range', () => {
  const snapshot = parseChromiumSessionBuffer(session([
    command(0, setTabWindow(1, 10)),
    command(2, idAndIndex(10, 0)),
    command(6, updateTabNavigation(10, 0, 'https://first.example/', 'First')),
    command(6, updateTabNavigation(10, 1, 'https://selected.example/', 'Selected')),
    command(6, updateTabNavigation(10, 2, 'https://third.example/', 'Third')),
    command(7, idAndIndex(10, 1)),
    command(24, Buffer.concat([int32(10), int32(1), int32(1)])),
    command(8, idAndIndex(1, 0)),
    command(20, int32(1)),
  ]))
  assert.deepEqual(snapshot?.tabs.map((tab) => tab.url), ['https://first.example/'])
})

test('Chromium session import drops a tab with an unsupported selected page and keeps another tab active', () => {
  const snapshot = parseChromiumSessionBuffer(session([
    command(0, setTabWindow(1, 10)),
    command(2, idAndIndex(10, 0)),
    command(6, updateTabNavigation(10, 0, 'https://kept.example/', 'Kept')),
    command(0, setTabWindow(1, 20)),
    command(2, idAndIndex(20, 1)),
    command(6, updateTabNavigation(20, 0, 'https://stale.example/', 'Old')),
    command(6, updateTabNavigation(20, 1, 'chrome://settings/', 'Settings')),
    command(7, idAndIndex(20, 1)),
    command(8, idAndIndex(1, 1)),
    command(20, int32(1)),
  ]))
  assert.deepEqual(snapshot?.tabs.map((tab) => tab.url), ['https://kept.example/'])
  assert.equal(snapshot?.activeTabIndex, 0)
})
