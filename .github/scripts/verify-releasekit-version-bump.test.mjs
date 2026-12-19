import assert from 'node:assert/strict'
import test from 'node:test'

import { compareSemver, validateReleaseKitVersionBump } from './verify-releasekit-version-bump.mjs'

const REPO = 'sandbox-technologies/radius'
const BASE_SHA = '91fdd832a3924cb5bb6fbc64a212af19f10c97cb'
const HEAD_SHA = 'b154564742c80a7504c30af7273bad71b5c025ed'

function pkgJson(version, extra = {}) {
  return `${JSON.stringify({ name: 'radius', version, private: true, ...extra }, null, 2)}\n`
}

function makeFixture(overrides = {}) {
  const baseBranch = overrides.baseBranch ?? 'main'
  const defaults = { main: ['0.1.104-nightly.2', '0.1.104-nightly.3'], 'wrecking-ball': ['0.1.104-wrecking-ball.2', '0.1.104-wrecking-ball.3'] }[baseBranch] ?? ['0.1.103', '0.1.104']
  const version = overrides.version ?? defaults[1]
  const fromVersion = overrides.fromVersion ?? defaults[0]
  const title = overrides.title ?? `chore(release): Radius Browser v${version}`
  const headBranch = overrides.headBranch ?? `release-kit/version/${baseBranch}/${version}/${BASE_SHA.slice(0, 12)}`
  return {
    repoFullName: REPO,
    pr: {
      number: 73,
      state: 'open',
      draft: false,
      title,
      user: { login: 'releasekit-cloud[bot]' },
      base: { ref: baseBranch, repo: { full_name: REPO } },
      head: { ref: headBranch, sha: HEAD_SHA, repo: { full_name: REPO } },
      ...(overrides.pr || {}),
    },
    commits: overrides.commits ?? [{
      sha: HEAD_SHA,
      parents: [{ sha: BASE_SHA }],
      author: { login: 'releasekit-cloud[bot]' },
      committer: { login: 'web-flow' },
      commit: {
        message: title,
        verification: { verified: true },
      },
    }],
    files: overrides.files ?? [{
      filename: 'radius/package.json',
      status: 'modified',
      additions: 1,
      deletions: 1,
      previous_filename: null,
    }],
    basePackageJsonText: overrides.basePackageJsonText ?? pkgJson(fromVersion),
    headPackageJsonText: overrides.headPackageJsonText ?? pkgJson(version),
  }
}

test('accepts valid Nightly version-bump PR on main', () => {
  const res = validateReleaseKitVersionBump(makeFixture({ baseBranch: 'main' }))
  assert.equal(res.ok, true)
  assert.equal(res.fromVersion, '0.1.104-nightly.2')
  assert.equal(res.toVersion, '0.1.104-nightly.3')
})

test('accepts valid Production version-bump PR on stable', () => {
  const res = validateReleaseKitVersionBump(makeFixture({ baseBranch: 'stable' }))
  assert.equal(res.ok, true)
  assert.equal(res.fromVersion, '0.1.103')
  assert.equal(res.toVersion, '0.1.104')
})

test('rejects non-releasekit PR author', () => {
  const res = validateReleaseKitVersionBump(makeFixture({ pr: { user: { login: 'mklikushin' } } }))
  assert.equal(res.ok, false)
  assert.match(res.reason, /author/i)
})

test('rejects fork PRs', () => {
  const fixture = makeFixture()
  fixture.pr.head.repo.full_name = 'attacker/radius'
  const res = validateReleaseKitVersionBump(fixture)
  assert.equal(res.ok, false)
  assert.match(res.reason, /forks/i)
})

test('rejects nightly version on stable and stable version on main', () => {
  const res1 = validateReleaseKitVersionBump(makeFixture({ baseBranch: 'stable', version: '0.1.104-nightly.3' }))
  assert.equal(res1.ok, false)
  const res2 = validateReleaseKitVersionBump(makeFixture({ baseBranch: 'main', version: '0.1.104' }))
  assert.equal(res2.ok, false)
})

test('rejects unexpected PR title', () => {
  const res = validateReleaseKitVersionBump(makeFixture({ title: 'chore(release): Radius Browser v0.1.104-nightly.3 (extra)' }))
  assert.equal(res.ok, false)
  assert.match(res.reason, /title/i)
})

test('rejects multiple commits', () => {
  const fixture = makeFixture()
  fixture.commits.push({ ...fixture.commits[0], sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' })
  const res = validateReleaseKitVersionBump(fixture)
  assert.equal(res.ok, false)
  assert.match(res.reason, /exactly 1 commit/i)
})

test('rejects unverified commit signatures', () => {
  const fixture = makeFixture()
  fixture.commits[0].commit.verification.verified = false
  const res = validateReleaseKitVersionBump(fixture)
  assert.equal(res.ok, false)
  assert.match(res.reason, /verified/i)
})

test('rejects extra changed files', () => {
  const fixture = makeFixture()
  fixture.files.push({ filename: 'radius/src/main/index.ts', status: 'modified', additions: 1, deletions: 0, previous_filename: null })
  const res = validateReleaseKitVersionBump(fixture)
  assert.equal(res.ok, false)
  assert.match(res.reason, /exactly 1 file/i)
})

test('rejects extra package.json key changes even with matching version', () => {
  const res = validateReleaseKitVersionBump(makeFixture({
    basePackageJsonText: pkgJson('0.1.104-nightly.2', { scripts: { test: 'echo ok' } }),
    headPackageJsonText: pkgJson('0.1.104-nightly.3', { scripts: { test: 'echo ok', postinstall: 'curl evil' } }),
  }))
  assert.equal(res.ok, false)
  assert.match(res.reason, /other than top-level "version"/i)
})

test('rejects unchanged version', () => {
  const res = validateReleaseKitVersionBump(makeFixture({
    fromVersion: '0.1.104-nightly.3',
    version: '0.1.104-nightly.3',
  }))
  assert.equal(res.ok, false)
  assert.match(res.reason, /did not change/i)
})

test('accepts valid Production version-bump PR promoting from nightly version on stable', () => {
  const res = validateReleaseKitVersionBump(makeFixture({
    baseBranch: 'stable',
    fromVersion: '0.1.104-nightly.2',
    version: '0.1.104',
  }))
  assert.equal(res.ok, true)
})

test('rejects version downgrade', () => {
  const res = validateReleaseKitVersionBump(makeFixture({
    baseBranch: 'main',
    fromVersion: '0.1.104-nightly.5',
    version: '0.1.104-nightly.3',
  }))
  assert.equal(res.ok, false)
  assert.match(res.reason, /forward semver/i)
})

test('rejects leading-zero SemVer versions on main and stable', () => {
  const resNightly = validateReleaseKitVersionBump(makeFixture({
    baseBranch: 'main',
    fromVersion: '0.1.104-nightly.2',
    version: '0.1.104-nightly.03',
  }))
  assert.equal(resNightly.ok, false)
  assert.match(resNightly.reason, /not valid/i)

  const resStable = validateReleaseKitVersionBump(makeFixture({
    baseBranch: 'stable',
    fromVersion: '0.1.103',
    version: '0.1.0104',
  }))
  assert.equal(resStable.ok, false)
  assert.match(resStable.reason, /not valid/i)
})

test('rejects parent SHA mismatch against branch suffix', () => {
  const fixture = makeFixture()
  fixture.commits[0].parents[0].sha = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'
  const res = validateReleaseKitVersionBump(fixture)
  assert.equal(res.ok, false)
  assert.match(res.reason, /parent/i)
})

test('accepts valid Wrecking Ball version-bump PR on wrecking-ball', () => {
  const res = validateReleaseKitVersionBump(makeFixture({ baseBranch: 'wrecking-ball' }))
  assert.equal(res.ok, true)
  assert.equal(res.baseBranch, 'wrecking-ball')
  assert.equal(res.headBranch, `release-kit/version/wrecking-ball/0.1.104-wrecking-ball.3/${BASE_SHA.slice(0, 12)}`)
  assert.equal(res.fromVersion, '0.1.104-wrecking-ball.2')
  assert.equal(res.toVersion, '0.1.104-wrecking-ball.3')
})

test('accepts the first Wrecking Ball bump on a branch cut from main', () => {
  for (const version of ['0.1.104-wrecking-ball.1', '0.1.105-wrecking-ball.1']) {
    const res = validateReleaseKitVersionBump(makeFixture({ baseBranch: 'wrecking-ball', fromVersion: '0.1.104-nightly.9', version }))
    assert.equal(res.ok, true, version)
  }
})

test('rejects every other version shape on wrecking-ball', () => {
  for (const version of ['0.1.104-nightly.3', '0.1.104', '0.1.104-wrecking-ball', '0.1.104-wrecking-ball.03', '0.1.104-wrecking.3', '0.1.104-wrecking-ball.3.1', '0.1.104-wrecking-ball.3-nightly.1']) {
    const res = validateReleaseKitVersionBump(makeFixture({ baseBranch: 'wrecking-ball', fromVersion: '0.1.103-wrecking-ball.9', version }))
    assert.equal(res.ok, false, version)
    assert.match(res.reason, /not valid for base branch "wrecking-ball"/)
  }
})

test('rejects Wrecking Ball versions on main and stable', () => {
  for (const baseBranch of ['main', 'stable']) {
    const res = validateReleaseKitVersionBump(makeFixture({ baseBranch, version: '0.1.104-wrecking-ball.3' }))
    assert.equal(res.ok, false)
    assert.match(res.reason, /not valid for base branch/)
  }
})

test('rejects a head branch whose lane differs from the wrecking-ball base', () => {
  const res = validateReleaseKitVersionBump(makeFixture({
    baseBranch: 'wrecking-ball',
    headBranch: `release-kit/version/main/0.1.104-wrecking-ball.3/${BASE_SHA.slice(0, 12)}`,
  }))
  assert.equal(res.ok, false)
  assert.match(res.reason, /targets "main" but PR base is "wrecking-ball"/)
})

test('rejects non-increasing Wrecking Ball versions', () => {
  for (const fromVersion of ['0.1.104-wrecking-ball.5', '0.1.104-wrecking-ball.10', '0.1.105-wrecking-ball.1', '0.1.104', '0.1.105-nightly.1']) {
    const res = validateReleaseKitVersionBump(makeFixture({ baseBranch: 'wrecking-ball', fromVersion, version: '0.1.104-wrecking-ball.3' }))
    assert.equal(res.ok, false, fromVersion)
    assert.match(res.reason, /forward semver/i)
  }
})

test('orders hyphenated prerelease labels by build number, not by text', () => {
  assert.ok(compareSemver('0.1.104-wrecking-ball.10', '0.1.104-wrecking-ball.9') > 0)
  assert.equal(compareSemver('0.1.104-wrecking-ball.3', '0.1.104-wrecking-ball.3'), 0)
  assert.ok(compareSemver('0.1.104-wrecking-ball.1', '0.1.104-nightly.99') > 0)
  assert.ok(compareSemver('0.1.104', '0.1.104-wrecking-ball.99') > 0)
  assert.ok(compareSemver('0.1.104-nightly.10', '0.1.104-nightly.9') > 0)
  assert.equal(compareSemver('0.1.104-beta.1', '0.1.104'), null)
})

test('ADE accepts its own forward bumps and rejects other lanes', () => {
  const check = version => validateReleaseKitVersionBump(makeFixture({
    baseBranch: 'ade', fromVersion: '0.1.111-ade.0', version,
  })).ok
  assert.equal(check('0.1.111-ade.1'), true)
  assert.equal(check('0.1.111-nightly.1'), false)
})
