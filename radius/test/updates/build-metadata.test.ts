import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'

import { readRadiusBrowserBuildMetadata } from '../../build/radius-build-metadata.ts'

const ENV_KEYS = ['RELEASE_KIT_LANE', 'RELEASE_KIT_CHANNEL', 'RELEASE_KIT_URL', 'RELEASE_KIT_UPDATE_CHECKS_ENABLED',
  'RADIUS_BROWSER_RELEASE_LANE', 'RADIUS_BROWSER_RELEASE_CHANNEL', 'RADIUS_BROWSER_RELEASE_KIT_URL', 'RADIUS_BROWSER_UPDATE_CHECKS_ENABLED']

function withReleaseEnv(t: TestContext, env: Record<string, string>): void {
  const saved = ENV_KEYS.map(key => [key, process.env[key]] as const)
  for (const key of ENV_KEYS) delete process.env[key]
  Object.assign(process.env, env)
  t.after(() => { for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value } })
}

const read = (releaseKit?: Record<string, unknown>, isPackaged = true) =>
  readRadiusBrowserBuildMetadata({ name: 'radiusbrowser', version: '0.1.106', ...(releaseKit ? { releaseKit } : {}) }, { isPackaged })

test('a wrecking-ball lane build ships the wrecking-ball channel whatever the builder stamped', t => {
  withReleaseEnv(t, {})
  for (const releaseKit of [{ lane: 'wrecking-ball' }, { lane: 'wrecking-ball', channel: 'stable' }, { lane: 'wrecking-ball', channel: 'wrecking-ball' }, { lane: ' Wrecking-Ball ' }]) {
    const metadata = read(releaseKit)
    assert.equal(metadata.releaseChannel, 'wrecking-ball', JSON.stringify(releaseKit))
    assert.equal(metadata.updateChecksEnabled, true)
  }
})

test('the hosted builder environment resolves the wrecking-ball channel at build time', t => {
  withReleaseEnv(t, { RELEASE_KIT_LANE: 'wrecking-ball' })
  assert.equal(read(undefined, false).releaseChannel, 'wrecking-ball')
  process.env.RELEASE_KIT_CHANNEL = 'stable'
  assert.equal(read(undefined, false).releaseChannel, 'wrecking-ball')
})

test('built-in, development and unknown lanes keep the channel they resolved before', t => {
  withReleaseEnv(t, {})
  for (const [releaseKit, channel] of [
    [{ lane: 'production' }, 'stable'], [{ lane: 'production', channel: 'stable' }, 'stable'],
    [{ lane: 'nightly' }, 'nightly'], [{ lane: 'nightly', channel: 'nightly' }, 'nightly'],
    [{ lane: 'preview' }, 'internal'], [{ lane: 'preview', channel: 'internal' }, 'internal'],
    // A stamped channel on a lane the SDK already maps is never second-guessed.
    [{ lane: 'nightly', channel: 'stable' }, 'stable'], [{ lane: 'internal', channel: 'stable' }, 'stable'],
    [{ lane: 'production', channel: 'wrecking-ball' }, 'wrecking-ball'],
    [{ lane: 'development' }, 'stable'], [{ lane: 'some-new-lane' }, 'stable'], [undefined, 'stable'],
  ] as const) {
    assert.equal(read(releaseKit).releaseChannel, channel, JSON.stringify(releaseKit))
  }
  assert.equal(read(undefined, false).releaseLane, 'development')
})

test('ADE builds check the ADE feed even with a stable builder stamp', t => {
  withReleaseEnv(t, {})
  const metadata = read({ lane: 'ade', channel: 'stable' })
  assert.equal(metadata.releaseChannel, 'ade')
  assert.equal(metadata.updateChecksEnabled, true)
})
