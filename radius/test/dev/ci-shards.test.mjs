import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { balancedShard } from '../../scripts/lib/ci-timings.mjs'

const split = (items, count, cost) => Array.from({ length: count }, (_, index) => balancedShard(items, `${index + 1}/${count}`, cost))

test('every item runs in exactly one shard, in its original order', () => {
  const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
  const costs = { a: 5, b: 90, c: 1, d: 40, e: 40, g: 3 }
  const shards = split(items, 3, (item) => costs[item])
  assert.deepEqual(shards.flat().sort(), items)
  for (const shard of shards) assert.deepEqual(shard, items.filter((item) => shard.includes(item)))
})

test('the longest items are spread so no shard carries two of them', () => {
  const costs = { slow1: 300, slow2: 300, fast1: 10, fast2: 10, fast3: 10, fast4: 10 }
  const loads = split(Object.keys(costs), 2, (item) => costs[item])
    .map((shard) => shard.reduce((sum, item) => sum + costs[item], 0))
  assert.deepEqual(loads, [320, 320])
})

test('items with no recorded time count as the median and the split is deterministic', () => {
  const items = ['new-a', 'known-1', 'known-2', 'known-3', 'new-b']
  const costs = { 'known-1': 10, 'known-2': 20, 'known-3': 30 }
  assert.deepEqual(split(items, 2, (item) => costs[item]), split(items, 2, (item) => costs[item]))
  assert.deepEqual(balancedShard(items, undefined, () => 1), items)
  assert.throws(() => balancedShard(items, '3/2', () => 1), /RADIUS_TEST_SHARD/)
})

test('the timing reporter records each test file it ran, relative to radius/', async (t) => {
  const { spawnSync } = await import('node:child_process')
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const radiusRoot = path.resolve(import.meta.dirname, '../..')
  const dir = mkdtempSync(path.join(radiusRoot, 'tmp-ci-timing-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const outDir = mkdtempSync(path.join(tmpdir(), 'ci-timings-'))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  const out = path.join(outDir, 'timings.json')
  writeFileSync(path.join(dir, 'one.test.mjs'), "import test from 'node:test'\ntest('slow', () => new Promise((r) => setTimeout(r, 200)))\n")
  writeFileSync(path.join(dir, 'two.test.mjs'), "import test from 'node:test'\ntest('fails', () => { throw new Error('x') })\n")
  const relative = path.relative(radiusRoot, dir)
  spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-reporter-destination=/dev/null',
    '--test-reporter=./scripts/lib/test-file-timing-reporter.mjs', '--test-reporter-destination=/dev/null',
    `${relative}/one.test.mjs`, `${relative}/two.test.mjs`], {
    cwd: radiusRoot,
    // Without this the inner runner reports to this one and skips its reporters.
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'NODE_TEST_CONTEXT')), RADIUS_TEST_TIMINGS_FILE: out },
  })
  const timings = JSON.parse(readFileSync(out, 'utf8'))
  assert.deepEqual(Object.keys(timings).sort(), [`${relative}/one.test.mjs`, `${relative}/two.test.mjs`])
  assert.ok(timings[`${relative}/one.test.mjs`].slowestTestSeconds >= 0.2)
  assert.equal(timings[`${relative}/two.test.mjs`].passed, false)
})

test('the split current-window end-to-end files register every case exactly once', async () => {
  // The e2e step is advisory, so a case dropped from PARTS would otherwise go
  // quietly unrun.
  const { PARTS, unassignedCases } = await import('../tabs/lib/current-window-e2e-cases.mjs')
  assert.deepEqual(unassignedCases(), { missing: [], unknown: [], duplicated: [] })
  const { e2e } = JSON.parse(readFileSync(new URL('../macos-only.json', import.meta.url), 'utf8'))
  for (const part of Object.keys(PARTS)) {
    const file = `test/tabs/current-window-${part}-radius-e2e.test.mjs`
    assert.ok(e2e.includes(file), `${file} must be listed in test/macos-only.json e2e`)
    assert.match(readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'), new RegExp(`registerPart\\('${part}'\\)`))
  }
})

test('every quit-close retention scenario has its own listed end-to-end file', async () => {
  const { scenarioNames } = await import('../lib/quit-close-retention-cases.mjs')
  const { e2e } = JSON.parse(readFileSync(new URL('../macos-only.json', import.meta.url), 'utf8'))
  assert.ok(scenarioNames.length > 0)
  for (const name of scenarioNames) {
    const file = `test/windows/quit-close-retention-${name}-radius-e2e.test.mjs`
    assert.ok(e2e.includes(file), `${file} must be listed in test/macos-only.json e2e`)
    assert.match(readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'), new RegExp(`registerScenario\\('${name}'\\)`))
  }
})

test('the suite runner still runs when its path needs URL escaping', async () => {
  const { spawnSync } = await import('node:child_process')
  const { copyFileSync, mkdirSync, mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const radiusRoot = path.resolve(import.meta.dirname, '../..')
  const dir = mkdtempSync(path.join(tmpdir(), 'radius runner '))
  try {
    mkdirSync(path.join(dir, 'scripts', 'lib'), { recursive: true })
    copyFileSync(path.join(radiusRoot, 'scripts', 'run-test-suites.mjs'), path.join(dir, 'scripts', 'run-test-suites.mjs'))
    copyFileSync(path.join(radiusRoot, 'scripts', 'lib', 'ci-timings.mjs'), path.join(dir, 'scripts', 'lib', 'ci-timings.mjs'))
    const result = spawnSync(process.execPath, [path.join(dir, 'scripts', 'run-test-suites.mjs'), 'no-such-suite'], { encoding: 'utf8' })
    assert.equal(result.status, 2, 'a runner that skips main() exits 0 without running any suite')
    assert.match(result.stderr, /Unknown suites: no-such-suite/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
