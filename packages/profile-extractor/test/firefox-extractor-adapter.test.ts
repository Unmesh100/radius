import assert from 'node:assert/strict'
import test from 'node:test'

import { firefoxTabsForRadius } from '../src/firefox-extractor-adapter.js'
import { parseFirefoxSession } from '../src/firefox-reader.js'

function sessionWith(selected: number, tabs: unknown[]) {
  return parseFirefoxSession({ selectedWindow: 1, windows: [{ selected, groups: [], tabs }] }).data
}

test('Firefox import remaps the selected tab when earlier isolated tabs are filtered', () => {
  const source = sessionWith(2, [
    { userContextId: 2, entries: [{ url: 'https://container.example/' }] },
    { entries: [{ url: 'https://work.example/' }] },
  ])
  assert.equal(source.activeTabIndex, 1)

  const mapped = firefoxTabsForRadius(source)
  assert.deepEqual(mapped.snapshot.tabs.map(tab => tab.url), ['https://work.example/'])
  assert.equal(mapped.snapshot.activeTabIndex, 0)
  assert.equal(mapped.warnings.length, 1)
})

test('Firefox import does not invent a selected tab when the source selection was filtered', () => {
  const source = sessionWith(2, [
    { entries: [{ url: 'https://work.example/' }] },
    { userContextId: 2, entries: [{ url: 'https://container.example/' }] },
  ])
  assert.equal(source.activeTabIndex, 1)

  const mapped = firefoxTabsForRadius(source)
  assert.deepEqual(mapped.snapshot.tabs.map(tab => tab.url), ['https://work.example/'])
  assert.equal(mapped.snapshot.activeTabIndex, null)
  assert.equal(mapped.warnings.length, 1)
})
