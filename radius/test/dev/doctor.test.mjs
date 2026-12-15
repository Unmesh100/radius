import assert from 'node:assert/strict'
import test from 'node:test'
import { diagnose } from '../../scripts/doctor.mjs'

function check(overrides = {}, options = {}) {
  const messages = []
  const tools = {
    'python3 --version': 'Python 3.12',
    'xcode-select -p': '/Library/Developer/CommandLineTools',
    'xcrun --sdk macosx --show-sdk-version': '27.2',
    'xcrun --find clang++': '/usr/bin/clang++',
    'xcrun swift --version': 'Apple Swift version 6.2.0',
    'pnpm --version': '10.24.0',
    'sw_vers -productVersion': '15.6',
    ...overrides,
  }
  const failures = diagnose({
    platform: 'darwin', node: '22.19.0',
    report: message => messages.push(message),
    compile(command, args, { input, timeout }) {
      assert.equal(command, 'xcrun')
      assert.deepEqual(args, ['swiftc', '-typecheck', '-'])
      assert.match(input, /@State/)
      assert.ok(timeout > 60_000)
      return { status: 0 }
    },
    probe(command, args) {
      return tools[[command, ...args].join(' ')] ?? null
    },
    ...options,
  })
  return { failures, output: messages.join('\n') }
}

test('a working SwiftUI compiler passes even with standalone tools and no formatter', () => {
  assert.equal(check().failures, 0)
})

test('reports old Swift and broken SwiftUI macro support independently', () => {
  const old = check({ 'xcrun swift --version': 'Apple Swift version 6.1.2' })
  assert.equal(old.failures, 1)
  assert.match(old.output, /Swift 6.2 or newer/)
  const broken = check({}, { compile: () => ({ status: 1, stderr: 'error: missing SwiftUIMacros' }) })
  assert.match(broken.output, /missing SwiftUIMacros/)
  assert.equal(broken.failures, 1)
  assert.match(broken.output, /SwiftUI @State.*full Xcode/)
})

test('missing tools and old JavaScript runtimes produce actionable failures', () => {
  const result = check({ 'python3 --version': null, 'xcrun swift --version': null, 'pnpm --version': '10.2.0' },
    { node: '22.9.0' })
  assert.equal(result.failures, 4)
  assert.match(result.output, /Python 3 missing/)
})

test('portable hosts skip Apple tool probes', () => {
  const result = check({}, {
    platform: 'linux',
    probe(command) {
      assert.equal(command, 'pnpm')
      return '10.24.0'
    },
    compile: () => assert.fail(),
  })
  assert.equal(result.failures, 1)
})

test('a compiler timeout recommends retrying without diagnosing an Xcode failure', () => {
  const result = check({}, { compile: () => ({ status: null, error: { code: 'ETIMEDOUT' } }) })
  assert.equal(result.failures, 1)
  assert.match(result.output, /timed out.*Retry pnpm run doctor/)
  assert.doesNotMatch(result.output, /Open full Xcode/)
})

test('a missing pnpm executable fails the check even under a package manager', () => {
  const result = check({ 'pnpm --version': null })
  assert.equal(result.failures, 1)
  assert.match(result.output, /pnpm missing.*corepack enable pnpm/)
})
