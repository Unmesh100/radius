import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  ensureAgentRuntimeExecutable,
  getAgentRuntimeValidationStats,
  resetAgentRuntimeValidationCache,
  resolveAgentRuntimeDownloadPlan,
  resolveAgentRuntimeInstallMetadata,
  resolveAgentRuntimeVersion,
  resolveInstalledAgentRuntimeExecutable,
  windowsSubjectNames,
} from '../../src/main/lib/agent-runtime/binary-installer.ts'

test('settings versions use packaged runtime metadata before development files without installing', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'radius-agent-version-'))
  try {
    const resourcesPath = path.join(root, 'packaged')
    mkdirSync(path.join(resourcesPath, 'agent-runtimes'), { recursive: true })
    mkdirSync(path.join(root, 'resources'), { recursive: true })
    writeFileSync(path.join(resourcesPath, 'agent-runtimes', 'manifest.yaml'), 'schemaVersion: 1\nagents:\n  codex:\n    version: "1.2.3"\n  claude-code:\n    version: "0.4.5"\n')
    writeFileSync(path.join(root, 'resources', 'agent-binaries.yaml'), 'schemaVersion: 1\nagents:\n  codex:\n    version: "9.9.9"\n')
    assert.equal(resolveAgentRuntimeVersion({ agentId: 'codex', resourcesPath, cwd: root }), '1.2.3')
    assert.equal(resolveAgentRuntimeVersion({ agentId: 'claude-code', resourcesPath, cwd: root }), '0.4.5')
    assert.equal(resolveAgentRuntimeVersion({ agentId: 'codex', resourcesPath: '', cwd: root }), '9.9.9')
    assert.throws(() => resolveAgentRuntimeVersion({ agentId: 'claude-code', resourcesPath: '', cwd: root }), /version must be a non-empty string/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

function fixtureArchive() {
  const root = mkdtempSync(path.join(tmpdir(), 'radius-agent-runtime-fixture-'))
  const packageRoot = path.join(root, 'source', 'package')
  const executablePath = path.join(packageRoot, 'bin', 'agent')
  const helperPath = path.join(packageRoot, 'bin', 'helper')
  mkdirSync(path.dirname(executablePath), { recursive: true })
  writeFileSync(executablePath, `#!/bin/sh\n${'# fixture\n'.repeat(200)}`)
  writeFileSync(helperPath, `#!/bin/sh\n${'# helper\n'.repeat(200)}`)
  chmodSync(executablePath, 0o755)
  chmodSync(helperPath, 0o755)
  const archivePath = path.join(root, 'runtime.tgz')
  execFileSync(process.platform === 'win32' ? 'tar' : '/usr/bin/tar', ['-czf', archivePath, '-C', path.dirname(packageRoot), 'package'])
  const integrity = `sha512-${createHash('sha512').update(readFileSync(archivePath)).digest('base64')}`
  const executableIntegrity = `sha512-${createHash('sha512').update(readFileSync(executablePath)).digest('base64')}`
  const helperIntegrity = `sha512-${createHash('sha512').update(readFileSync(helperPath)).digest('base64')}`
  return { root, archivePath, integrity, executableIntegrity, helperIntegrity }
}

function writeManifest(
  root: string,
  integrity: string,
  executableIntegrity: string,
  helperIntegrity: string,
  executablePath = 'package/bin/agent',
): string {
  const manifestPath = path.join(root, 'manifest.yaml')
  writeFileSync(manifestPath, `schemaVersion: 1
agents:
  codex:
    version: "1.2.3"
    platforms:
      linux-x64:
        chmod: []
        download:
          url: https://registry.npmjs.org/@fixture/agent/-/agent-1.2.3.tgz
          integrity: ${integrity}
          executablePath: ${executablePath}
          fileIntegrities:
            package/bin/agent: ${executableIntegrity}
            package/bin/helper: ${helperIntegrity}
`)
  return manifestPath
}

test('agent runtime installer verifies integrity and atomically caches the executable', async () => {
  const fixture = fixtureArchive()
  const runtimeRoot = path.join(fixture.root, 'cache')
  const manifestPath = writeManifest(
    fixture.root,
    fixture.integrity,
    fixture.executableIntegrity,
    fixture.helperIntegrity,
  )
  let downloads = 0
  const fetchImpl: typeof fetch = async () => {
    downloads += 1
    return new Response(readFileSync(fixture.archivePath), { status: 200 })
  }
  const options = {
    agentId: 'codex' as const,
    platform: 'linux' as const,
    arch: 'x64',
    manifestPath,
    runtimeRoot,
    fetchImpl,
  }

  const executable = await ensureAgentRuntimeExecutable(options)
  assert.equal(existsSync(executable), true)
  assert.equal(await resolveInstalledAgentRuntimeExecutable(options), executable)
  assert.equal(await ensureAgentRuntimeExecutable(options), executable)
  assert.equal(downloads, 1)

  const installRoot = path.dirname(path.dirname(path.dirname(executable)))
  const marker = JSON.parse(readFileSync(path.join(installRoot, '.radius-runtime.json'), 'utf8'))
  assert.equal(marker.agentId, 'codex')
  assert.equal(marker.version, '1.2.3')
  assert.equal(marker.integrity, fixture.integrity)
})

test('agent runtime installer repairs tampered cached executables and helpers', async () => {
  const fixture = fixtureArchive()
  const runtimeRoot = path.join(fixture.root, 'cache')
  const manifestPath = writeManifest(
    fixture.root,
    fixture.integrity,
    fixture.executableIntegrity,
    fixture.helperIntegrity,
  )
  let downloads = 0
  const fetchImpl: typeof fetch = async () => {
    downloads += 1
    return new Response(readFileSync(fixture.archivePath), { status: 200 })
  }
  const options = {
    agentId: 'codex' as const,
    platform: 'linux' as const,
    arch: 'x64',
    manifestPath,
    runtimeRoot,
    fetchImpl,
  }

  const executable = await ensureAgentRuntimeExecutable(options)
  const installRoot = path.dirname(path.dirname(path.dirname(executable)))
  const helper = path.join(installRoot, 'package', 'bin', 'helper')

  writeFileSync(executable, `#!/bin/sh\n${'# replaced\n'.repeat(200)}`)
  chmodSync(executable, 0o755)
  assert.equal(await resolveInstalledAgentRuntimeExecutable(options), null)
  assert.equal(await ensureAgentRuntimeExecutable(options), executable)
  assert.equal(downloads, 2)

  writeFileSync(helper, `#!/bin/sh\n${'# modified helper\n'.repeat(200)}`)
  chmodSync(helper, 0o755)
  assert.equal(await resolveInstalledAgentRuntimeExecutable(options), null)
  assert.equal(await ensureAgentRuntimeExecutable(options), executable)
  assert.equal(downloads, 3)

  rmSync(executable)
  symlinkSync('/bin/sh', executable)
  assert.equal(await resolveInstalledAgentRuntimeExecutable(options), null)
  assert.equal(await ensureAgentRuntimeExecutable(options), executable)
  assert.equal(downloads, 4)
})

test('agent runtime installer fails closed when a tampered cache cannot be repaired', async () => {
  const fixture = fixtureArchive()
  const runtimeRoot = path.join(fixture.root, 'cache')
  const manifestPath = writeManifest(
    fixture.root,
    fixture.integrity,
    fixture.executableIntegrity,
    fixture.helperIntegrity,
  )
  const options = {
    agentId: 'codex' as const,
    platform: 'linux' as const,
    arch: 'x64',
    manifestPath,
    runtimeRoot,
    fetchImpl: async () => new Response(readFileSync(fixture.archivePath), { status: 200 }),
  }
  const executable = await ensureAgentRuntimeExecutable(options)
  writeFileSync(executable, 'truncated')

  assert.equal(await resolveInstalledAgentRuntimeExecutable(options), null)
  await assert.rejects(
    () => ensureAgentRuntimeExecutable({
      ...options,
      fetchImpl: async () => {
        throw new Error('offline')
      },
    }),
    /offline/,
  )
  assert.equal(await resolveInstalledAgentRuntimeExecutable(options), null)
})

test('agent runtime installer rejects an archive whose pinned integrity does not match', async () => {
  const fixture = fixtureArchive()
  const runtimeRoot = path.join(fixture.root, 'cache')
  const manifestPath = writeManifest(
    fixture.root,
    'sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
    fixture.executableIntegrity,
    fixture.helperIntegrity,
  )

  await assert.rejects(
    () => ensureAgentRuntimeExecutable({
      agentId: 'codex',
      platform: 'linux',
      arch: 'x64',
      manifestPath,
      runtimeRoot,
      fetchImpl: async () => new Response(readFileSync(fixture.archivePath), { status: 200 }),
    }),
    /integrity mismatch/,
  )
  assert.equal(await resolveInstalledAgentRuntimeExecutable({
    agentId: 'codex',
    platform: 'linux',
    arch: 'x64',
    manifestPath,
    runtimeRoot,
  }), null)
})

test('agent runtime installer rejects executable paths outside the install directory', async () => {
  const fixture = fixtureArchive()
  const manifestPath = writeManifest(
    fixture.root,
    fixture.integrity,
    fixture.executableIntegrity,
    fixture.helperIntegrity,
    '../../agent',
  )
  await assert.rejects(
    () => resolveInstalledAgentRuntimeExecutable({
      agentId: 'codex',
      platform: 'linux',
      arch: 'x64',
      manifestPath,
      runtimeRoot: path.join(fixture.root, 'cache'),
    }),
    /must stay inside/,
  )
})

test('agent runtime installer rejects Windows drive-qualified executable paths', async () => {
  const fixture = fixtureArchive()
  const manifestPath = writeManifest(
    fixture.root,
    fixture.integrity,
    fixture.executableIntegrity,
    fixture.helperIntegrity,
    'C:/Windows/System32/cmd.exe',
  )
  await assert.rejects(
    () => resolveInstalledAgentRuntimeExecutable({
      agentId: 'codex',
      platform: 'linux',
      arch: 'x64',
      manifestPath,
      runtimeRoot: path.join(fixture.root, 'cache'),
    }),
    /must stay inside/,
  )
})

test('Windows signer names come from the certificate CN and O attributes', () => {
  assert.deepEqual(
    windowsSubjectNames('CN="Anthropic, PBC", O="Anthropic, PBC", L=San Francisco, S=California, C=US'),
    ['Anthropic, PBC', 'Anthropic, PBC'],
  )
  assert.deepEqual(windowsSubjectNames('CN=Example Corp, OU=Anthropic, PBC, C=US'), ['Example Corp'])
  assert.deepEqual(windowsSubjectNames('CN="Quote ""Inc""", C=US'), ['Quote "Inc"'])
  assert.deepEqual(windowsSubjectNames(''), [])
})

test('the shipped manifest pins a signed Claude Code download for Windows', () => {
  const manifestPath = path.resolve('resources/agent-binaries.yaml')
  const manifest = readFileSync(manifestPath, 'utf8')
  for (const arch of ['x64', 'arm64']) {
    const plan = resolveAgentRuntimeDownloadPlan({ agentId: 'claude-code', platform: 'win32', arch, manifestPath })
    assert.equal(plan.target, `win32-${arch}`)
    assert.ok(plan.url.endsWith(`/claude-agent-sdk-win32-${arch}-${plan.version}.tgz`), plan.url)
    assert.equal(plan.executablePath, 'package/claude.exe')
    assert.match(plan.executableIntegrity, /^sha512-/)
  }
  assert.equal(manifest.match(/windowsSigner: "Anthropic, PBC"/g)?.length, 2)
})

test('the shipped manifest pins a signed Codex download for Windows', () => {
  const manifestPath = path.resolve('resources/agent-binaries.yaml')
  const manifest = readFileSync(manifestPath, 'utf8')
  for (const [arch, triple] of [['x64', 'x86_64-pc-windows-msvc'], ['arm64', 'aarch64-pc-windows-msvc']]) {
    const plan = resolveAgentRuntimeDownloadPlan({ agentId: 'codex', platform: 'win32', arch, manifestPath })
    assert.equal(plan.target, `win32-${arch}`)
    assert.ok(plan.url.endsWith(`/codex-${plan.version}-win32-${arch}.tgz`), plan.url)
    assert.equal(plan.executablePath, `package/vendor/${triple}/bin/codex.exe`)
    assert.match(plan.executableIntegrity, /^sha512-/)
  }
  assert.equal(manifest.match(/windowsSigner: "OpenAI OpCo, LLC"/g)?.length, 2)
})

test('agent runtime installer immediately recovers a lock owned by a dead process', async () => {
  const fixture = fixtureArchive()
  const runtimeRoot = path.join(fixture.root, 'cache')
  const manifestPath = writeManifest(
    fixture.root,
    fixture.integrity,
    fixture.executableIntegrity,
    fixture.helperIntegrity,
  )
  const options = {
    agentId: 'codex' as const,
    platform: 'linux' as const,
    arch: 'x64',
    manifestPath,
    runtimeRoot,
    fetchImpl: async () => new Response(readFileSync(fixture.archivePath), { status: 200 }),
  }
  const metadata = resolveAgentRuntimeInstallMetadata(options)
  const lockPath = `${metadata.installDirectory}.lock`
  mkdirSync(lockPath, { recursive: true })
  writeFileSync(path.join(lockPath, '.radius-lock.json'), JSON.stringify({
    schemaVersion: 1,
    pid: 2_147_483_647,
  }))

  const startedAt = Date.now()
  assert.equal(await ensureAgentRuntimeExecutable(options), metadata.executablePath)
  assert.ok(Date.now() - startedAt < 5_000)
})

test('agent runtime installer validates a cached runtime once per process until a pinned file changes', async () => {
  resetAgentRuntimeValidationCache()
  const fixture = fixtureArchive()
  const runtimeRoot = path.join(fixture.root, 'cache')
  const manifestPath = writeManifest(
    fixture.root,
    fixture.integrity,
    fixture.executableIntegrity,
    fixture.helperIntegrity,
  )
  const fetchImpl: typeof fetch = async () => new Response(readFileSync(fixture.archivePath), { status: 200 })
  const options = {
    agentId: 'codex' as const,
    platform: 'linux' as const,
    arch: 'x64',
    manifestPath,
    runtimeRoot,
    fetchImpl,
  }

  const executable = await ensureAgentRuntimeExecutable(options)
  const afterInstall = getAgentRuntimeValidationStats()

  // The turn-start path asks main and the worker the same question repeatedly;
  // with the files untouched every later call is a stat-only cache hit.
  for (let index = 0; index < 5; index += 1) {
    assert.equal(await resolveInstalledAgentRuntimeExecutable(options), executable)
  }
  assert.equal(await ensureAgentRuntimeExecutable(options), executable)
  const afterRepeats = getAgentRuntimeValidationStats()
  assert.equal(afterRepeats.fullValidations, afterInstall.fullValidations)
  assert.equal(afterRepeats.cacheHits, afterInstall.cacheHits + 6)

  // Rewriting a pinned helper changes its size/ctime: the cache must not mask it.
  const helper = path.join(path.dirname(path.dirname(path.dirname(executable))), 'package', 'bin', 'helper')
  writeFileSync(helper, `#!/bin/sh\n${'# modified helper\n'.repeat(200)}`)
  chmodSync(helper, 0o755)
  assert.equal(await resolveInstalledAgentRuntimeExecutable(options), null)
  assert.equal(getAgentRuntimeValidationStats().fullValidations, afterRepeats.fullValidations + 1)

  // Repairing reinstalls; the fresh install is validated once and cached again.
  assert.equal(await ensureAgentRuntimeExecutable(options), executable)
  const afterRepair = getAgentRuntimeValidationStats()
  assert.equal(await resolveInstalledAgentRuntimeExecutable(options), executable)
  assert.equal(getAgentRuntimeValidationStats().fullValidations, afterRepair.fullValidations)
  assert.equal(getAgentRuntimeValidationStats().cacheHits, afterRepair.cacheHits + 1)
  rmSync(fixture.root, { recursive: true, force: true })
})

test('agent runtime installer shares one in-flight validation between concurrent callers', async () => {
  resetAgentRuntimeValidationCache()
  const fixture = fixtureArchive()
  const runtimeRoot = path.join(fixture.root, 'cache')
  const manifestPath = writeManifest(fixture.root, fixture.integrity, fixture.executableIntegrity, fixture.helperIntegrity)
  const fetchImpl: typeof fetch = async () => new Response(readFileSync(fixture.archivePath), { status: 200 })
  const options = { agentId: 'codex' as const, platform: 'linux' as const, arch: 'x64', manifestPath, runtimeRoot, fetchImpl }
  const executable = await ensureAgentRuntimeExecutable(options)
  resetAgentRuntimeValidationCache()

  // Startup provisioning and the first turn ask about the same install at once.
  const results = await Promise.all([
    resolveInstalledAgentRuntimeExecutable(options),
    resolveInstalledAgentRuntimeExecutable(options),
    resolveInstalledAgentRuntimeExecutable(options),
  ])
  assert.deepEqual(results, [executable, executable, executable])
  assert.equal(getAgentRuntimeValidationStats().fullValidations, 1)
  rmSync(fixture.root, { recursive: true, force: true })
})
