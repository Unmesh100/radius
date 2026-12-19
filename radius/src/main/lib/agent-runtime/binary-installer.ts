import { createHash, randomUUID } from 'node:crypto'
import {
  constants as fsConstants,
  createReadStream,
  createWriteStream,
  existsSync as nodeExistsSync,
  readFileSync,
} from 'node:fs'
import {
  access,
  chmod,
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

import { logFirstTurnTiming } from '@main/lib/agent-runtime/first-turn-timing.ts'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import YAML from 'yaml'
import { readMachOArchitectures } from './macho-architecture'

const execFileAsync = promisify(execFile)
const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000
const INSTALL_LOCK_TIMEOUT_MS = 10 * 60 * 1000
const INSTALL_LOCK_STALE_MS = 20 * 60 * 1000
const INSTALL_LOCK_OWNER_GRACE_MS = 5_000
const INSTALL_LOCK_OWNER_FILE = '.radius-lock.json'
const MINIMUM_EXECUTABLE_BYTES = 1024

export type DownloadableAgentRuntimeId = 'codex' | 'claude-code' | 'antigravity'

interface AgentRuntimeDownload {
  url: string
  integrity: string
  executablePath: string
  teamIdentifier?: string
  /** Authenticode signer (certificate CN or O) required on Windows executables. */
  windowsSigner?: string
  fileIntegrities: Record<string, string>
}

interface AgentRuntimePlatform {
  chmod: string[]
  download?: AgentRuntimeDownload
}

interface AgentRuntimeDefinition {
  version: string
  platforms: Record<string, AgentRuntimePlatform>
}

interface AgentRuntimeManifest {
  agents: Record<string, AgentRuntimeDefinition>
}

export interface AgentRuntimeInstallerOptions {
  agentId: DownloadableAgentRuntimeId
  platform?: NodeJS.Platform
  arch?: string
  cwd?: string
  resourcesPath?: string
  manifestPath?: string
  runtimeRoot?: string
  existsSync?: (filePath: string) => boolean
  fetchImpl?: typeof fetch
}

interface ResolvedAgentRuntimeInstall {
  agentId: DownloadableAgentRuntimeId
  version: string
  target: string
  runtimeRoot: string
  installDirectory: string
  executablePath: string
  markerPath: string
  platform: NodeJS.Platform
  arch: string
  download: AgentRuntimeDownload
  chmodPaths: string[]
}

export interface AgentRuntimeInstallMetadata {
  agentId: DownloadableAgentRuntimeId
  version: string
  target: string
  runtimeRoot: string
  installDirectory: string
  executablePath: string
  markerPath: string
  platform: NodeJS.Platform
  arch: string
}

const installs = new Map<string, Promise<string>>()
const manifestCache = new Map<string, AgentRuntimeManifest>()

function normalizeArch(value: string): string {
  if (value === 'amd64') return 'x64'
  if (value === 'aarch64') return 'arm64'
  return value
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))]
}

function defaultResourcesPath(): string | undefined {
  return (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
}

function manifestCandidates(options: AgentRuntimeInstallerOptions): string[] {
  const cwd = options.cwd ?? process.cwd()
  const resourcesPath = options.resourcesPath ?? defaultResourcesPath()
  return unique([
    options.manifestPath ?? '',
    resourcesPath ? path.join(resourcesPath, 'agent-runtimes', 'manifest.yaml') : '',
    resourcesPath ? path.join(resourcesPath, 'agent-binaries.yaml') : '',
    path.join(cwd, 'resources', 'agent-binaries.yaml'),
    path.join(cwd, 'radius', 'resources', 'agent-binaries.yaml'),
  ])
}

function resolveManifestPath(options: AgentRuntimeInstallerOptions): string {
  const existsSync = options.existsSync ?? nodeExistsSync
  const manifestPath = manifestCandidates(options).find((candidate) => existsSync(candidate))
  if (!manifestPath) {
    throw new Error('Radius agent runtime manifest was not found in the app resources.')
  }
  return manifestPath
}

function readManifest(manifestPath: string): AgentRuntimeManifest {
  const cached = manifestCache.get(manifestPath)
  if (cached) return cached
  const parsed = YAML.parse(readFileSync(manifestPath, 'utf8')) as unknown
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid Radius agent runtime manifest at ${manifestPath}`)
  }
  const root = parsed as { schemaVersion?: unknown; agents?: unknown }
  if (root.schemaVersion !== 1 || !root.agents || typeof root.agents !== 'object' || Array.isArray(root.agents)) {
    throw new Error(`Unsupported Radius agent runtime manifest at ${manifestPath}`)
  }
  const manifest = { agents: root.agents as Record<string, AgentRuntimeDefinition> }
  manifestCache.set(manifestPath, manifest)
  return manifest
}

function stringValue(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} must be a non-empty string.`)
  return value.trim()
}

/** Read the release-pinned package version without installing or launching an agent. */
export function resolveAgentRuntimeVersion(options: AgentRuntimeInstallerOptions): string {
  const manifest = readManifest(resolveManifestPath(options))
  return stringValue(manifest.agents[options.agentId]?.version, `agents.${options.agentId}.version`)
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((entry) => String(entry || '').trim()).filter(Boolean)
}

function isTrustedRuntimeDownload(url: URL, agentId: DownloadableAgentRuntimeId): boolean {
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false
  if (agentId === 'antigravity') {
    return url.hostname === 'storage.googleapis.com'
      && url.pathname.startsWith('/antigravity-public/antigravity-cli/')
  }
  return url.hostname === 'registry.npmjs.org'
}

function validateDownload(value: unknown, label: string, agentId: DownloadableAgentRuntimeId): AgentRuntimeDownload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} does not declare a downloadable runtime.`)
  }
  const record = value as Record<string, unknown>
  const url = stringValue(record.url, `${label}.url`)
  if (!isTrustedRuntimeDownload(new URL(url), agentId)) {
    const origin = agentId === 'antigravity' ? 'Google Antigravity CLI release bucket' : 'registry.npmjs.org HTTPS origin'
    throw new Error(`${label}.url must use the trusted ${origin}.`)
  }
  const integrity = stringValue(record.integrity, `${label}.integrity`)
  if (!/^sha512-[A-Za-z0-9+/]+={0,2}$/u.test(integrity)) {
    throw new Error(`${label}.integrity must be a pinned sha512 SRI value.`)
  }
  const executablePath = stringValue(record.executablePath, `${label}.executablePath`)
  assertSafeRelativePath(executablePath, `${label}.executablePath`)
  if (!record.fileIntegrities || typeof record.fileIntegrities !== 'object' || Array.isArray(record.fileIntegrities)) {
    throw new Error(`${label}.fileIntegrities must pin the executable runtime files.`)
  }
  const fileIntegrities: Record<string, string> = {}
  for (const [rawPath, rawIntegrity] of Object.entries(record.fileIntegrities as Record<string, unknown>)) {
    const filePath = stringValue(rawPath, `${label}.fileIntegrities path`).replaceAll('\\', '/')
    assertSafeRelativePath(filePath, `${label}.fileIntegrities.${filePath}`)
    const fileIntegrity = stringValue(rawIntegrity, `${label}.fileIntegrities.${filePath}`)
    if (!/^sha512-[A-Za-z0-9+/]+={0,2}$/u.test(fileIntegrity)) {
      throw new Error(`${label}.fileIntegrities.${filePath} must be a pinned sha512 SRI value.`)
    }
    fileIntegrities[filePath] = fileIntegrity
  }
  if (Object.keys(fileIntegrities).length === 0 || !fileIntegrities[executablePath]) {
    throw new Error(`${label}.fileIntegrities must include ${executablePath}.`)
  }
  const teamIdentifier = typeof record.teamIdentifier === 'string' && record.teamIdentifier.trim()
    ? record.teamIdentifier.trim()
    : undefined
  const windowsSigner = typeof record.windowsSigner === 'string' && record.windowsSigner.trim()
    ? record.windowsSigner.trim()
    : undefined
  return {
    url,
    integrity,
    executablePath,
    fileIntegrities,
    ...(teamIdentifier ? { teamIdentifier } : {}),
    ...(windowsSigner ? { windowsSigner } : {}),
  }
}

export function resolveAgentRuntimeRoot(env: NodeJS.ProcessEnv = process.env): string {
  const runtimeRoot = env.RADIUS_AGENT_RUNTIME_ROOT?.trim()
  if (runtimeRoot) return path.resolve(runtimeRoot)
  const userDataPath = env.RADIUS_USER_DATA_PATH?.trim()
    || env.BROWSER_SHELL_USER_DATA_DIR?.trim()
  return path.resolve(userDataPath || path.join(homedir(), '.radius'), 'agent-runtimes')
}

function resolveInstall(options: AgentRuntimeInstallerOptions): ResolvedAgentRuntimeInstall {
  const manifestPath = resolveManifestPath(options)
  const manifest = readManifest(manifestPath)
  const definition = manifest.agents[options.agentId]
  if (!definition || typeof definition !== 'object') {
    throw new Error(`Agent runtime ${options.agentId} is not declared in ${manifestPath}.`)
  }
  const version = stringValue(definition.version, `agents.${options.agentId}.version`)
  const platform = options.platform ?? process.platform
  const arch = normalizeArch(options.arch ?? process.arch)
  const target = `${platform}-${arch}`
  const platformDefinition = definition.platforms?.[target]
  if (!platformDefinition || typeof platformDefinition !== 'object') {
    throw new Error(`Agent runtime ${options.agentId}@${version} does not support ${target}.`)
  }
  const download = validateDownload(platformDefinition.download, `agents.${options.agentId}.platforms.${target}.download`, options.agentId)
  const runtimeRoot = path.resolve(options.runtimeRoot ?? resolveAgentRuntimeRoot())
  const installDirectory = path.join(runtimeRoot, options.agentId, version, target)
  return {
    agentId: options.agentId,
    version,
    target,
    runtimeRoot,
    installDirectory,
    executablePath: path.join(installDirectory, ...download.executablePath.split('/')),
    markerPath: path.join(installDirectory, '.radius-runtime.json'),
    platform,
    arch,
    download,
    chmodPaths: stringArray(platformDefinition.chmod),
  }
}

/** What it takes to install one pinned runtime somewhere else: the verified download and its executable. */
export interface AgentRuntimeDownloadPlan {
  version: string
  target: string
  url: string
  integrity: string
  /** The executable inside the extracted archive, e.g. `package/claude`. */
  executablePath: string
  executableIntegrity: string
  teamIdentifier?: string
}

export function resolveAgentRuntimeDownloadPlan(options: AgentRuntimeInstallerOptions): AgentRuntimeDownloadPlan {
  const install = resolveInstall(options)
  return {
    version: install.version,
    target: install.target,
    url: install.download.url,
    integrity: install.download.integrity,
    executablePath: install.download.executablePath,
    executableIntegrity: install.download.fileIntegrities[install.download.executablePath],
    ...(install.download.teamIdentifier ? { teamIdentifier: install.download.teamIdentifier } : {}),
  }
}

export function resolveAgentRuntimeInstallMetadata(
  options: AgentRuntimeInstallerOptions,
): AgentRuntimeInstallMetadata {
  const install = resolveInstall(options)
  return {
    agentId: install.agentId,
    version: install.version,
    target: install.target,
    runtimeRoot: install.runtimeRoot,
    installDirectory: install.installDirectory,
    executablePath: install.executablePath,
    markerPath: install.markerPath,
    platform: install.platform,
    arch: install.arch,
  }
}

function assertSafeRelativePath(value: string, label: string): void {
  const normalized = value.replaceAll('\\', '/')
  if (
    normalized.startsWith('/')
    || /^[A-Za-z]:/u.test(normalized)
    || normalized.split('/').some((segment) => segment === '..')
  ) {
    throw new Error(`${label} must stay inside the runtime install directory.`)
  }
}

async function markerMatches(install: ResolvedAgentRuntimeInstall): Promise<boolean> {
  try {
    const [marker, markerStat] = await Promise.all([
      readFile(install.markerPath, 'utf8'),
      lstat(install.markerPath),
    ])
    const parsed = JSON.parse(marker) as Record<string, unknown>
    return markerStat.isFile()
      && parsed.schemaVersion === 1
      && parsed.agentId === install.agentId
      && parsed.version === install.version
      && parsed.target === install.target
      && parsed.integrity === install.download.integrity
  } catch {
    return false
  }
}

async function hashFile(filePath: string): Promise<string> {
  const hash = createHash('sha512')
  await pipeline(createReadStream(filePath), hash)
  return `sha512-${hash.digest('base64')}`
}

async function assertPinnedRuntimeFile(
  installDirectory: string,
  relativePath: string,
  expectedIntegrity: string,
  platform: NodeJS.Platform,
): Promise<void> {
  const segments = relativePath.split('/')
  let currentPath = installDirectory
  for (let index = 0; index < segments.length; index += 1) {
    currentPath = path.join(currentPath, segments[index])
    const entry = await lstat(currentPath)
    if (index < segments.length - 1) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) {
        throw new Error(`Cached agent runtime path is not a real directory: ${relativePath}`)
      }
      continue
    }
    if (!entry.isFile() || entry.isSymbolicLink() || entry.size < MINIMUM_EXECUTABLE_BYTES) {
      throw new Error(`Cached agent runtime file is invalid: ${relativePath}`)
    }
  }
  if (await hashFile(currentPath) !== expectedIntegrity) {
    throw new Error(`Cached agent runtime integrity mismatch: ${relativePath}`)
  }
  if (platform !== 'win32') await access(currentPath, fsConstants.X_OK)
}

async function validatePinnedRuntimeFiles(
  install: ResolvedAgentRuntimeInstall,
  installDirectory: string,
): Promise<void> {
  const rootStat = await lstat(installDirectory)
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error(`Cached agent runtime directory is invalid: ${installDirectory}`)
  }
  for (const [relativePath, integrity] of Object.entries(install.download.fileIntegrities)) {
    await assertPinnedRuntimeFile(installDirectory, relativePath, integrity, install.platform)
  }
}

function windowsSystem32(env: NodeJS.ProcessEnv = process.env): string {
  return path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32')
}

function tarCommand(platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    // Windows 10 1803+ ships bsdtar as System32\tar.exe. Use it by absolute path
    // so a tar.exe earlier on PATH (Git for Windows, MSYS) cannot be picked up.
    const systemTar = path.win32.join(windowsSystem32(), 'tar.exe')
    if (!nodeExistsSync(systemTar)) {
      throw new Error('Radius needs the Windows built-in tar.exe (Windows 10 1803 or later) to install agent runtimes.')
    }
    return systemTar
  }
  if (nodeExistsSync('/usr/bin/tar')) return '/usr/bin/tar'
  if (nodeExistsSync('/bin/tar')) return '/bin/tar'
  return 'tar'
}

async function validateTarArchive(command: string, archivePath: string): Promise<void> {
  const [{ stdout: names }, { stdout: verbose }] = await Promise.all([
    execFileAsync(command, ['-tzf', archivePath], { maxBuffer: 32 * 1024 * 1024 }),
    execFileAsync(command, ['-tvzf', archivePath], { maxBuffer: 32 * 1024 * 1024 }),
  ])
  const entries = names.split(/\r?\n/u).filter(Boolean)
  if (entries.length === 0) throw new Error('Downloaded agent runtime archive is empty.')
  for (const entry of entries) assertSafeRelativePath(entry, `archive entry ${entry}`)
  for (const line of verbose.split(/\r?\n/u)) {
    if (/^[lh]/u.test(line)) throw new Error('Downloaded agent runtime archive contains a link entry.')
  }
}

async function verifyRuntimeSignature(install: ResolvedAgentRuntimeInstall, executablePath: string): Promise<void> {
  if (install.platform === 'darwin') await verifyDarwinSignature(install, executablePath)
  else if (install.platform === 'win32') await verifyWindowsSignature(install, executablePath)
}

/** Parses the CN and O attributes out of an X.500 subject such as `CN="Anthropic, PBC", O="Anthropic, PBC", C=US`. */
export function windowsSubjectNames(subject: string): string[] {
  const names: string[] = []
  for (const match of subject.matchAll(/(?:^|,)\s*(CN|O)=(?:"((?:[^"]|"")*)"|([^,]*))/gu)) {
    const value = (match[2] !== undefined ? match[2].replaceAll('""', '"') : match[3] ?? '').trim()
    if (value) names.push(value)
  }
  return names
}

async function verifyWindowsSignature(install: ResolvedAgentRuntimeInstall, executablePath: string): Promise<void> {
  const expectedSigner = install.download.windowsSigner
  if (!expectedSigner) throw new Error(`Agent runtime ${install.agentId} is missing its expected Windows signer.`)
  const powershell = path.win32.join(windowsSystem32(), 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  // The path travels in an environment variable so it is never parsed as script.
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$s = Get-AuthenticodeSignature -LiteralPath $env:RADIUS_AUTHENTICODE_PATH',
    "[pscustomobject]@{ status = $s.Status.ToString(); subject = if ($s.SignerCertificate) { $s.SignerCertificate.Subject } else { '' } } | ConvertTo-Json -Compress",
  ].join('; ')
  const { stdout } = await execFileAsync(
    powershell,
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { env: { ...process.env, RADIUS_AUTHENTICODE_PATH: executablePath }, timeout: 120_000, windowsHide: true },
  )
  const result = JSON.parse(stdout.trim()) as { status?: unknown, subject?: unknown }
  if (result.status !== 'Valid') {
    throw new Error(`Agent runtime ${install.agentId} has an invalid Authenticode signature (${String(result.status)}).`)
  }
  const names = windowsSubjectNames(typeof result.subject === 'string' ? result.subject : '')
  if (!names.includes(expectedSigner)) {
    throw new Error(`Agent runtime ${install.agentId} was signed by an unexpected publisher.`)
  }
}

async function verifyDarwinSignature(install: ResolvedAgentRuntimeInstall, executablePath: string): Promise<void> {
  if (install.platform !== 'darwin') return
  const expectedTeam = install.download.teamIdentifier
  if (!expectedTeam) throw new Error(`Agent runtime ${install.agentId} is missing its expected macOS Team Identifier.`)
  await execFileAsync('/usr/bin/codesign', ['--verify', '--strict', '--verbose=2', executablePath])
  const { stderr } = await execFileAsync('/usr/bin/codesign', ['-dv', '--verbose=4', executablePath])
  const team = /^TeamIdentifier=(.+)$/mu.exec(stderr)?.[1]?.trim()
  if (team !== expectedTeam) {
    throw new Error(`Agent runtime ${install.agentId} was signed by unexpected Team Identifier ${team || 'unknown'}.`)
  }
  if (!(await readMachOArchitectures(executablePath)).includes(install.arch)) {
    throw new Error(`Agent runtime ${install.agentId} does not contain the expected ${install.arch} architecture.`)
  }
}

// A full validation SHA-512-hashes every pinned file (the Codex runtime is
// ~280 MB) and runs `codesign --verify --strict` on the executable. Radius asks
// "is this runtime valid?" on every turn from both the main process and the
// harness worker, so a launch that runs N turns paid for N+ full validations
// (~0.8 s each on an M3 Ultra, far more in a cold-cache VM). Remember successful
// validations per process, keyed by the install directory, and trust them while
// the marker and every pinned file keep the same inode, size, mtime and ctime.
// ctime cannot be set from user space, so a same-size rewrite that restores
// mtime still invalidates the entry; any lstat failure or change falls through
// to a full validation, and entries expire regardless after an hour.
const VALIDATION_CACHE_TTL_MS = 60 * 60 * 1000
interface InstallFingerprint {
  files: string
  validatedAtMs: number
}
const validatedInstalls = new Map<string, InstallFingerprint>()
// Startup provisions every runtime while the first turn (or the model-catalog
// refresh) asks about the same install: share one in-flight validation per
// install directory instead of hashing the same 280 MB twice concurrently.
const inflightValidations = new Map<string, Promise<boolean>>()
const validationStats = { fullValidations: 0, cacheHits: 0 }

/** Test-only visibility into how often the expensive validation actually ran. */
export function getAgentRuntimeValidationStats(): { fullValidations: number; cacheHits: number } {
  return { ...validationStats }
}

/** Test-only: forget every cached validation. */
export function resetAgentRuntimeValidationCache(): void {
  validatedInstalls.clear()
  validationStats.fullValidations = 0
  validationStats.cacheHits = 0
}

async function installFingerprint(install: ResolvedAgentRuntimeInstall): Promise<string> {
  const paths = [
    install.markerPath,
    install.executablePath,
    ...Object.keys(install.download.fileIntegrities).map((relativePath) => (
      path.join(install.installDirectory, ...relativePath.split('/'))
    )),
  ]
  const stats = await Promise.all(paths.map((filePath) => lstat(filePath)))
  return stats.map((entry, index) => (
    `${paths[index]}|${entry.isSymbolicLink() ? 'L' : entry.isFile() ? 'F' : 'X'}|${entry.ino}|${entry.size}|${entry.mtimeMs}|${entry.ctimeMs}`
  )).join('\n')
}

async function installedRuntimeIsValid(install: ResolvedAgentRuntimeInstall): Promise<boolean> {
  const inflight = inflightValidations.get(install.installDirectory)
  if (inflight) return await inflight
  const promise = validateInstalledRuntime(install)
  inflightValidations.set(install.installDirectory, promise)
  try {
    return await promise
  } finally {
    if (inflightValidations.get(install.installDirectory) === promise) inflightValidations.delete(install.installDirectory)
  }
}

async function validateInstalledRuntime(install: ResolvedAgentRuntimeInstall): Promise<boolean> {
  const startedAt = Date.now()
  const cached = validatedInstalls.get(install.installDirectory)
  if (cached) {
    try {
      if (Date.now() - cached.validatedAtMs < VALIDATION_CACHE_TTL_MS && await installFingerprint(install) === cached.files) {
        validationStats.cacheHits += 1
        logFirstTurnTiming('agent-runtime', 'installed-runtime-validation-cached', {
          agentId: install.agentId,
          totalMs: Date.now() - startedAt,
        })
        return true
      }
    } catch {
      // Fall through to a full validation, which reports the failure itself.
    }
    validatedInstalls.delete(install.installDirectory)
  }
  const timing: Record<string, number | boolean> = {}
  let valid = false
  validationStats.fullValidations += 1
  try {
    if (!await markerMatches(install)) return false
    timing.markerMs = Date.now() - startedAt
    await validatePinnedRuntimeFiles(install, install.installDirectory)
    timing.pinnedHashMs = Date.now() - startedAt - Number(timing.markerMs)
    await verifyRuntimeSignature(install, install.executablePath)
    timing.codesignMs = Date.now() - startedAt - Number(timing.markerMs) - Number(timing.pinnedHashMs)
    // Fingerprint after the checks so a file rewritten mid-validation is not
    // remembered as valid.
    validatedInstalls.set(install.installDirectory, {
      files: await installFingerprint(install),
      validatedAtMs: Date.now(),
    })
    valid = true
    return true
  } catch {
    return false
  } finally {
    logFirstTurnTiming('agent-runtime', 'installed-runtime-validated', {
      agentId: install.agentId,
      valid,
      totalMs: Date.now() - startedAt,
      pinnedFiles: Object.keys(install.download.fileIntegrities).length,
      ...timing,
    })
  }
}

async function acquireInstallLock(lockPath: string, install: ResolvedAgentRuntimeInstall): Promise<boolean> {
  const startedAt = Date.now()
  while (Date.now() - startedAt < INSTALL_LOCK_TIMEOUT_MS) {
    try {
      await mkdir(lockPath)
      try {
        await writeFile(path.join(lockPath, INSTALL_LOCK_OWNER_FILE), `${JSON.stringify({
          schemaVersion: 1,
          pid: process.pid,
          createdAt: new Date().toISOString(),
        })}\n`, { mode: 0o600 })
      } catch (error) {
        await rm(lockPath, { recursive: true, force: true })
        throw error
      }
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (await installedRuntimeIsValid(install)) return false
      try {
        const lockStat = await stat(lockPath)
        const lockAgeMs = Date.now() - lockStat.mtimeMs
        let ownerIsDead = false
        try {
          const owner = JSON.parse(
            await readFile(path.join(lockPath, INSTALL_LOCK_OWNER_FILE), 'utf8'),
          ) as { pid?: unknown }
          if (typeof owner.pid === 'number' && Number.isInteger(owner.pid) && owner.pid > 0) {
            try {
              process.kill(owner.pid, 0)
            } catch (ownerError) {
              ownerIsDead = (ownerError as NodeJS.ErrnoException).code === 'ESRCH'
            }
          }
        } catch {
          ownerIsDead = lockAgeMs > INSTALL_LOCK_OWNER_GRACE_MS
        }
        if (ownerIsDead || lockAgeMs > INSTALL_LOCK_STALE_MS) {
          await rm(lockPath, { recursive: true, force: true })
          continue
        }
      } catch {
        continue
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
  throw new Error(`Timed out waiting for another Radius process to install ${install.agentId}.`)
}

async function downloadRuntime(install: ResolvedAgentRuntimeInstall, fetchImpl: typeof fetch): Promise<string> {
  await mkdir(install.runtimeRoot, { recursive: true })
  const workDirectory = path.join(
    install.runtimeRoot,
    `.${install.agentId}-${install.target}-${process.pid}-${randomUUID()}`,
  )
  const archivePath = path.join(workDirectory, 'runtime.tgz')
  const extractDirectory = path.join(workDirectory, 'extract')
  const lockPath = `${install.installDirectory}.lock`
  await mkdir(path.dirname(lockPath), { recursive: true })
  const ownsLock = await acquireInstallLock(lockPath, install)
  if (!ownsLock) return install.executablePath

  try {
    if (await installedRuntimeIsValid(install)) return install.executablePath
    await mkdir(extractDirectory, { recursive: true })
    console.info('[agent-runtime] downloading', {
      agentId: install.agentId,
      version: install.version,
      target: install.target,
      url: install.download.url,
    })
    const response = await fetchImpl(install.download.url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    })
    if (!response.ok || !response.body) {
      throw new Error(`Agent runtime download failed with HTTP ${response.status}.`)
    }
    const finalUrl = new URL(response.url || install.download.url)
    if (!isTrustedRuntimeDownload(finalUrl, install.agentId)) {
      throw new Error('Agent runtime download redirected away from its trusted origin.')
    }
    await pipeline(
      Readable.fromWeb(response.body as never),
      createWriteStream(archivePath, { mode: 0o600 }),
    )
    const integrity = await hashFile(archivePath)
    if (integrity !== install.download.integrity) {
      throw new Error(`Agent runtime integrity mismatch for ${install.agentId}@${install.version}.`)
    }

    const tar = tarCommand(install.platform)
    await validateTarArchive(tar, archivePath)
    await execFileAsync(tar, ['-xzf', archivePath, '-C', extractDirectory, '--no-same-owner'])
    const extractedExecutable = path.join(extractDirectory, ...install.download.executablePath.split('/'))
    const executableStat = await stat(extractedExecutable)
    if (!executableStat.isFile() || executableStat.size < MINIMUM_EXECUTABLE_BYTES) {
      throw new Error(`Downloaded ${install.agentId} executable is missing or unexpectedly small.`)
    }
    if (install.agentId === 'antigravity') await chmod(extractedExecutable, 0o755)
    for (const chmodPath of install.chmodPaths) {
      assertSafeRelativePath(chmodPath, `${install.agentId}.chmod`)
      const relativePath = install.agentId === 'codex'
        ? path.posix.join('package', 'vendor', install.download.executablePath.split('/')[2], chmodPath)
        : path.posix.join('package', chmodPath)
      const targetPath = path.join(extractDirectory, ...relativePath.split('/'))
      if (nodeExistsSync(targetPath)) await chmod(targetPath, 0o755)
    }
    await validatePinnedRuntimeFiles(install, extractDirectory)
    await verifyRuntimeSignature(install, extractedExecutable)

    await writeFile(
      path.join(extractDirectory, '.radius-runtime.json'),
      `${JSON.stringify({
        schemaVersion: 1,
        agentId: install.agentId,
        version: install.version,
        target: install.target,
        integrity: install.download.integrity,
        source: install.download.url,
        installedAt: new Date().toISOString(),
      }, null, 2)}\n`,
      { mode: 0o600 },
    )
    await rm(install.installDirectory, { recursive: true, force: true })
    await mkdir(path.dirname(install.installDirectory), { recursive: true })
    await rename(extractDirectory, install.installDirectory)
    // Every pinned file and the signature were just verified in the extract
    // directory and moved atomically: trust this install without re-hashing.
    try {
      validatedInstalls.set(install.installDirectory, {
        files: await installFingerprint(install),
        validatedAtMs: Date.now(),
      })
    } catch {
      // The next validation simply runs in full.
    }
    console.info('[agent-runtime] installed', {
      agentId: install.agentId,
      version: install.version,
      target: install.target,
      executablePath: install.executablePath,
    })
    return install.executablePath
  } finally {
    await rm(workDirectory, { recursive: true, force: true }).catch(() => undefined)
    await rm(lockPath, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function resolveInstalledAgentRuntimeExecutable(
  options: AgentRuntimeInstallerOptions,
): Promise<string | null> {
  const install = resolveInstall(options)
  return await installedRuntimeIsValid(install) ? install.executablePath : null
}

export async function ensureAgentRuntimeExecutable(
  options: AgentRuntimeInstallerOptions,
): Promise<string> {
  const install = resolveInstall(options)
  const key = `${install.agentId}:${install.version}:${install.target}:${install.runtimeRoot}`
  const existing = installs.get(key)
  if (existing) return await existing
  const promise = (async () => {
    if (await installedRuntimeIsValid(install)) return install.executablePath
    return await downloadRuntime(install, options.fetchImpl ?? fetch)
  })()
  installs.set(key, promise)
  try {
    return await promise
  } finally {
    installs.delete(key)
  }
}
