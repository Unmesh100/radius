#!/usr/bin/env node
// Stages the pinned Amika tools into resources/amika so they ship inside the
// app: Amika's CLI (reaches a person's other Macs), its host daemon
// amika-hostd (makes this Mac reachable) and amikad (what the daemon runs on a
// bare-metal host). Every archive is checked against the SHA-256 pinned in
// resources/amika-runtime.json before anything is unpacked.
//
//   node scripts/stage-amika-runtime.mjs            download what is missing
//   node scripts/stage-amika-runtime.mjs --check    exit 1 unless already staged
//
// RADIUS_AMIKA_ARCHIVE_DIR=<dir> reads the archives from a folder instead of
// the network (CI caches, tests).
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const radiusRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export function readAmikaRuntimeManifest(root = radiusRoot) {
  return JSON.parse(readFileSync(path.join(root, 'resources', 'amika-runtime.json'), 'utf8'))
}

/** Every archive the manifest pins, with where its payload lands under resources/amika. */
export function amikaRuntimeArtifacts(manifest) {
  const artifacts = []
  for (const tool of ['cli', 'amikad']) {
    const name = tool === 'cli' ? 'amika' : 'amikad'
    for (const [platform, entry] of Object.entries(manifest[tool].platforms)) {
      artifacts.push({
        archive: entry.archive,
        from: entry.executable,
        kind: 'file',
        sha256: entry.sha256,
        tag: manifest[tool].tag,
        to: path.join(tool, platform, name),
      })
    }
  }
  artifacts.push({
    archive: manifest.hostd.archive,
    from: manifest.hostd.root,
    kind: 'tree',
    sha256: manifest.hostd.sha256,
    tag: manifest.hostd.tag,
    to: 'hostd',
  })
  return artifacts
}

function stagedManifest(manifest) {
  return {
    schemaVersion: 1,
    cli: manifest.cli.version,
    amikad: manifest.amikad.version,
    hostd: manifest.hostd.version,
    hostdEntry: manifest.hostd.entry,
    // Changes whenever any pinned archive does, so a stale staging is never shipped.
    fingerprint: createHash('sha256').update(JSON.stringify(amikaRuntimeArtifacts(manifest).map((a) => [a.to, a.sha256]))).digest('hex'),
  }
}

export function amikaRuntimeIsStaged(root = radiusRoot, manifest = readAmikaRuntimeManifest(root)) {
  const out = path.join(root, 'resources', 'amika')
  try {
    const staged = JSON.parse(readFileSync(path.join(out, 'manifest.json'), 'utf8'))
    if (staged.fingerprint !== stagedManifest(manifest).fingerprint) return false
  } catch {
    return false
  }
  return amikaRuntimeArtifacts(manifest).every((artifact) => existsSync(
    path.join(out, artifact.kind === 'tree' ? path.join(artifact.to, manifest.hostd.entry) : artifact.to),
  ))
}

async function readArchive(artifact, manifest, fetchImpl) {
  const local = process.env.RADIUS_AMIKA_ARCHIVE_DIR?.trim()
  if (local) return readFileSync(path.join(local, artifact.archive))
  const url = `${manifest.source}/${encodeURIComponent(artifact.tag)}/${artifact.archive}`
  const response = await fetchImpl(url, { redirect: 'follow', signal: globalThis.AbortSignal.timeout(120_000) })
  if (!response.ok) throw new Error(`Could not download ${artifact.archive}: HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

function assertSafeArchive(archivePath) {
  const names = execFileSync('/usr/bin/tar', ['-tzf', archivePath], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split('\n').filter(Boolean)
  if (names.length === 0) throw new Error(`${path.basename(archivePath)} is empty`)
  for (const name of names) {
    if (path.isAbsolute(name) || name.split('/').includes('..')) throw new Error(`${path.basename(archivePath)} has an unsafe entry: ${name}`)
  }
  const verbose = execFileSync('/usr/bin/tar', ['-tvzf', archivePath], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  if (verbose.split('\n').some((line) => /^[lh]/u.test(line))) throw new Error(`${path.basename(archivePath)} contains a link entry`)
}

export async function stageAmikaRuntime({ root = radiusRoot, fetchImpl = fetch, log = console.log, platform = process.platform } = {}) {
  if (platform !== 'darwin') {
    // Amika publishes macOS builds only, and the staging needs /usr/bin/tar.
    // Leave an empty folder so electron-builder's extraResources entry resolves.
    mkdirSync(path.join(root, 'resources', 'amika'), { recursive: true })
    log(`[stage-amika-runtime] skipped: no Amika builds for ${platform}`)
    return false
  }
  const manifest = readAmikaRuntimeManifest(root)
  if (amikaRuntimeIsStaged(root, manifest)) {
    log('[stage-amika-runtime] already staged')
    return false
  }
  const out = path.join(root, 'resources', 'amika')
  const work = mkdtempSync(path.join(tmpdir(), 'radius-amika-stage-'))
  const next = path.join(work, 'amika')
  try {
    for (const artifact of amikaRuntimeArtifacts(manifest)) {
      const bytes = await readArchive(artifact, manifest, fetchImpl)
      const digest = createHash('sha256').update(bytes).digest('hex')
      if (digest !== artifact.sha256) {
        throw new Error(`${artifact.archive} does not match its pinned SHA-256 (got ${digest})`)
      }
      const archivePath = path.join(work, artifact.archive)
      writeFileSync(archivePath, bytes)
      assertSafeArchive(archivePath)
      const unpacked = path.join(work, `unpacked-${artifact.archive}`)
      mkdirSync(unpacked, { recursive: true })
      execFileSync('/usr/bin/tar', ['-xzf', archivePath, '-C', unpacked])
      const source = path.join(unpacked, artifact.from)
      const target = path.join(next, artifact.to)
      mkdirSync(path.dirname(target), { recursive: true })
      cpSync(source, target, { recursive: artifact.kind === 'tree' })
      if (artifact.kind === 'file') chmodSync(target, 0o755)
      log(`[stage-amika-runtime] ${artifact.archive} -> resources/amika/${artifact.to}`)
    }
    writeFileSync(path.join(next, 'manifest.json'), `${JSON.stringify(stagedManifest(manifest), null, 2)}\n`)
    rmSync(out, { recursive: true, force: true })
    mkdirSync(path.dirname(out), { recursive: true })
    try {
      renameSync(next, out)
    } catch {
      // A temporary folder on another volume cannot be renamed into place.
      cpSync(next, out, { recursive: true })
    }
    return true
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const ok = process.platform !== 'darwin' || amikaRuntimeIsStaged()
    console.log(ok ? '[stage-amika-runtime] staged' : '[stage-amika-runtime] NOT staged: run `pnpm stage:amika-runtime`')
    process.exit(ok ? 0 : 1)
  }
  await stageAmikaRuntime()
}
