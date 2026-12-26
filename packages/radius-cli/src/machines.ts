import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { RadiusCliError } from './client.js'
import { machineId, radiusHome } from './machine-identity.js'
import {
  RADIUS_MACHINE_PROTOCOL_MAX,
  RADIUS_MACHINE_PROTOCOL_MIN,
  type RadiusMachineHello,
} from './protocol.js'

declare const __RADIUS_INSTALL_SCRIPT__: string | undefined

export type MachineErrorKind =
  | 'invalid_target'
  | 'invalid_name'
  | 'name_taken'
  | 'already_added'
  | 'is_this_machine'
  | 'not_found'
  | 'radius_missing'
  | 'incompatible'
  | 'needs_login'
  | 'host_key_unknown'
  | 'host_key_changed'
  | 'identity_changed'
  | 'unreachable'
  | 'unsupported_platform'
  | 'install_failed'
  | 'needs_terminal'

/**
 * Why a machine could not be reached or added. `details.kind` is the stable
 * discriminator; `details.command`, when present, is the exact line a person
 * runs in a terminal to get past it (a password, a new host key, an install).
 */
export class MachineError extends RadiusCliError {
  readonly kind: MachineErrorKind

  constructor(kind: MachineErrorKind, message: string, details: Record<string, unknown> = {}) {
    super(`MACHINE_${kind.toUpperCase()}`, message, { kind, ...details })
    this.name = 'MachineError'
    this.kind = kind
  }
}

export type MachineRecord = {
  addedAt: string
  appVersion: string | null
  arch: string
  cliVersion: string
  hostname: string
  lastSeenAt: string
  machineId: string
  /** What this Mac calls it: `radius --on <name> …`. */
  name: string
  osVersion: string
  /** How ssh reaches it: a config alias, `user@host`, or `ssh://user@host:port`. */
  target: string
  user: string
}

export type MachineState =
  | 'connected'
  | 'app_not_running'
  | 'needs_login'
  | 'needs_update'
  | 'radius_missing'
  | 'host_key_changed'
  | 'identity_changed'
  | 'unreachable'

export type MachineStatus = MachineRecord & {
  /** Whether that Mac has a logged-in desktop session Radius can launch into. */
  consoleSession: boolean | null
  /** Present for every state but `connected`: what to tell the person. */
  reason: string | null
  state: MachineState
}

/** One shell word, safe in sh, bash, zsh and fish. */
export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/u.test(value) ? value : `'${value.replace(/'/gu, `'\\''`)}'`
}

/**
 * `user@host:2222` as people write a port, in the form ssh takes it: ssh reads
 * a plain `host:2222` as a host name.
 */
const AMIKA_PREFIX = 'amika:'

/**
 * `amika:<rig>` reaches a Mac through Amika instead of a direct ssh route: a
 * rig on a host that is behind NAT, in a cloud, or otherwise not in your ssh
 * config. Everything above the transport is the same.
 */
export function amikaRigOf(target: string): string | null {
  return target.startsWith(AMIKA_PREFIX) ? target.slice(AMIKA_PREFIX.length) : null
}

export function normalizeSshTarget(input: string): string {
  const target = input.trim()
  if (target.startsWith('ssh://') || amikaRigOf(target) !== null) return target
  const host = target.includes('@') ? target.slice(target.lastIndexOf('@') + 1) : target
  const colon = host.indexOf(':')
  if (colon <= 0 || colon !== host.lastIndexOf(':')) return target
  const port = host.slice(colon + 1)
  return /^\d+$/u.test(port) ? `ssh://${target}` : target
}

/** A target reaches ssh as one argument: never an option, never two words. */
export function assertSshTarget(target: string): void {
  const rig = amikaRigOf(target)
  if (rig !== null) {
    // A rig name or id, or Amika's own name=<name> / id=<id> forms.
    if (!/^(?:name=|id=)?[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(rig)) {
      throw new MachineError('invalid_target', `"${rig}" is not an Amika rig name`, {
        hint: 'Use amika:<rig>, with a name from `amika rig list`.',
        target,
      })
    }
    return
  }
  // eslint-disable-next-line no-control-regex
  if (!target || target.startsWith('-') || /[\s\u0000-\u001f\u007f]/u.test(target)) {
    throw new MachineError('invalid_target', `"${target}" is not something ssh can reach`, {
      hint: 'Use a host from your ssh config, user@host, or user@host:port.',
      target,
    })
  }
}

const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,31}$/u
const RESERVED_NAMES = new Set(['local', 'this', 'here'])

/** Whether `name` can be what this Mac calls a machine. */
export function isMachineName(name: string): boolean {
  return NAME_PATTERN.test(name) && !RESERVED_NAMES.has(name)
}

export function assertMachineName(name: string): void {
  if (!isMachineName(name)) {
    throw new MachineError('invalid_name', `"${name}" cannot be a machine name`, {
      hint: 'Use up to 32 lowercase letters, digits, dots, dashes or underscores.',
    })
  }
}

/** A free name from the target's host: `me@Studio.lan` gives `studio`; IPs stay whole. */
export function defaultMachineName(target: string, taken: (name: string) => boolean): string | null {
  const rig = amikaRigOf(target)
  const withoutScheme = target.startsWith('ssh://') ? target.slice('ssh://'.length) : target
  const host = rig !== null
    ? rig.replace(/^(?:name=|id=)/u, '').toLowerCase()
    : withoutScheme.slice(withoutScheme.lastIndexOf('@') + 1).split(':')[0].toLowerCase()
  if (!host) return null
  const isIp = host.split('.').every((part) => /^\d+$/u.test(part))
  const base = (isIp ? host : host.split('.')[0]).slice(0, 32).replace(/[._-]+$/u, '')
  if (!NAME_PATTERN.test(base)) return null
  let name = RESERVED_NAMES.has(base) ? `${base}-2` : base
  for (let suffix = 2; taken(name); suffix += 1) {
    const tail = `-${suffix}`
    name = `${base.slice(0, 32 - tail.length).replace(/[._-]+$/u, '')}${tail}`
  }
  return name
}

function registryPath(): string {
  return join(radiusHome(), 'machines.json')
}

export function readMachines(): MachineRecord[] {
  try {
    const parsed = JSON.parse(readFileSync(registryPath(), 'utf8')) as { machines?: unknown }
    return Array.isArray(parsed.machines)
      ? parsed.machines.filter((entry): entry is MachineRecord => (
          typeof entry === 'object'
          && entry !== null
          && typeof (entry as MachineRecord).name === 'string'
          && typeof (entry as MachineRecord).target === 'string'
          && typeof (entry as MachineRecord).machineId === 'string'
        ))
      : []
  } catch {
    return []
  }
}

function writeMachines(machines: MachineRecord[]): void {
  const path = registryPath()
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify({ version: 1, machines }, null, 2)}\n`, { mode: 0o600 })
  renameSync(temporary, path)
}

export function findMachine(name: string): MachineRecord {
  const machines = readMachines()
  const found = machines.find((machine) => machine.name === name)
  if (found) return found
  throw new MachineError('not_found', `No machine is named "${name}"`, {
    hint: machines.length > 0
      ? `Machines: ${machines.map((machine) => machine.name).join(', ')}`
      : 'Add one with: radius machine add <ssh-target>',
  })
}

// --- ssh -------------------------------------------------------------------

function sshBinary(): string {
  return process.env.RADIUS_SSH?.trim() || 'ssh'
}

/** ssh adds a 17-character suffix while it opens a control socket; macOS caps the path at 104 bytes. */
const MAX_CONTROL_PATH_LENGTH = 80
const CONTROL_NAME_LENGTH = 16

/**
 * Where control sockets live: Radius's own folder, or a private folder in
 * /tmp when the home folder's path is too long for a Unix socket.
 */
function controlDirectory(): string {
  const preferred = join(radiusHome(), 'ssh')
  if (preferred.length + 1 + CONTROL_NAME_LENGTH <= MAX_CONTROL_PATH_LENGTH) {
    mkdirSync(preferred, { recursive: true, mode: 0o700 })
    return preferred
  }
  const fallback = `/tmp/radius-ssh-${process.getuid?.() ?? 'user'}`
  mkdirSync(fallback, { recursive: true, mode: 0o700 })
  // /tmp is shared: use the folder only if it is ours alone.
  const info = statSync(fallback)
  if (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) {
    throw new MachineError('unreachable', `${fallback} is not private to this user, so ssh logins cannot be shared through it`)
  }
  return fallback
}

/**
 * One shared login per target. A person logs in once in a terminal (password,
 * code, new host key) and background connections ride that login.
 */
function controlPath(target: string): string {
  const digest = createHash('sha256').update(target).digest('hex').slice(0, CONTROL_NAME_LENGTH)
  return join(controlDirectory(), digest)
}

/**
 * Amika's CLI: `RADIUS_AMIKA` when set, else the newest copy Radius keeps for
 * itself under `tools/amika/<version>/`, else the one on PATH. Radius's own
 * copy wins over PATH because bare-metal rigs need a recent CLI, and a
 * person's installed one is often older.
 */
export function amikaBinary(): string {
  const override = process.env.RADIUS_AMIKA?.trim()
  if (override) return override
  const platform = `${process.platform}-${process.arch}`
  const root = join(radiusHome(), 'tools', 'amika')
  try {
    const versions = readdirSync(root)
      .filter((name) => /^\d+\.\d+\.\d+$/u.test(name) && existsSync(join(root, name, platform, 'amika')))
      .sort((a, b) => {
        const [x, y] = [a.split('.').map(Number), b.split('.').map(Number)]
        return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
      })
    const newest = versions.at(-1)
    if (newest) return join(root, newest, platform, 'amika')
  } catch {
    // No tools folder: fall through to PATH.
  }
  return 'amika'
}

const AMIKA_TOKEN_FILE = 'principal-token'
const AMIKA_TOKEN_META_FILE = 'principal-token.json'
/** A token this close to expiring is not handed to a connection that takes seconds to open. */
const AMIKA_TOKEN_MIN_REMAINING_MS = 60_000

/** Where the Radius app leaves the short-lived Amika token it gets for the signed-in person. */
export function amikaTokenDirectory(): string {
  return join(radiusHome(), 'amika')
}

export type RadiusAmikaToken =
  /** Radius has never signed this Mac in to Amika: Amika's own sign-in is used. */
  | { state: 'none' }
  /** Radius signs in to Amika here, but its token has run out: the app refreshes it. */
  | { state: 'expired' }
  | { path: string; state: 'ready' }

/**
 * The Amika token Radius holds for the person signed in to it, so reaching
 * their other Macs needs no Amika account and no `amika auth login`.
 *
 * The app writes two files, readable by this user only: the token on its own,
 * and beside it when it expires. A token file anyone else could have written
 * or can read is never used. An `AMIKA_API_KEY` already in the environment
 * wins: that is a person using their own Amika account.
 */
export function radiusAmikaToken(now: number = Date.now()): RadiusAmikaToken {
  if (process.env.AMIKA_API_KEY?.trim()) return { state: 'none' }
  const directory = amikaTokenDirectory()
  const path = join(directory, AMIKA_TOKEN_FILE)
  const expiresAt = radiusAmikaTokenExpiry()
  if (expiresAt === null) return { state: 'none' }
  if (expiresAt - now < AMIKA_TOKEN_MIN_REMAINING_MS) return { state: 'expired' }
  try {
    const stat = statSync(path)
    const mine = typeof process.getuid !== 'function' || stat.uid === process.getuid()
    if (!stat.isFile() || !mine || (stat.mode & 0o077) !== 0) return { state: 'none' }
    return { path, state: 'ready' }
  } catch {
    return { state: 'none' }
  }
}

/** When the token Radius holds runs out (epoch ms), or null when it holds none. */
export function radiusAmikaTokenExpiry(): number | null {
  try {
    const meta = JSON.parse(readFileSync(join(amikaTokenDirectory(), AMIKA_TOKEN_META_FILE), 'utf8')) as { expiresAt?: unknown }
    return typeof meta.expiresAt === 'number' && Number.isFinite(meta.expiresAt) ? meta.expiresAt : null
  } catch {
    return null
  }
}

/**
 * Whose token is saved: an opaque label the app chose for the signed-in
 * account, so a token is never used for a different account. Null when no
 * token is saved or it carries no label.
 */
export function radiusAmikaTokenOwner(): string | null {
  try {
    const meta = JSON.parse(readFileSync(join(amikaTokenDirectory(), AMIKA_TOKEN_META_FILE), 'utf8')) as { owner?: unknown }
    return typeof meta.owner === 'string' && meta.owner ? meta.owner : null
  } catch {
    return null
  }
}

/**
 * Saves the token the Radius app was given, readable by this user only. The
 * expiry is written last, so a reader never pairs a new expiry with an old token.
 */
export function saveRadiusAmikaToken(token: { expiresAt: number; owner?: string; token: string }): void {
  const directory = amikaTokenDirectory()
  mkdirSync(directory, { mode: 0o700, recursive: true })
  chmodSync(directory, 0o700)
  for (const [name, contents] of [
    [AMIKA_TOKEN_FILE, token.token],
    [AMIKA_TOKEN_META_FILE, `${JSON.stringify({ version: 1, expiresAt: token.expiresAt, ...(token.owner ? { owner: token.owner } : {}) })}\n`],
  ] as const) {
    const temporary = join(directory, `.${name}.${process.pid}.tmp`)
    writeFileSync(temporary, contents, { mode: 0o600 })
    renameSync(temporary, join(directory, name))
  }
}

/** Forgets the token, as on sign-out. Amika's own sign-in is used again. */
export function clearRadiusAmikaToken(): void {
  for (const name of [AMIKA_TOKEN_META_FILE, AMIKA_TOKEN_FILE]) {
    rmSync(join(amikaTokenDirectory(), name), { force: true })
  }
}

/**
 * Reads the token inside the child shell and hands it to Amika's CLI in its
 * environment only: never on a command line, where other processes could read
 * it, and never in the environment of anything else this process starts.
 */
const AMIKA_WITH_TOKEN_SCRIPT = [
  'token_file=$1; amika=$2; shift 2;',
  'command -v "$amika" >/dev/null 2>&1 || { echo "cannot run $amika: not found" >&2; exit 255; };',
  'AMIKA_API_KEY=$(cat "$token_file") exec "$amika" "$@"',
].join(' ')

/** The program and arguments that run Amika's CLI as the person signed in to Radius, when Radius holds a token. */
function amikaInvocation(args: readonly string[]): { args: string[]; program: string } {
  const token = radiusAmikaToken()
  if (token.state !== 'ready') return { args: [...args], program: amikaBinary() }
  return {
    args: ['-c', AMIKA_WITH_TOKEN_SCRIPT, 'radius-amika', token.path, amikaBinary(), ...args],
    program: '/bin/sh',
  }
}

/**
 * Runs Amika's CLI and waits for it, with the token Radius holds in its
 * environment only: no shell, and nothing else this process starts sees it.
 */
function runAmikaSync(args: readonly string[], stderr: 'pipe' | 'ignore'): ReturnType<typeof spawnSync> & { stdout: string; stderr: string } {
  const token = radiusAmikaToken()
  let env: NodeJS.ProcessEnv | undefined
  if (token.state === 'ready') {
    try {
      env = { ...process.env, AMIKA_API_KEY: readFileSync(token.path, 'utf8').trim() }
    } catch {
      env = undefined
    }
  }
  return spawnSync(amikaBinary(), [...args], {
    encoding: 'utf8',
    ...(env ? { env } : {}),
    stdio: ['ignore', 'pipe', stderr],
    timeout: 20_000,
  }) as ReturnType<typeof spawnSync> & { stdout: string; stderr: string }
}

/** True when a shared connection to this target is already up. */
function sharedConnectionAlive(target: string): boolean {
  return spawnSync(sshBinary(), ['-S', controlPath(target), '-O', 'check', 'radius-shared'], { stdio: 'ignore' }).status === 0
}

type Connection = { args: string[]; program: string; shared: boolean }

/**
 * The program and leading arguments that run one shell line on the machine,
 * without ever stopping to ask a question.
 *
 * Through Amika, opening a connection costs several seconds (it resolves the
 * rig and opens a tunnel first) and is occasionally dropped while it is being
 * set up. So the first command leaves a shared connection behind for ten idle
 * minutes, and later commands ride it with plain ssh: no Amika round trip.
 */
function batchConnection(target: string, options: { fresh?: boolean } = {}): Connection {
  const rig = amikaRigOf(target)
  if (rig === null) return { args: [...batchOptions(target), target], program: sshBinary(), shared: false }
  const control = controlPath(target)
  if (!options.fresh && sharedConnectionAlive(target)) {
    return {
      // With an explicit control socket the destination is only a label.
      args: ['-T', '-S', control, '-o', 'ControlMaster=no', '-o', 'BatchMode=yes', `amika-${rig.replace(/[^A-Za-z0-9._-]/gu, '-')}`],
      program: sshBinary(),
      shared: true,
    }
  }
  return {
    ...amikaInvocation([
      'rig', 'ssh', '-T',
      '-S', control,
      '-o', 'ControlMaster=auto',
      '-o', 'ControlPersist=600',
      '-o', 'BatchMode=yes',
      // About six seconds when measured, so the direct-ssh limit is too tight.
      '-o', 'ConnectTimeout=30',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=4',
      rig,
    ]),
    shared: false,
  }
}

/**
 * What the other Mac's shell prints on stderr the moment it starts our command
 * line. Once this has arrived the command may have done work, so a connection
 * that fails afterwards is never opened again to send it a second time.
 */
export const REMOTE_STARTED_MARKER = 'radius-remote-started'

function withoutStartedMarker(stderr: string): string {
  return stderr.split('\n').filter((line) => line.trim() !== REMOTE_STARTED_MARKER).join('\n')
}

/**
 * The program and arguments that run one command line on a target without
 * ever stopping to ask a question: append the command line as the last
 * argument. For the app, which starts long-lived processes on other Macs.
 */
export function commandConnection(target: string): { args: string[]; program: string } {
  assertSshTarget(target)
  const connection = batchConnection(target)
  return { args: connection.args, program: connection.program }
}

/**
 * A connection that failed before the command could have started: safe to
 * open again. Only through Amika, only when the other Mac never reported
 * starting the command, and only for failures of the connection's own setup:
 * a shared login that turned out to be dead, or a tunnel dropped while it was
 * being opened. A command that started is never sent twice.
 */
function failedBeforeRunning(target: string, connection: Connection, status: number | null, stderr: string): boolean {
  if (amikaRigOf(target) === null || status !== 255) return false
  if (stderr.includes(REMOTE_STARTED_MARKER)) return false
  return connection.shared
    ? /Control socket|mux_client|master (is )?(dead|gone)|ControlPath|read from master failed/u.test(stderr)
    : /Connection (closed|reset|timed out)|Connection to \S+ port \d+ timed out|kex_exchange_identification|Control socket/u.test(stderr)
}

const MAX_CONNECTION_ATTEMPTS = 3

/** Options for connections that must never stop to ask a question. */
function batchOptions(target: string): string[] {
  return [
    '-T',
    '-S', controlPath(target),
    '-o', 'ControlMaster=no',
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=10',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=4',
  ]
}

const NOT_INSTALLED_MARKER = 'radius-not-installed'

/**
 * Where Radius's CLI lives on a Mac, most trustworthy first. The copy inside
 * the app needs no Node.js and always matches the app. PATH comes last, where
 * an unrelated `radius` might live.
 */
export const REMOTE_RADIUS_CANDIDATES: readonly string[] = [
  '"/Applications/Radius.app/Contents/Resources/cli/radius"',
  '"$HOME/Applications/Radius.app/Contents/Resources/cli/radius"',
  '"$HOME/.local/bin/radius"',
  '"$(command -v radius 2>/dev/null)"',
]

/** A line for the other Mac's login shell that finds Radius's CLI and runs it. */
export function remoteRadiusCommand(
  args: readonly string[],
  candidates: readonly string[] = REMOTE_RADIUS_CANDIDATES,
): string {
  const script = [
    `echo ${REMOTE_STARTED_MARKER} >&2;`,
    `for p in ${candidates.join(' ')};`,
    'do if [ -n "$p" ] && [ -x "$p" ]; then exec "$p" "$@"; fi; done;',
    `echo ${NOT_INSTALLED_MARKER} >&2; exit 127`,
  ].join(' ')
  return ['sh', '-c', shellQuote(script), 'radius', ...args.map(shellQuote)].join(' ')
}

type SshResult = { status: number | null; stderr: string; stdout: string; timedOut: boolean }

function runSshOnce(
  connection: Connection,
  remoteCommand: string,
  options: { input?: string; timeoutMs: number },
): Promise<SshResult> {
  return new Promise((resolveRun) => {
    const child = spawn(connection.program, [...connection.args, remoteCommand], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, options.timeoutMs)
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolveRun({ status: 255, stderr: `cannot run ${connection.program}: ${error.message}`, stdout, timedOut })
    })
    child.on('close', (status) => {
      clearTimeout(timer)
      resolveRun({ status, stderr, stdout, timedOut })
    })
    child.stdin.on('error', () => { /* the other side closed first */ })
    child.stdin.end(options.input ?? '')
  })
}

async function runSsh(
  target: string,
  remoteCommand: string,
  options: { input?: string; timeoutMs: number },
): Promise<SshResult> {
  let result!: SshResult
  for (let attempt = 1; attempt <= MAX_CONNECTION_ATTEMPTS; attempt += 1) {
    const connection = batchConnection(target, { fresh: attempt > 1 })
    result = await runSshOnce(connection, remoteCommand, options)
    if (result.timedOut || !failedBeforeRunning(target, connection, result.status, result.stderr)) break
  }
  // The marker is how a retry is ruled out; it is not part of what the command said.
  return { ...result, stderr: withoutStartedMarker(result.stderr) }
}

function lastLine(text: string): string {
  return text.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).at(-1) ?? ''
}

function addCommand(target: string, install = false): string {
  return `radius machine add ${shellQuote(target)}${install ? ' --install' : ''}`
}

/**
 * An add without Radius there that stopped for a person (a password, a host
 * key) hands back the command that finishes the same add: without
 * `--without-radius`, it would log in and then offer to install Radius.
 */
function withoutRadiusCommand(error: unknown, target: string): unknown {
  if (!(error instanceof MachineError) || error.details?.command !== addCommand(target)) return error
  return new MachineError(error.kind, error.message, { ...error.details, command: `${addCommand(target)} --without-radius` })
}

/** Turns a failed ssh run into the reason a person can act on. */
export function classifySshFailure(target: string, result: Pick<SshResult, 'status' | 'stderr' | 'timedOut'>): MachineError {
  const stderr = result.stderr
  if (result.timedOut) {
    return new MachineError('unreachable', `${target} did not answer in time`, { target })
  }
  const rig = amikaRigOf(target)
  if (rig !== null) {
    if (/cannot run .*(ENOENT|not found)/u.test(stderr)) {
      return new MachineError('unreachable', 'The Amika CLI is not installed on this Mac', {
        hint: 'Install it from https://docs.amika.dev, then run: amika auth login',
        target,
      })
    }
    // Only Amika's own wording: the command that ran there may fail with its
    // own "not signed in" (a model provider, say), and that is not ours to relabel.
    if (/amika auth login/u.test(stderr)) {
      // Where Radius signs in to Amika itself there is nothing to type: the app renews the token.
      if (radiusAmikaToken().state !== 'none') {
        return new MachineError('needs_login', 'Radius needs to renew its access to your other Macs', {
          hint: 'Open Radius on this Mac and check that you are signed in, then try again.',
          target,
        })
      }
      return new MachineError('needs_login', 'Amika needs you to sign in again on this Mac', {
        command: 'amika auth login',
        target,
      })
    }
    // A rig is logged in to with the key Amika keeps for this Mac, never with
    // something typed: there is no login for a person to do in a terminal.
    if (stderr.includes('Permission denied') && /publickey|password|keyboard-interactive/u.test(stderr)) {
      return new MachineError('unreachable', `${rig} did not accept the key Amika uses from this Mac`, {
        hint: `Check that \`amika rig ssh ${shellQuote(rig)} true\` connects.`,
        target,
      })
    }
  }
  if (result.status === 127 || stderr.includes(NOT_INSTALLED_MARKER)) {
    return new MachineError('radius_missing', `Radius is not installed on ${target}`, {
      command: addCommand(target, true),
      hint: 'Install it from here, or install Radius on that Mac yourself.',
      installable: true,
      target,
    })
  }
  if (stderr.includes('REMOTE HOST IDENTIFICATION HAS CHANGED')) {
    return new MachineError('host_key_changed', `${target} answers with a different host key than before`, {
      hint: 'This can mean the Mac was reinstalled, or that something else is answering in its place. Check, then remove the old key with ssh-keygen -R.',
      target,
    })
  }
  if (stderr.includes('Host key verification failed')) {
    return new MachineError('host_key_unknown', `ssh has not met ${target} before and needs you to accept its host key`, {
      command: addCommand(target),
      target,
    })
  }
  if (
    stderr.includes('Too many authentication failures')
    || (stderr.includes('Permission denied') && /publickey|password|keyboard-interactive/u.test(stderr))
  ) {
    return new MachineError('needs_login', `${target} wants a login typed by a person (a password, a passphrase or a code)`, {
      command: addCommand(target),
      target,
    })
  }
  return new MachineError('unreachable', `Cannot reach ${target}: ${lastLine(stderr) || 'the connection closed'}`, {
    hint: rig !== null
      ? `Check that \`amika rig ssh ${shellQuote(rig)} true\` connects.`
      : `Check that \`ssh ${shellQuote(target)}\` connects.`,
    target,
  })
}

/**
 * Logs in from this terminal so ssh can ask its questions. The login stays up
 * for ten idle minutes, and the batch connections reuse it.
 */
export function loginToMachine(target: string): void {
  assertSshTarget(target)
  // Amika signs in with `amika auth login`, not with a password typed to ssh.
  if (amikaRigOf(target) !== null) return
  const environment: NodeJS.ProcessEnv = { ...process.env, SSH_ASKPASS_REQUIRE: 'never' }
  delete environment.SSH_ASKPASS
  const result = spawnSync(sshBinary(), [
    '-S', controlPath(target),
    '-o', 'ControlMaster=auto',
    '-o', 'ControlPersist=600',
    '-o', 'BatchMode=no',
    target,
    'exit',
  ], { env: environment, stdio: 'inherit' })
  if (result.error) {
    throw new MachineError('unreachable', `Cannot run ssh: ${result.error.message}`, { target })
  }
  if (result.status !== 0) {
    throw new MachineError('needs_login', `Logging in to ${target} did not succeed`, {
      hint: 'ssh said why, above.',
      target,
    })
  }
}

/** Ends the shared login to a target, if one is up. */
function logoutOfMachine(target: string): void {
  if (amikaRigOf(target) !== null) {
    if (sharedConnectionAlive(target)) {
      spawnSync(sshBinary(), ['-S', controlPath(target), '-O', 'exit', 'radius-shared'], { stdio: 'ignore' })
    }
    return
  }
  spawnSync(sshBinary(), ['-S', controlPath(target), '-O', 'exit', target], { stdio: 'ignore' })
}

/** Asks the Radius CLI on the other Mac who it is. Never prompts. */
export async function probeMachine(target: string): Promise<RadiusMachineHello> {
  assertSshTarget(target)
  const result = await runSsh(target, remoteRadiusCommand(['machine', 'hello', '--json']), { timeoutMs: 30_000 })
  if (result.status !== 0) {
    // ssh itself exits 255 and 127 is our "not installed". A Radius CLI there
    // that refuses the command itself is one too old to know `machine`.
    if (
      result.status !== null && result.status !== 255 && result.status !== 127 && !result.timedOut
      && /INVALID_REQUEST|Unknown resource/u.test(`${result.stderr}${result.stdout}`)
    ) {
      return failIncompatible(target, 'has a Radius too old to pair with')
    }
    throw classifySshFailure(target, result)
  }
  let hello: RadiusMachineHello
  try {
    // A login banner may print first: the hello is the last line.
    hello = JSON.parse(lastLine(result.stdout)) as RadiusMachineHello
  } catch {
    return failIncompatible(target, 'answered with something other than a Radius hello')
  }
  const range = hello.machineProtocol
  if (
    typeof hello.machineId !== 'string'
    || typeof range?.min !== 'number'
    || typeof range.max !== 'number'
    || range.min > RADIUS_MACHINE_PROTOCOL_MAX
    || range.max < RADIUS_MACHINE_PROTOCOL_MIN
  ) {
    return failIncompatible(target, 'has a Radius that speaks another version of the machine protocol')
  }
  if (hello.platform !== 'darwin') {
    throw new MachineError('unsupported_platform', `${target} runs ${hello.platform}; Radius needs macOS`, { target })
  }
  return hello
}

function failIncompatible(target: string, what: string): never {
  throw new MachineError('incompatible', `${target} ${what}`, {
    command: addCommand(target, true),
    hint: 'Update Radius on that Mac, or reinstall it from here.',
    installable: true,
    target,
  })
}

function installScript(): string {
  if (typeof __RADIUS_INSTALL_SCRIPT__ === 'string') return __RADIUS_INSTALL_SCRIPT__
  // Running from source (tests): read the file the build embeds.
  return readFileSync(resolve(import.meta.dirname, '../install/install.sh'), 'utf8')
}

export function radiusInstallScript(): string {
  return installScript()
}

function assertDownloadUrl(url: string | undefined): void {
  if (url !== undefined && !/^https:\/\/\S+$/u.test(url)) {
    throw new MachineError('install_failed', 'The download URL must be an https:// address')
  }
}

export type InstallResult = { action: string; arch: string; path: string; version: string }

/** Pipes the installer to the other Mac. It asks nothing and never uses sudo. */
export async function installOnMachine(
  target: string,
  options: { downloadUrl?: string; force?: boolean } = {},
): Promise<InstallResult> {
  assertSshTarget(target)
  assertDownloadUrl(options.downloadUrl)
  const flags = options.force ? ' --force' : ''
  // The installer checks the signature of whatever it downloads, so another
  // URL can only ever deliver another genuine Radius build.
  const source = options.downloadUrl ? `RADIUS_DOWNLOAD_URL=${shellQuote(options.downloadUrl)} ` : ''
  const result = await runSsh(target, `${source}sh -s --${flags}`, { input: installScript(), timeoutMs: 20 * 60_000 })
  if (result.status === 255 || result.timedOut) throw classifySshFailure(target, result)
  const report = lastLine(result.stdout)
  if (result.status !== 0 || !report.startsWith('radius-installed ')) {
    const reason = lastLine(result.stderr).replace(/^radius-install:\s*/u, '') || `the installer exited with status ${result.status}`
    throw new MachineError('install_failed', `Could not install Radius on ${target}: ${reason}`, {
      installerStatus: result.status,
      target,
    })
  }
  const path = report.slice(report.indexOf(' path=') + ' path='.length)
  const field = (name: string) => new RegExp(` ${name}=(\\S+)`, 'u').exec(report)?.[1] ?? ''
  return { action: field('action'), arch: field('arch'), path, version: field('version') }
}

function recordFromHello(
  hello: RadiusMachineHello,
  base: { addedAt: string; name: string; target: string },
): MachineRecord {
  const running = hello.instances.find((instance) => instance.compatible) ?? hello.instances[0]
  return {
    addedAt: base.addedAt,
    appVersion: running?.appVersion ?? null,
    arch: hello.arch,
    cliVersion: hello.cliVersion,
    hostname: hello.hostname,
    lastSeenAt: new Date().toISOString(),
    machineId: hello.machineId,
    name: base.name,
    osVersion: hello.osVersion,
    target: base.target,
    user: hello.user,
  }
}

export type AddMachineOptions = {
  /** Asked before installing when `install` is not set and a person is present. */
  confirmInstall?: (question: string) => Promise<boolean>
  /** Install this build instead of the latest stable release. */
  downloadUrl?: string
  install?: boolean
  /** True when a person can answer ssh's questions in this terminal. */
  interactive: boolean
  name?: string
  onProgress?: (message: string) => void
  target: string
  /**
   * Add it even when Radius is missing or too old there, from what plain ssh
   * reports. Enough for agent sessions that move there (they bring their own
   * pinned runtime); `radius --on` still needs Radius there. Not combined with
   * `install`, which wins.
   */
  withoutRadius?: boolean
}

export type AddMachineResult = {
  alreadyAdded: boolean
  hello: RadiusMachineHello
  installed: InstallResult | null
  machine: MachineRecord
}

export async function addMachine(options: AddMachineOptions): Promise<AddMachineResult> {
  if (!options.withoutRadius || options.install) return addMachineOnce(options)
  try {
    return await addMachineOnce(options)
  } catch (error) {
    throw withoutRadiusCommand(error, normalizeSshTarget(options.target))
  }
}

async function addMachineOnce(options: AddMachineOptions): Promise<AddMachineResult> {
  const target = normalizeSshTarget(options.target)
  assertSshTarget(target)
  if (options.name !== undefined) assertMachineName(options.name)
  assertDownloadUrl(options.downloadUrl)
  const nameTaken = (name: string) => readMachines().some((machine) => machine.name === name)
  if (options.name !== undefined && nameTaken(options.name)) {
    const holder = findMachine(options.name)
    if (holder.target !== target) {
      throw new MachineError('name_taken', `"${options.name}" is already a machine here`, { hint: 'Pick another with --name.' })
    }
  }

  if (options.interactive) loginToMachine(target)

  let hello: RadiusMachineHello
  let installed: InstallResult | null = null
  try {
    hello = await probeMachine(target)
  } catch (error) {
    if (!(error instanceof MachineError) || (error.kind !== 'radius_missing' && error.kind !== 'incompatible')) throw error
    const what = error.kind === 'radius_missing' ? 'has no Radius' : 'has a Radius too old to pair with'
    if (options.withoutRadius && !options.install) return saveMachine(options, target, await helloWithoutRadius(target), null)
    const agreed = options.install
      || (options.interactive && await options.confirmInstall?.(`${target} ${what}. Install the latest Radius there?`) === true)
    if (!agreed) throw error
    options.onProgress?.(`Installing Radius on ${target} (this downloads about 320 MB there)`)
    installed = await installOnMachine(target, {
      ...(options.downloadUrl ? { downloadUrl: options.downloadUrl } : {}),
      force: error.kind === 'incompatible',
    })
    options.onProgress?.(`${target} now has Radius ${installed.version}`)
    try {
      hello = await probeMachine(target)
    } catch (afterInstall) {
      if (!(afterInstall instanceof MachineError) || afterInstall.kind !== 'incompatible') throw afterInstall
      // Installing again would fetch the same release: say what is wrong instead of offering it.
      throw new MachineError('incompatible', `Installed Radius ${installed.version} on ${target}, but that release is too old to pair with this Mac's Radius`, {
        hint: 'Install a newer build there with --download-url <https-url>, or wait for the next release.',
        installedVersion: installed.version,
        target,
      })
    }
  }

  return saveMachine(options, target, hello, installed)
}

function saveMachine(
  options: Pick<AddMachineOptions, 'name'>,
  target: string,
  hello: RadiusMachineHello,
  installed: InstallResult | null,
): AddMachineResult {
  if (hello.machineId === machineId()) {
    throw new MachineError('is_this_machine', `${target} is this Mac`, { hint: 'Add another machine.', target })
  }

  const machines = readMachines()
  const existing = machines.find((machine) => machine.machineId === hello.machineId)
  if (existing) {
    if (existing.target !== target) {
      throw new MachineError('already_added', `That Mac is already added as "${existing.name}" (reached as ${existing.target})`, {
        hint: `Rename it with: radius machine rename ${existing.name} <name>`,
        name: existing.name,
      })
    }
    // Adding it again the same way is how a pending dialog learns it is done.
    const refreshed = recordFromHello(hello, existing)
    writeMachines(machines.map((machine) => (machine === existing ? refreshed : machine)))
    return { alreadyAdded: true, hello, installed, machine: refreshed }
  }

  const name = options.name ?? defaultMachineName(target, (candidate) => machines.some((machine) => machine.name === candidate))
  if (!name) {
    throw new MachineError('invalid_name', `Cannot make a name from "${target}"`, { hint: 'Give one with --name.' })
  }
  const machine = recordFromHello(hello, { addedAt: new Date().toISOString(), name, target })
  // A machine that used to answer at this target is gone: this one replaces it.
  writeMachines([...machines.filter((entry) => entry.target !== target), machine])
  return { alreadyAdded: false, hello, installed, machine }
}

/** The id a Mac's Radius CLI would report, derived without it: the same recipe as `machineId()`. */
const MACHINE_ID_SCRIPT = [
  'u=$(/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice 2>/dev/null | sed -n \'s/.*"IOPlatformUUID" = "\\(.*\\)".*/\\1/p\');',
  '[ -n "$u" ] || exit 3;',
  'printf "m_%s\\n" "$(printf "radius-machine:%s:%s" "$u" "$(id -u)" | /usr/bin/shasum -a 256 | cut -c1-32)"',
].join(' ')

/** What `machine hello` would say about a Mac, read with plain ssh where Radius is missing or too old. */
const BARE_HELLO_SCRIPT = [
  '[ "$(uname -s)" = Darwin ] || { echo "not a Mac: $(uname -s)" >&2; exit 64; };',
  `id=$(sh -c ${shellQuote(MACHINE_ID_SCRIPT)}) || exit 3;`,
  'case "$(uname -m)" in arm64) arch=arm64 ;; x86_64) arch=x64 ;; *) arch=$(uname -m) ;; esac;',
  'console=$(/usr/bin/stat -f %Su /dev/console 2>/dev/null);',
  'printf "machineId=%s\\nhostname=%s\\narch=%s\\nosVersion=%s\\nuser=%s\\nconsole=%s\\n" "$id" "$(/bin/hostname)" "$arch" "$(/usr/bin/sw_vers -productVersion)" "$(/usr/bin/id -un)" "$console"',
].join(' ')

async function helloWithoutRadius(target: string): Promise<RadiusMachineHello> {
  const result = await runSsh(target, `sh -c ${shellQuote(BARE_HELLO_SCRIPT)}`, { timeoutMs: 30_000 })
  if (result.status === 255 || result.timedOut) throw classifySshFailure(target, result)
  const value = (name: string): string => new RegExp(`^${name}=(.*)$`, 'mu').exec(result.stdout)?.[1]?.trim() ?? ''
  if (result.status !== 0 || !value('machineId')) {
    const why = result.stderr.trim().split('\n').pop() || `exit ${result.status}`
    throw new MachineError(result.status === 64 ? 'unsupported_platform' : 'unreachable', `Could not read what Mac ${target} is (${why})`, { target })
  }
  return {
    arch: value('arch'),
    // No Radius CLI answered there.
    cliVersion: '',
    consoleSession: value('console') === value('user'),
    distribution: 'npm',
    hostname: value('hostname'),
    instances: [],
    machineId: value('machineId'),
    machineProtocol: { min: RADIUS_MACHINE_PROTOCOL_MIN, max: RADIUS_MACHINE_PROTOCOL_MAX },
    osVersion: value('osVersion'),
    platform: 'darwin',
    user: value('user'),
  }
}

/**
 * Refuses to go on unless the Mac that answers at a saved machine's target is
 * the Mac that was added. Asks the Radius CLI there; where Radius is missing
 * or too old to answer (the cases `machine update` exists to repair), derives
 * the same id over ssh instead. A Mac whose identity cannot be established is
 * not treated as the saved one.
 */
export async function assertSavedMachine(machine: MachineRecord): Promise<void> {
  const changed = (): MachineError => new MachineError(
    'identity_changed',
    `A different Mac now answers at ${machine.target}. Remove ${machine.name} and add it again if that is expected.`,
    { target: machine.target },
  )
  let answered: string | null = null
  try {
    answered = (await probeMachine(machine.target)).machineId
  } catch (error) {
    if (!(error instanceof MachineError) || (error.kind !== 'radius_missing' && error.kind !== 'incompatible')) throw error
    const result = await runSsh(machine.target, `sh -c ${shellQuote(MACHINE_ID_SCRIPT)}`, { timeoutMs: 30_000 })
    if (result.timedOut || result.status !== 0) throw classifySshFailure(machine.target, result)
    const answer = lastLine(result.stdout)
    if (!answer) {
      throw new MachineError('unreachable', `Could not determine the identity of ${machine.target}: the Mac did not report a machine id`, {
        target: machine.target,
      })
    }
    answered = answer
  }
  if (answered !== machine.machineId) throw changed()
}

/** What a saved machine is doing right now, not merely whether it was added. */
export async function machineStatus(machine: MachineRecord): Promise<MachineStatus> {
  const status = (state: MachineState, reason: string | null, consoleSession: boolean | null = null): MachineStatus => ({
    ...machine, consoleSession, reason, state,
  })
  try {
    const hello = await probeMachine(machine.target)
    if (hello.machineId !== machine.machineId) {
      return status('identity_changed', `A different Mac now answers at ${machine.target}. Remove it and add it again if that is expected.`, hello.consoleSession)
    }
    const fresh = recordFromHello(hello, machine)
    const compatible = hello.instances.some((instance) => instance.compatible)
    if (compatible) return { ...fresh, consoleSession: hello.consoleSession, reason: null, state: 'connected' }
    if (hello.instances.length > 0) {
      return { ...fresh, consoleSession: hello.consoleSession, reason: 'Radius there is too old for this CLI. Update it on that Mac.', state: 'needs_update' }
    }
    return {
      ...fresh,
      consoleSession: hello.consoleSession,
      reason: hello.consoleSession
        ? 'Radius is installed but not running there.'
        : `Radius is not running there, and ${hello.user} is not logged in at that Mac's screen, so it cannot be started from here.`,
      state: 'app_not_running',
    }
  } catch (error) {
    if (!(error instanceof MachineError)) throw error
    const state: MachineState = error.kind === 'needs_login' || error.kind === 'host_key_unknown' ? 'needs_login'
      : error.kind === 'incompatible' ? 'needs_update'
        : error.kind === 'radius_missing' ? 'radius_missing'
          : error.kind === 'host_key_changed' ? 'host_key_changed'
            : 'unreachable'
    return status(state, error.message)
  }
}

export async function listMachineStatuses(): Promise<MachineStatus[]> {
  return await Promise.all(readMachines().map((machine) => machineStatus(machine)))
}

export function removeMachine(name: string): MachineRecord {
  const machine = findMachine(name)
  const remaining = readMachines().filter((entry) => entry.name !== name)
  writeMachines(remaining)
  if (!remaining.some((entry) => entry.target === machine.target)) logoutOfMachine(machine.target)
  return machine
}

export function renameMachine(name: string, newName: string): MachineRecord {
  const machine = findMachine(name)
  if (newName === name) return machine
  assertMachineName(newName)
  const machines = readMachines()
  if (machines.some((entry) => entry.name === newName)) {
    throw new MachineError('name_taken', `"${newName}" is already a machine here`)
  }
  const renamed = { ...machine, name: newName }
  writeMachines(machines.map((entry) => (entry.name === name ? renamed : entry)))
  return renamed
}

/**
 * Runs a Radius CLI command on another Mac and streams its output here. The
 * exit status is the remote command's own; a connection problem throws.
 */
export async function runOnMachine(name: string, args: readonly string[]): Promise<number> {
  const machine = findMachine(name)
  // The CLI there refuses to run anything unless it is the Mac that was added:
  // an ssh alias or rig name can come to point at a different one.
  const guarded = ['--expect-machine', machine.machineId, ...args]
  for (let attempt = 1; ; attempt += 1) {
    const connection = batchConnection(machine.target, { fresh: attempt > 1 })
    const outcome = await runOnMachineOnce(machine, connection, guarded)
    if (
      attempt < MAX_CONNECTION_ATTEMPTS
      && failedBeforeRunning(machine.target, connection, outcome.status, outcome.stderr)
    ) continue
    if (outcome.error) throw outcome.error
    return outcome.status ?? 1
  }
}

function runOnMachineOnce(
  machine: MachineRecord,
  connection: Connection,
  args: readonly string[],
): Promise<{ error?: MachineError; status: number | null; stderr: string }> {
  return new Promise((resolveRun) => {
    const child = spawn(connection.program, [...connection.args, remoteRadiusCommand(args)], {
      stdio: ['ignore', 'inherit', 'pipe'],
    })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
    const forward = (signal: NodeJS.Signals) => () => { child.kill(signal) }
    const onInterrupt = forward('SIGINT')
    const onTerminate = forward('SIGTERM')
    process.once('SIGINT', onInterrupt)
    process.once('SIGTERM', onTerminate)
    const settle = () => {
      process.off('SIGINT', onInterrupt)
      process.off('SIGTERM', onTerminate)
    }
    child.on('error', (error) => {
      settle()
      const message = `cannot run ${connection.program}: ${error.message}`
      resolveRun({
        error: classifySshFailure(machine.target, { status: 255, stderr: message, timedOut: false }),
        status: 254,
        stderr: message,
      })
    })
    child.on('close', (status, signal) => {
      settle()
      if (signal) return resolveRun({ status: 130, stderr })
      // Kept in `raw` for the retry decision only: the marker is not something the command said.
      const raw = stderr
      stderr = withoutStartedMarker(raw)
      if (status === 255 || status === 127) {
        return resolveRun({ error: classifySshFailure(machine.target, { status, stderr, timedOut: false }), status, stderr: raw })
      }
      // Amika's own CLI fails with ordinary statuses: a lapsed sign-in is not the remote command's failure.
      if (status !== 0 && amikaRigOf(machine.target) !== null) {
        const failure = classifySshFailure(machine.target, { status, stderr, timedOut: false })
        if (failure.kind === 'needs_login') return resolveRun({ error: failure, status, stderr })
      }
      if (stderr) process.stderr.write(stderr)
      resolveRun({ status: status ?? 1, stderr })
    })
  })
}

export type AmikaRig = {
  /** `amika:<name>`: what `radius machine add` takes. */
  target: string
  host: string | null
  id: string | null
  name: string
  runtime: string | null
  state: string | null
}

export type AmikaRigListing =
  | { available: true; rigs: AmikaRig[] }
  | { available: false; command?: string; reason: string }

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** Rigs your Amika account can reach, for pickers. Never throws: says why not instead. */
export function listAmikaRigs(): AmikaRigListing {
  const result = runAmikaSync(['rig', 'list', '-o', 'json'], 'pipe')
  if (result.error) {
    return { available: false, reason: 'The Amika CLI is not installed on this Mac.' }
  }
  if (result.status !== 0) {
    const failure = classifySshFailure(`${AMIKA_PREFIX}rig`, { status: 255, stderr: result.stderr ?? '', timedOut: false })
    return failure.kind === 'needs_login'
      ? { available: false, ...(typeof failure.details?.command === 'string' ? { command: failure.details.command } : {}), reason: failure.message }
      : { available: false, reason: lastLine(result.stderr ?? '') || 'Amika did not answer.' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(result.stdout)
  } catch {
    return { available: false, reason: 'Amika answered with something other than a rig list.' }
  }
  const container = parsed as { items?: unknown; rigs?: unknown; sandboxes?: unknown }
  const entries = Array.isArray(parsed) ? parsed
    : Array.isArray(container?.rigs) ? container.rigs
      : Array.isArray(container?.sandboxes) ? container.sandboxes
        : Array.isArray(container?.items) ? container.items
          : []
  // A rig names its host only by id; the hostname a person recognises is on the host list.
  const hostnames = new Map<string, string>()
  if (entries.some((entry) => text((entry as Record<string, unknown> | null)?.host_id))) {
    const hosts = runAmikaSync(['host', 'list', '-o', 'json'], 'ignore')
    try {
      for (const host of JSON.parse(hosts.stdout) as Array<Record<string, unknown>>) {
        const id = text(host.id)
        const hostname = text(host.hostname)
        if (id && hostname) hostnames.set(id, hostname)
      }
    } catch {
      // The rigs are still worth listing without their hosts' names.
    }
  }
  const rigs = entries.flatMap((entry): AmikaRig[] => {
    if (typeof entry !== 'object' || entry === null) return []
    const record = entry as Record<string, unknown>
    const name = text(record.name)
    if (!name) return []
    const host = record.host
    const hostId = text(record.host_id)
    return [{
      host: text(host)
        ?? text((host as Record<string, unknown> | null)?.hostname)
        ?? text(record.hostname)
        ?? (hostId ? hostnames.get(hostId) ?? null : null),
      id: text(record.id),
      name,
      runtime: text(record.runtime),
      state: text(record.state) ?? text(record.status),
      target: `${AMIKA_PREFIX}${name}`,
    }]
  })
  return { available: true, rigs }
}
