import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { installProblem } from './ensure-electron.cjs'

const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
const pinned = manifest.packageManager.split('@')[1]
const electron = fileURLToPath(new URL('../node_modules/electron/', import.meta.url))

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 60000 })
  if (result.status === 0) return (result.stdout || result.stderr).trim()
  return null
}

function atLeast(version, major, minor) {
  const [a, b] = version.split('.').map(Number)
  return a > major || (a === major && b >= minor)
}

export function diagnose({
  platform = process.platform, node = process.versions.node, arch = process.arch,
  probe = run, compile = spawnSync, report = console.log,
} = {}) {
  let failures = 0
  function check(ok, label, fix) {
    if (!ok) failures++
    report(ok ? '✓ ' + label : '✗ ' + label + ' — ' + fix)
  }

  check(atLeast(node, 22, 19), 'Node.js ' + node, 'Use Node.js 22.19+ for the Pi dependencies.')
  // Nested scripts need pnpm on PATH even when Corepack launched the doctor.
  const pnpm = probe('pnpm', ['--version'])
  check(pnpm && atLeast(pnpm, 10, 24), 'pnpm ' + (pnpm || 'missing'), 'Run corepack enable pnpm and verify pnpm --version returns ' + pinned + '.')
  if (platform !== 'darwin') {
    check(false, platform + ' ' + arch, 'Use macOS for the desktop app. See DEVELOPMENT.md for portable tests.')
    return failures
  }
  const macOS = probe('sw_vers', ['-productVersion'])
  check(macOS && atLeast(macOS, 13, 0), 'macOS ' + (macOS || 'unknown') + ' ' + arch,
    'The Swift packages target macOS 13+. Check the host requirements for your Xcode version.')

  const python = probe('python3', ['--version'])
  check(python?.startsWith('Python 3.'), python || 'Python 3 missing', 'Install Python 3 and put python3 on PATH.')
  const developer = probe('xcode-select', ['-p'])
  const sdk = probe('xcrun', ['--sdk', 'macosx', '--show-sdk-version'])
  const select = 'Open full Xcode, finish setup and select it in Settings → Locations → Command Line Tools.'
  check(sdk, 'macOS SDK ' + (sdk || 'missing') + ' (' + (developer || 'no developer directory') + ')', select)
  check(probe('xcrun', ['--find', 'clang++']), 'clang++', select)
  const xcode = probe('xcodebuild', ['-version'])
  report(xcode ? '✓ ' + xcode.split('\n')[0] : 'Note: Full Xcode is recommended. Checking SwiftUI support directly.')
  const swift = probe('xcrun', ['swift', '--version'])?.match(/Swift version (\d+\.\d+(?:\.\d+)?)/i)?.[1]
  check(swift && atLeast(swift, 6, 2), 'Swift ' + (swift || 'missing'), 'Select a toolchain with Swift 6.2 or newer.')
  if (swift && sdk) {
    const source = 'import SwiftUI\nstruct PreviewCheck { @State var visible = false }\n'
    report('Checking SwiftUI @State (the first run can take up to 3 minutes)…')
    const result = compile('xcrun', ['swiftc', '-typecheck', '-'], {
      input: source, encoding: 'utf8', timeout: 180_000,
    })
    if (result.error?.code === 'ETIMEDOUT') {
      check(false, 'SwiftUI @State check timed out', 'Retry pnpm run doctor. Swift may still be building its module cache.')
    } else {
      if (result.status !== 0) {
        const error = result.stderr?.split('\n').find(line => line.includes('error:'))
        report(error || result.error?.message || 'SwiftUI compiler probe failed.')
      }
      check(result.status === 0, 'SwiftUI @State type check', select)
    }
  }
  if (!probe(process.env.CLANG_FORMAT || 'clang-format', ['--version']) && !probe('xcrun', ['--find', 'clang-format'])) {
    report('Note: For native lint, install clang-format or set CLANG_FORMAT to its executable.')
  }
  return failures
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const failures = diagnose()
  if (!existsSync(electron + 'package.json')) {
    console.log('Next: run pnpm install to install workspace dependencies.')
  } else if (process.platform === 'darwin') {
    const problem = installProblem(electron)
    console.log(problem ? 'Electron: ' + problem + '. Run node radius/scripts/ensure-electron.cjs to install or repair it.' : '✓ Local Electron binary')
  }
  console.log(failures ? failures + ' required checks failed. See DEVELOPMENT.md.' : 'Required toolchain checks passed.')
  process.exitCode = failures ? 1 : 0
}
