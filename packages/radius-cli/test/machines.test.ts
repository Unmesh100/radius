import assert from 'node:assert/strict'
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import {
  amikaBinary,
  assertSshTarget,
  classifySshFailure,
  defaultMachineName,
  MachineError,
  normalizeSshTarget,
  remoteRadiusCommand,
  shellQuote,
} from '../src/machines.js'
import { nodeSshConfigReader, parseSshConfig } from '../src/ssh-config.js'

const execFileAsync = promisify(execFile)
const cli = resolve(import.meta.dirname, '../dist/radius')
const installScript = resolve(import.meta.dirname, '../install/install.sh')

function scratch(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

// --- ssh config ------------------------------------------------------------

function hostsUnder(prefix: string, files: Record<string, string>) {
  const home = scratch(prefix)
  try {
    for (const [name, text] of Object.entries(files)) {
      const path = join(home, '.ssh', name)
      mkdirSync(resolve(path, '..'), { recursive: true })
      writeFileSync(path, text)
    }
    const reader = nodeSshConfigReader(home)
    return parseSshConfig(reader.readFile(join(home, '.ssh', 'config')), reader)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

test('ssh config: named hosts are listed, patterns and Match blocks are not', () => {
  const hosts = hostsUnder('radius-ssh-', {
    config: [
      '# comment',
      'Host *',
      '  ServerAliveInterval 30',
      'Host studio studio.lan',
      '  HostName 10.0.0.7',
      '  User me',
      '  Port 2222',
      'Host *.internal !bastion',
      '  User nobody',
      'Host mini',
      '  hostname=mini.local',
      'Match host mini',
      '  User conditional',
      'Host github.com',
      '  User git',
    ].join('\n'),
  })
  assert.deepEqual(hosts.map((host) => [host.alias, host.aliases, host.hostname, host.user, host.port, host.gitOnly]), [
    ['studio', ['studio.lan'], '10.0.0.7', 'me', '2222', false],
    ['mini', [], 'mini.local', null, null, false],
    ['github.com', [], null, 'git', null, true],
  ])
})

for (const prefix of ['radius-ssh-', 'radius ssh ']) {
  test(`ssh config: every file a wildcard Include matches is listed (home "${prefix}")`, () => {
    const hosts = hostsUnder(prefix, {
      'config': 'Include config.d/* "quoted dir/extra"\nHost direct\nHost work\n  HostName shadowed\n',
      'config.d/a-work': 'Host work\n  HostName 10.0.0.1\n',
      'config.d/b-lab': 'Host lab\n',
      'config.d/.hidden': 'Host hidden\n',
      'quoted dir/extra': 'Host extra\n',
    })
    assert.deepEqual(hosts.map((host) => [host.alias, host.hostname]), [
      ['work', '10.0.0.1'],
      ['lab', null],
      ['extra', null],
      ['direct', null],
    ])
  })
}

test('ssh config: a missing file, an unreadable Include and an Include loop are all survivable', () => {
  assert.deepEqual(hostsUnder('radius-ssh-', {}), [])
  const looping = hostsUnder('radius-ssh-', {
    config: 'Include config\nInclude nowhere/*\nInclude ~/.ssh/absent\nHost only\n',
  })
  assert.deepEqual(looping.map((host) => host.alias), ['only'])
})

// --- targets and names -----------------------------------------------------

test('targets: a port written host:port becomes an ssh:// target, everything else is left alone', () => {
  assert.equal(normalizeSshTarget('me@10.0.0.7:4396'), 'ssh://me@10.0.0.7:4396')
  assert.equal(normalizeSshTarget(' studio:2222 '), 'ssh://studio:2222')
  for (const unchanged of ['studio', 'me@studio', 'ssh://me@studio:2222', 'me@fe80::1', '[::1]:22x', 'me@studio:']) {
    assert.equal(normalizeSshTarget(unchanged), unchanged)
  }
})

test('targets: nothing that ssh would read as an option or as two words is accepted', () => {
  for (const bad of ['', '-oProxyCommand=evil', 'a b', 'host\nname', 'tab\there']) {
    assert.throws(() => assertSshTarget(bad), (error: unknown) => error instanceof MachineError && error.kind === 'invalid_target')
  }
  assertSshTarget('ssh://me@[::1]:2222')
})

test('names: what can be a machine name, so the app can tell an ssh alias apart', async () => {
  const { isMachineName } = await import('../src/machines-api.js')
  assert.deepEqual(['studio', 'workstation-default', 'Studio', 'local', 'a'.repeat(33), 'mac.lan'].map(isMachineName), [true, true, false, false, false, true])
})

test('names: come from the host, stay whole for IPs, and avoid ones already taken', () => {
  const free = () => false
  assert.equal(defaultMachineName('studio', free), 'studio')
  assert.equal(defaultMachineName('me@Studio.lan', free), 'studio')
  assert.equal(defaultMachineName('ssh://me@studio:2222', free), 'studio')
  assert.equal(defaultMachineName('root@10.0.0.7', free), '10.0.0.7')
  assert.equal(defaultMachineName('ssh://me@[::1]:22', free), null)
  assert.equal(defaultMachineName('local', free), 'local-2')
  assert.equal(defaultMachineName('studio', (name) => name === 'studio' || name === 'studio-2'), 'studio-3')
  assert.equal(defaultMachineName(`${'a'.repeat(40)}.example.com`, (name) => name === 'a'.repeat(32)), `${'a'.repeat(30)}-2`)
})

for (const value of ['plain', 'ssh://me@[::1]:2222', "host';echo $HOME", 'two words', '$(id)', '`id`', 'it"s', '']) {
  test(`quoting: ${JSON.stringify(value)} survives a shell as one argument`, () => {
    const shell = spawnSync('sh', ['-c', `printf '%s' ${shellQuote(value)}`], { encoding: 'utf8' })
    assert.equal(shell.status, 0)
    assert.equal(shell.stdout, value)
  })
}

test('remote command: runs the first CLI that exists with its arguments intact, else says Radius is missing', () => {
  const home = scratch('radius-remote-')
  try {
    const launcher = join(home, 'radius')
    writeFileSync(launcher, '#!/bin/sh\nfor a in "$@"; do printf "[%s]" "$a"; done\n')
    chmodSync(launcher, 0o755)
    const args = ['chat', 'send', "it's $HOME; rm -rf /", '--project-path', '/a b/c']
    const found = spawnSync('sh', ['-c', remoteRadiusCommand(args, ['"$HOME/absent"', '"$HOME/radius"'])], {
      encoding: 'utf8',
      env: { HOME: home, PATH: '/usr/bin:/bin' },
    })
    assert.equal(found.stdout, args.map((arg) => `[${arg}]`).join(''))
    const missing = spawnSync('sh', ['-c', remoteRadiusCommand(['doctor'], ['"$HOME/absent"'])], {
      encoding: 'utf8',
      env: { HOME: home, PATH: '/usr/bin:/bin' },
    })
    assert.equal(missing.status, 127)
    assert.match(missing.stderr, /radius-not-installed/u)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('ssh failures are classified by what a person has to do about them', () => {
  const kind = (stderr: string, status = 255, timedOut = false) => classifySshFailure('studio', { status, stderr, timedOut }).kind
  assert.equal(kind('radius-not-installed\n', 127), 'radius_missing')
  assert.equal(kind('whatever', 127), 'radius_missing')
  assert.equal(kind('me@studio: Permission denied (publickey,password,keyboard-interactive).'), 'needs_login')
  assert.equal(kind('Received disconnect from 10.0.0.7: Too many authentication failures'), 'needs_login')
  assert.equal(kind('No ED25519 host key is known for studio and you have requested strict checking.\nHost key verification failed.'), 'host_key_unknown')
  assert.equal(kind('@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\nHost key verification failed.'), 'host_key_changed')
  assert.equal(kind('ssh: connect to host studio port 22: Connection refused'), 'unreachable')
  assert.equal(kind('ssh: Could not resolve hostname studio: nodename nor servname provided'), 'unreachable')
  assert.equal(kind('', null as unknown as number, true), 'unreachable')

  const login = classifySshFailure("host';echo $HOME", { status: 255, stderr: 'Permission denied (publickey).', timedOut: false })
  assert.equal(login.details?.command, "radius machine add 'host'\\'';echo $HOME'")
  // A changed host key is a warning to investigate, never a command to paste.
  assert.equal(classifySshFailure('studio', { status: 255, stderr: 'REMOTE HOST IDENTIFICATION HAS CHANGED', timedOut: false }).details?.command, undefined)

  // An Amika rig that turns this Mac's key away is not a password to type: nothing to run in a terminal would let it in.
  const rig = classifySshFailure('amika:demo-mac', { status: 255, stderr: 'admin@demo-mac.9e8a.example.test: Permission denied (publickey).', timedOut: false })
  assert.equal(rig.kind, 'unreachable')
  assert.equal(rig.message, 'demo-mac did not accept the key Amika uses from this Mac')
  assert.equal(rig.details?.command, undefined)
  assert.equal(rig.details?.hint, 'Check that `amika rig ssh demo-mac true` connects.')
  // What a command run on the rig says about its own files is that command's, not a refused login.
  assert.equal(classifySshFailure('amika:demo-mac', { status: 1, stderr: 'cat: /etc/secret: Permission denied', timedOut: false }).message, 'Cannot reach amika:demo-mac: cat: /etc/secret: Permission denied')
})

// --- the CLI against a scripted ssh ------------------------------------------

const FAKE_SSH = `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
const dir = process.env.FAKE_SSH_DIR
// "Is a shared connection up?" is asked before every Amika command; it is not a connection itself.
if (args.includes('-O') && args[args.indexOf('-O') + 1] === 'check') process.exit(fs.existsSync(dir + '/master') ? 0 : 255)
fs.appendFileSync(dir + '/calls.jsonl', JSON.stringify(args) + '\\n')
// Which Amika key each call ran with: Radius hands its own token to Amika's CLI in the environment only.
fs.appendFileSync(dir + '/keys.jsonl', JSON.stringify(process.env.AMIKA_API_KEY || null) + '\\n')
const scenario = fs.existsSync(dir + '/scenario') ? fs.readFileSync(dir + '/scenario', 'utf8').trim() : 'ok'
const installed = fs.existsSync(dir + '/installed')
const remote = args[args.length - 1]
const hello = {
  arch: 'arm64', cliVersion: '9.9.9', consoleSession: true, distribution: 'app', hostname: 'Studio.local',
  instances: scenario === 'not-running' ? [] : [{ appVersion: '9.9.9', channel: 'stable', compatible: true, instanceId: 'i-1', pid: 42 }],
  machineId: process.env.FAKE_REMOTE_MACHINE_ID || 'm_' + 'b'.repeat(32),
  machineProtocol: scenario === 'future' ? { min: 7, max: 9 } : { min: 1, max: 1 },
  osVersion: '27.0', platform: scenario === 'linux' ? 'linux' : 'darwin', user: 'me',
}
if (args[0] === 'rig' && args[1] === 'list') {
  if (scenario === 'amika-signed-out') { console.error('not logged in; run "amika auth login"'); process.exit(1) }
  // The shape Amika's CLI v0.24.0 prints: a bare array, the host named only by id.
  console.log(JSON.stringify([
    { id: 'rig_1', name: 'demo-mac', runtime: 'bare_metal', state: 'running', status: 'running', host_id: 'host_1', provider: 'amika-hostd' },
    { id: 'rig_2', name: 'linux-box', status: 'stopped', host_id: 'host_gone', provider: 'amika-hostd' },
  ]))
  process.exit(0)
}
if (args[0] === 'host' && args[1] === 'list') {
  console.log(JSON.stringify([{ id: 'host_1', hostname: 'aws-mac-1', transport_mode: 'tunnel' }]))
  process.exit(0)
}
if (scenario === 'amika-signed-out') { console.error('not logged in; run "amika auth login"'); process.exit(1) }
if (args.includes('-O')) process.exit(0)
if (scenario === 'amika-drops-once' && !fs.existsSync(dir + '/dropped')) {
  fs.writeFileSync(dir + '/dropped', '1')
  console.error('Connection closed by UNKNOWN port 65535')
  process.exit(255)
}
if (remote === 'exit') process.exit(scenario === 'login-fails' ? 255 : 0)
if (remote.includes('sh -s')) {
  fs.appendFileSync(dir + '/install-attempts.jsonl', JSON.stringify(remote) + '\\n')
  if (scenario === 'install-drops-once' && !fs.existsSync(dir + '/install-drop-seen')) {
    fs.writeFileSync(dir + '/install-drop-seen', '1')
    if (remote.includes('radius-remote-started')) process.stderr.write('radius-remote-started\\n')
    console.error('Connection closed by UNKNOWN port 65535')
    process.exit(255)
  }
  const script = fs.readFileSync(0, 'utf8')
  if (!script.includes('radius-installed')) { console.error('no installer on stdin'); process.exit(9) }
  if (scenario === 'install-fails') { console.error('radius-install: macOS Gatekeeper does not accept it'); process.exit(13) }
  fs.writeFileSync(dir + '/installed', remote)
  if (scenario === 'old-release') fs.writeFileSync(dir + '/scenario', 'old')
  console.log('radius-installed version=9.9.9 arch=arm64 action=installed path=/Applications/Radius.app')
  process.exit(0)
}
if (remote.includes("'machine' 'hello'") || remote.includes(' machine hello ')) {
  if ((scenario === 'missing' || scenario === 'install-fails' || scenario === 'install-drops-once') && !installed) { console.error('radius-not-installed'); process.exit(127) }
  if (scenario === 'old-release' && !installed) { console.error('radius-not-installed'); process.exit(127) }
  if (scenario === 'old') { console.error('INVALID_REQUEST: Unknown resource: machine'); process.exit(2) }
  if (scenario === 'denied') { console.error('me@studio: Permission denied (publickey,password).'); process.exit(255) }
  if (scenario === 'hostkey') { console.error('Host key verification failed.'); process.exit(255) }
  if (scenario === 'refused') { console.error('ssh: connect to host studio port 22: Connection refused'); process.exit(255) }
  console.log('Last login: banner noise')
  console.log(JSON.stringify(hello))
  process.exit(0)
}
if (scenario === 'remote-unauthorized') {
  console.error('CHAT_TURN_FAILED: 401 Unauthorized: you are not logged in to the model provider; your session has expired')
  process.exit(1)
}
if (scenario === 'drops') { console.error('ssh: connect to host studio port 22: Connection refused'); process.exit(255) }
if (remote.includes('IOPlatformUUID')) {
  // The identity derived without Radius, when the CLI there cannot answer.
  console.log(process.env.FAKE_REMOTE_MACHINE_ID || 'm_' + 'b'.repeat(32))
  process.exit(0)
}
if (scenario === 'drops-after-start') {
  // The other Mac started the command, then the connection went away.
  fs.appendFileSync(dir + '/started.jsonl', JSON.stringify(remote) + '\\n')
  process.stderr.write('radius-remote-started\\n')
  console.error('Shared connection to demo-mac closed.')
  process.exit(255)
}
if (scenario === 'dead-shared-login' && args.includes('ControlMaster=no') && !fs.existsSync(dir + '/dead-seen')) {
  // A shared login that died: ssh fails at the control socket, before any command is sent.
  fs.writeFileSync(dir + '/dead-seen', '1')
  console.error('mux_client_request_session: read from master failed: Broken pipe')
  process.exit(255)
}
process.stdout.write('ROUTED ' + remote + '\\n')
process.stderr.write('radius-remote-started\\nremote stderr\\n')
process.exit(3)
`

type Harness = {
  calls: () => string[][]
  dir: string
  env: NodeJS.ProcessEnv
  run: (args: string[]) => Promise<{ code: number; stderr: string; stdout: string }>
  scenario: (name: string) => void
}

async function withFakeSsh(run: (harness: Harness) => Promise<void>): Promise<void> {
  const dir = scratch('radius-machines-')
  const ssh = join(dir, 'fake-ssh')
  writeFileSync(ssh, FAKE_SSH)
  chmodSync(ssh, 0o755)
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    FAKE_SSH_DIR: dir,
    RADIUS_HOME: join(dir, 'radius-home'),
    // The same script stands in for Amika's CLI, which wraps ssh and takes its options.
    RADIUS_AMIKA: ssh,
    RADIUS_MACHINE_ID: `m_${'a'.repeat(32)}`,
    RADIUS_SSH: ssh,
  }
  try {
    await run({
      calls: () => existsSync(join(dir, 'calls.jsonl'))
        ? readFileSync(join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string[])
        : [],
      dir,
      env,
      run: async (args) => {
        try {
          const result = await execFileAsync(cli, args, { env })
          return { code: 0, stderr: result.stderr, stdout: result.stdout }
        } catch (error) {
          const failure = error as { code?: number; stderr?: string; stdout?: string }
          return { code: failure.code ?? -1, stderr: failure.stderr ?? '', stdout: failure.stdout ?? '' }
        }
      },
      scenario: (name) => writeFileSync(join(dir, 'scenario'), name),
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function errorDetails(stderr: string): { code: string; details: Record<string, unknown>; message: string } {
  return (JSON.parse(stderr) as { error: { code: string; details: Record<string, unknown>; message: string } }).error
}

test('machine add: a host that answers is saved, never prompts off a terminal, and shows up connected', async () => {
  await withFakeSsh(async ({ calls, env, run }) => {
    const added = await run(['machine', 'add', 'studio', '--json'])
    assert.equal(added.code, 0, added.stderr)
    const result = JSON.parse(added.stdout) as { alreadyAdded: boolean; machine: Record<string, unknown>; state: string }
    assert.equal(result.alreadyAdded, false)
    assert.equal(result.state, 'connected')
    assert.deepEqual(
      [result.machine.name, result.machine.target, result.machine.hostname, result.machine.appVersion],
      ['studio', 'studio', 'Studio.local', '9.9.9'],
    )
    // Off a terminal there is no interactive login, and every connection is BatchMode.
    assert.equal(calls().some((args) => args.at(-1) === 'exit'), false)
    for (const args of calls()) assert.ok(args.includes('BatchMode=yes'), args.join(' '))
    const registry = JSON.parse(readFileSync(join(env.RADIUS_HOME as string, 'machines.json'), 'utf8')) as { machines: unknown[] }
    assert.equal(registry.machines.length, 1)

    const listed = JSON.parse((await run(['machine', 'ls', '--json'])).stdout) as { machines: Array<{ name: string; state: string }> }
    assert.deepEqual(listed.machines.map((machine) => [machine.name, machine.state]), [['studio', 'connected']])

    // Adding it again the same way succeeds: that is how a waiting dialog learns it is done.
    const again = JSON.parse((await run(['machine', 'add', 'studio', '--json'])).stdout) as { alreadyAdded: boolean }
    assert.equal(again.alreadyAdded, true)
    // Reached another way, it is the same Mac and is not added twice.
    const duplicate = await run(['machine', 'add', 'me@10.0.0.7', '--json'])
    assert.equal(duplicate.code, 6)
    assert.equal(errorDetails(duplicate.stderr).details.kind, 'already_added')
  })
})

for (const [scenario, kind, command] of [
  ['denied', 'needs_login', 'radius machine add studio'],
  ['hostkey', 'host_key_unknown', 'radius machine add studio'],
  ['missing', 'radius_missing', 'radius machine add studio --install'],
  ['old', 'incompatible', 'radius machine add studio --install'],
  ['future', 'incompatible', 'radius machine add studio --install'],
] as const) {
  test(`machine add: ${scenario} fails with ${kind} and the terminal command to get past it`, async () => {
    await withFakeSsh(async ({ env, run, scenario: set }) => {
      set(scenario)
      const result = await run(['machine', 'add', 'studio', '--json'])
      assert.equal(result.code, 6)
      const error = errorDetails(result.stderr)
      assert.equal(error.code, `MACHINE_${kind.toUpperCase()}`)
      assert.equal(error.details.kind, kind)
      assert.equal(error.details.command, command)
      assert.equal(existsSync(join(env.RADIUS_HOME as string, 'machines.json')), false)
    })
  })
}

test('machine add --without-radius: a login typed by a person is handed back as the same add', async () => {
  await withFakeSsh(async ({ run, scenario }) => {
    scenario('denied')
    const denied = errorDetails((await run(['machine', 'add', 'studio', '--without-radius', '--json'])).stderr)
    assert.deepEqual([denied.details.kind, denied.details.command], ['needs_login', 'radius machine add studio --without-radius'])
  })
})

test('machine add: failures that no terminal command fixes keep their own message', async () => {
  await withFakeSsh(async ({ run, scenario }) => {
    scenario('refused')
    const refused = errorDetails((await run(['machine', 'add', 'studio', '--json'])).stderr)
    assert.equal(refused.details.kind, 'unreachable')
    assert.match(refused.message, /Connection refused/u)
    assert.equal(refused.details.command, undefined)
    scenario('linux')
    assert.equal(errorDetails((await run(['machine', 'add', 'studio', '--json'])).stderr).details.kind, 'unsupported_platform')
  })
})

test('machine add --install: pipes the installer there, then adds the machine', async () => {
  await withFakeSsh(async ({ calls, dir, run, scenario }) => {
    scenario('missing')
    const added = await run(['machine', 'add', 'studio', '--install', '--name', 'desk', '--json'])
    assert.equal(added.code, 0, added.stderr)
    const result = JSON.parse(added.stdout) as { installed: { version: string }; machine: { name: string } }
    assert.equal(result.installed.version, '9.9.9')
    assert.equal(result.machine.name, 'desk')
    // A missing Radius is installed without --force; nothing is replaced.
    assert.equal(readFileSync(join(dir, 'installed'), 'utf8'), 'echo radius-remote-started >&2; sh -s --')
    assert.equal(calls().filter((args) => String(args.at(-1)).includes('sh -s')).length, 1)
  })
})

test('machine add --install --download-url: the other Mac downloads that build, quoted as one word', async () => {
  await withFakeSsh(async ({ dir, run, scenario }) => {
    scenario('missing')
    const url = 'https://example.com/builds/Radius-nightly.dmg?sig=a&b=$(id)'
    const added = await run(['machine', 'add', 'studio', '--install', '--download-url', url, '--json'])
    assert.equal(added.code, 0, added.stderr)
    const remote = readFileSync(join(dir, 'installed'), 'utf8')
    const seen = spawnSync('sh', ['-c', `${remote.replace(/sh -s --.*$/u, '')}printenv RADIUS_DOWNLOAD_URL`], { encoding: 'utf8' })
    assert.equal(seen.stdout.trim(), url)
    const insecure = await run(['machine', 'add', 'other', '--install', '--download-url', 'http://example.com/Radius.dmg', '--json'])
    assert.equal(errorDetails(insecure.stderr).details.kind, 'install_failed')
  })
})

test('machine add --install: a release too old to pair is reported as that, not as "install again"', async () => {
  await withFakeSsh(async ({ env, run, scenario }) => {
    scenario('old-release')
    const result = await run(['machine', 'add', 'studio', '--install', '--json'])
    assert.equal(result.code, 6)
    const error = errorDetails(result.stderr)
    assert.equal(error.details.kind, 'incompatible')
    assert.equal(error.details.installedVersion, '9.9.9')
    assert.equal(error.details.command, undefined)
    assert.match(String(error.details.hint), /--download-url/u)
    assert.equal(existsSync(join(env.RADIUS_HOME as string, 'machines.json')), false)
  })
})

test('machine add --install: a connection drop after the installer starts does not send it twice', async () => {
  await withFakeSsh(async ({ dir, env, run, scenario }) => {
    scenario('install-drops-once')
    const result = await run(['machine', 'add', 'amika:demo-mac', '--install', '--json'])
    assert.equal(result.code, 6)
    assert.equal(errorDetails(result.stderr).details.kind, 'unreachable')
    const attempts = readFileSync(join(dir, 'install-attempts.jsonl'), 'utf8').trim().split('\n')
    assert.equal(attempts.length, 1, 'the installer was sent once')
    assert.ok(attempts[0]?.includes('radius-remote-started'))
    assert.equal(existsSync(join(dir, 'installed')), false)
    assert.equal(existsSync(join(env.RADIUS_HOME as string, 'machines.json')), false)
  })
})

test('machine add --install: an installer failure is reported and nothing is saved', async () => {
  await withFakeSsh(async ({ env, run, scenario }) => {
    scenario('install-fails')
    const result = await run(['machine', 'add', 'studio', '--install', '--json'])
    assert.equal(result.code, 6)
    const error = errorDetails(result.stderr)
    assert.equal(error.details.kind, 'install_failed')
    assert.match(error.message, /Gatekeeper/u)
    assert.equal(existsSync(join(env.RADIUS_HOME as string, 'machines.json')), false)
  })
})

test('machine add: this Mac itself is refused', async () => {
  await withFakeSsh(async ({ env, run }) => {
    const result = await execFileAsync(cli, ['machine', 'add', 'localhost', '--json'], {
      env: { ...env, FAKE_REMOTE_MACHINE_ID: env.RADIUS_MACHINE_ID },
    }).then(() => null, (error: { stderr: string }) => error)
    assert.equal(errorDetails(result?.stderr ?? '{}').details.kind, 'is_this_machine')
    void run
  })
})

test('machine ls: reports what each machine is doing now, not just that it was added', async () => {
  await withFakeSsh(async ({ env, run, scenario }) => {
    await run(['machine', 'add', 'studio', '--json'])
    const state = async () => {
      const listed = JSON.parse((await run(['machine', 'ls', '--json'])).stdout) as { machines: Array<{ reason: string | null; state: string }> }
      return listed.machines[0]
    }
    for (const [name, expected] of [
      ['denied', 'needs_login'],
      ['hostkey', 'needs_login'],
      ['refused', 'unreachable'],
      ['missing', 'radius_missing'],
      ['old', 'needs_update'],
      ['not-running', 'app_not_running'],
    ] as const) {
      scenario(name)
      const current = await state()
      assert.equal(current.state, expected, name)
      assert.ok(current.reason, name)
    }
    scenario('ok')
    const other = await execFileAsync(cli, ['machine', 'ls', '--json'], {
      env: { ...env, FAKE_REMOTE_MACHINE_ID: `m_${'c'.repeat(32)}` },
    })
    assert.equal((JSON.parse(other.stdout) as { machines: Array<{ state: string }> }).machines[0].state, 'identity_changed')
  })
})

test('--on: runs the command on that Mac with its arguments intact and returns its exit status', async () => {
  await withFakeSsh(async ({ calls, run, scenario }) => {
    await run(['machine', 'add', 'studio', '--json'])
    const routed = await run(['--on', 'studio', 'tab', 'open', 'https://example.com/?a=1&b=2', '--project-path', '/Users/me/my app', '--json'])
    assert.equal(routed.code, 3)
    // What the remote command printed comes back; the start marker is ours and does not.
    assert.equal(routed.stderr.trim(), 'remote stderr')
    const remote = routed.stdout.replace(/^ROUTED /u, '').trim()
    // What the other Mac's shell runs hands the CLI there exactly these words.
    const words = spawnSync('sh', ['-c', `set -- ${remote.slice(remote.indexOf("' radius ") + "' radius ".length)}; for a in "$@"; do printf '[%s]' "$a"; done`], { encoding: 'utf8' })
    // The command is prefixed with the id of the Mac that was added: the CLI there refuses to run as any other.
    assert.equal(words.stdout, `[--expect-machine][m_${'b'.repeat(32)}][tab][open][https://example.com/?a=1&b=2][--project-path][/Users/me/my app][--json]`)
    assert.ok(calls().at(-1)?.includes('BatchMode=yes'))

    const unknown = await run(['--on', 'nowhere', 'tab', 'list', '--json'])
    assert.equal(unknown.code, 3)
    assert.equal(errorDetails(unknown.stderr).code, 'MACHINE_NOT_FOUND')

    scenario('drops')
    const dropped = await run(['--on', 'studio', 'tab', 'list', '--json'])
    assert.equal(dropped.code, 6)
    assert.equal(errorDetails(dropped.stderr).details.kind, 'unreachable')

    const nested = await run(['--on', 'studio', 'machine', 'ls', '--json'])
    assert.equal(nested.code, 2)
  })
})

test('machine rename and rm: the list changes and the shared login is closed', async () => {
  await withFakeSsh(async ({ calls, run }) => {
    await run(['machine', 'add', 'studio', '--json'])
    assert.equal((await run(['machine', 'rename', 'studio', 'desk', '--json'])).code, 0)
    assert.equal((await run(['machine', 'rename', 'desk', 'Not A Name', '--json'])).code, 6)
    const removed = await run(['machine', 'rm', 'desk', '--json'])
    assert.deepEqual(JSON.parse(removed.stdout), { removed: 'desk' })
    assert.ok(calls().some((args) => args.includes('-O') && args.includes('exit')))
    const listed = JSON.parse((await run(['machine', 'ls', '--json'])).stdout) as { machines: unknown[] }
    assert.deepEqual(listed.machines, [])
  })
})

test('machine login: refuses without a terminal and names the command to run in one', async () => {
  await withFakeSsh(async ({ run }) => {
    await run(['machine', 'add', 'studio', '--json'])
    const result = await run(['machine', 'login', 'studio', '--json'])
    assert.equal(result.code, 6)
    assert.equal(errorDetails(result.stderr).details.command, 'radius machine login studio')
  })
})

// --- Amika as the transport ---------------------------------------------------

test('targets: amika:<rig> is kept whole, named after the rig, and never read as host:port', () => {
  assert.equal(normalizeSshTarget('amika:demo-mac'), 'amika:demo-mac')
  assert.equal(normalizeSshTarget('amika:1234'), 'amika:1234')
  assert.equal(defaultMachineName('amika:Demo-Mac', () => false), 'demo-mac')
  assert.equal(defaultMachineName('amika:name=demo-mac', () => false), 'demo-mac')
  assertSshTarget('amika:id=rig_1')
  for (const bad of ['amika:', 'amika:-oProxyCommand=x', 'amika:two words', 'amika:$(id)']) {
    assert.throws(() => assertSshTarget(bad), (error: unknown) => error instanceof MachineError && error.kind === 'invalid_target', bad)
  }
})

test('amika: the first command goes through `amika rig ssh` and leaves a shared connection for the next', async () => {
  await withFakeSsh(async ({ calls, dir, run }) => {
    const added = await run(['machine', 'add', 'amika:demo-mac', '--json'])
    assert.equal(added.code, 0, added.stderr)
    const result = JSON.parse(added.stdout) as { machine: { name: string; target: string }; state: string }
    assert.deepEqual([result.machine.name, result.machine.target, result.state], ['demo-mac', 'amika:demo-mac', 'connected'])
    for (const args of calls()) {
      assert.deepEqual(args.slice(0, 3), ['rig', 'ssh', '-T'])
      assert.ok(args.includes('BatchMode=yes'))
      assert.ok(args.includes('ControlMaster=auto') && args.includes('ControlPersist=600'))
      assert.equal(args.at(-2), 'demo-mac')
    }

    // Once that connection is up, commands ride it with plain ssh: no Amika round trip.
    writeFileSync(join(dir, 'master'), '')
    const before = calls().length
    const routed = await run(['--on', 'demo-mac', 'tab', 'list', '--json'])
    assert.equal(routed.code, 3)
    const riding = calls().slice(before)
    assert.equal(riding.length, 1)
    assert.equal(riding[0][0], '-T')
    assert.ok(riding[0].includes('ControlMaster=no') && riding[0].includes('BatchMode=yes'))
    assert.equal(riding[0].includes('rig'), false)

    // Forgetting the machine closes the shared connection.
    assert.equal((await run(['machine', 'rm', 'demo-mac', '--json'])).code, 0)
    assert.ok(calls().some((args) => args.includes('-O') && args.includes('exit')))
  })
})

test('amika: a connection dropped while it is being set up is opened again, and the command still runs', async () => {
  await withFakeSsh(async ({ calls, run, scenario }) => {
    scenario('amika-drops-once')
    const added = await run(['machine', 'add', 'amika:demo-mac', '--json'])
    assert.equal(added.code, 0, added.stderr)
    assert.equal(calls().filter((args) => args[0] === 'rig').length, 2)
  })
})

test('ssh: a dropped direct connection is reported, never silently repeated', async () => {
  await withFakeSsh(async ({ calls, run, scenario }) => {
    scenario('amika-drops-once')
    const added = await run(['machine', 'add', 'studio', '--json'])
    assert.equal(added.code, 6)
    assert.equal(errorDetails(added.stderr).details.kind, 'unreachable')
    assert.equal(calls().length, 1)
  })
})

test('amika: a lapsed sign-in says to sign in to Amika, for add, ls and --on alike', async () => {
  await withFakeSsh(async ({ run, scenario }) => {
    await run(['machine', 'add', 'amika:demo-mac', '--json'])
    scenario('amika-signed-out')
    const add = errorDetails((await run(['machine', 'add', 'amika:other', '--json'])).stderr)
    assert.deepEqual([add.details.kind, add.details.command], ['needs_login', 'amika auth login'])
    const listed = JSON.parse((await run(['machine', 'ls', '--json'])).stdout) as { machines: Array<{ state: string }> }
    assert.equal(listed.machines[0].state, 'needs_login')
    const routed = await run(['--on', 'demo-mac', 'tab', 'list', '--json'])
    assert.equal(routed.code, 6)
    assert.equal(errorDetails(routed.stderr).details.command, 'amika auth login')
  })
})

function writeRadiusAmikaToken(env: NodeJS.ProcessEnv, token: string, expiresAt: number, mode = 0o600): void {
  const directory = join(env.RADIUS_HOME!, 'amika')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  writeFileSync(join(directory, 'principal-token'), token, { mode })
  chmodSync(join(directory, 'principal-token'), mode)
  writeFileSync(join(directory, 'principal-token.json'), JSON.stringify({ version: 1, expiresAt }), { mode: 0o600 })
}

function amikaKeys(dir: string): Array<string | null> {
  return existsSync(join(dir, 'keys.jsonl'))
    ? readFileSync(join(dir, 'keys.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string | null)
    : []
}

test('amika: the token Radius holds signs in to Amika, in the environment only, with no `amika auth login`', async () => {
  await withFakeSsh(async ({ calls, dir, env, run }) => {
    writeRadiusAmikaToken(env, 'amk_pt_v1_radius_issued_token', Date.now() + 30 * 60_000)
    const added = await run(['machine', 'add', 'amika:demo-mac', '--json'])
    assert.equal(added.code, 0, added.stderr)
    assert.ok(calls().length > 0)
    // Amika's CLI got the same arguments as ever, and the token only through its environment.
    for (const args of calls()) {
      assert.deepEqual(args.slice(0, 3), ['rig', 'ssh', '-T'])
      assert.equal(args.some((arg) => arg.includes('amk_pt_v1')), false)
    }
    assert.deepEqual([...new Set(amikaKeys(dir))], ['amk_pt_v1_radius_issued_token'])
  })
})

test('amika: an expired, missing or loosely-permissioned Radius token is never handed to Amika', async () => {
  await withFakeSsh(async ({ dir, env, run }) => {
    // No token from Radius: Amika's own sign-in is used, as before.
    assert.equal((await run(['machine', 'add', 'amika:demo-mac', '--json'])).code, 0)
    // Expired.
    writeRadiusAmikaToken(env, 'amk_pt_v1_expired', Date.now() + 5_000)
    await run(['machine', 'ls', '--json'])
    // Readable by others: someone else may have planted or read it.
    writeRadiusAmikaToken(env, 'amk_pt_v1_loose', Date.now() + 30 * 60_000, 0o644)
    await run(['machine', 'ls', '--json'])
    assert.deepEqual([...new Set(amikaKeys(dir))], [null])
  })
})

test('amika: a key already in the environment is a person using their own Amika account, and wins', async () => {
  await withFakeSsh(async ({ dir, env, run }) => {
    writeRadiusAmikaToken(env, 'amk_pt_v1_radius_issued_token', Date.now() + 30 * 60_000)
    env.AMIKA_API_KEY = 'amk_personal_key'
    assert.equal((await run(['machine', 'add', 'amika:demo-mac', '--json'])).code, 0)
    assert.deepEqual([...new Set(amikaKeys(dir))], ['amk_personal_key'])
  })
})

test('amika: where Radius signs in, a lapsed token says to open Radius, never to run `amika auth login`', async () => {
  await withFakeSsh(async ({ env, run, scenario }) => {
    writeRadiusAmikaToken(env, 'amk_pt_v1_radius_issued_token', Date.now() + 30 * 60_000)
    await run(['machine', 'add', 'amika:demo-mac', '--json'])
    scenario('amika-signed-out')
    for (const expiresAt of [Date.now() + 30 * 60_000, Date.now() - 1_000]) {
      writeRadiusAmikaToken(env, 'amk_pt_v1_radius_issued_token', expiresAt)
      const add = errorDetails((await run(['machine', 'add', 'amika:other', '--json'])).stderr)
      assert.equal(add.details.kind, 'needs_login')
      assert.equal(add.details.command, undefined)
      assert.match(String(add.details.hint), /Open Radius/u)
    }
  })
})

test('amika: a remote command that fails with its own sign-in error keeps its own exit status', async () => {
  await withFakeSsh(async ({ run, scenario }) => {
    await run(['machine', 'add', 'amika:demo-mac', '--json'])
    scenario('remote-unauthorized')
    const routed = await run(['--on', 'demo-mac', 'chat', 'status', 'conv-1', '--json'])
    assert.equal(routed.code, 1)
    assert.match(routed.stderr, /CHAT_TURN_FAILED/u)
  })
})

test('amika: Radius prefers the newest CLI it keeps for itself over whatever is on PATH', () => {
  const home = scratch('radius-amika-tools-')
  const saved = { home: process.env.RADIUS_HOME, amika: process.env.RADIUS_AMIKA }
  try {
    delete process.env.RADIUS_AMIKA
    process.env.RADIUS_HOME = home
    assert.equal(amikaBinary(), 'amika')
    const platform = `${process.platform}-${process.arch}`
    for (const version of ['0.9.12', '0.27.0', '0.24.0', 'not-a-version']) {
      mkdirSync(join(home, 'tools', 'amika', version, platform), { recursive: true })
      writeFileSync(join(home, 'tools', 'amika', version, platform, 'amika'), '')
    }
    assert.equal(amikaBinary(), join(home, 'tools', 'amika', '0.27.0', platform, 'amika'))
    process.env.RADIUS_AMIKA = '/explicit/amika'
    assert.equal(amikaBinary(), '/explicit/amika')
  } finally {
    if (saved.home === undefined) delete process.env.RADIUS_HOME; else process.env.RADIUS_HOME = saved.home
    if (saved.amika === undefined) delete process.env.RADIUS_AMIKA; else process.env.RADIUS_AMIKA = saved.amika
    rmSync(home, { recursive: true, force: true })
  }
})

test('amika: a missing CLI is reported as that', async () => {
  await withFakeSsh(async ({ env }) => {
    const result = await execFileAsync(cli, ['machine', 'add', 'amika:demo-mac', '--json'], {
      env: { ...env, RADIUS_AMIKA: '/nonexistent/amika' },
    }).then(() => null, (error: { stderr: string }) => error)
    const error = errorDetails(result?.stderr ?? '{}')
    assert.equal(error.details.kind, 'unreachable')
    assert.match(error.message, /Amika CLI is not installed/u)
  })
})

test('machine hosts --amika: lists rigs beside ssh hosts, or says why it cannot', async () => {
  await withFakeSsh(async ({ run, scenario }) => {
    await run(['machine', 'add', 'amika:demo-mac', '--json'])
    const listed = JSON.parse((await run(['machine', 'hosts', '--amika', '--json'])).stdout) as {
      amika: { available: boolean; rigs: Array<Record<string, unknown>> }
    }
    assert.deepEqual(listed.amika.rigs, [
      { addedAs: 'demo-mac', host: 'aws-mac-1', id: 'rig_1', name: 'demo-mac', runtime: 'bare_metal', state: 'running', target: 'amika:demo-mac' },
      { addedAs: null, host: null, id: 'rig_2', name: 'linux-box', runtime: null, state: 'stopped', target: 'amika:linux-box' },
    ])
    // Without the flag, Amika is not consulted at all.
    assert.equal('amika' in (JSON.parse((await run(['machine', 'hosts', '--json'])).stdout) as object), false)
    scenario('amika-signed-out')
    const signedOut = JSON.parse((await run(['machine', 'hosts', '--amika', '--json'])).stdout) as {
      amika: { available: boolean; command?: string }
    }
    assert.deepEqual([signedOut.amika.available, signedOut.amika.command], [false, 'amika auth login'])
  })
})

// --- instance discovery ------------------------------------------------------

test('a descriptor left by a crashed Radius is not a running instance', async () => {
  const dir = scratch('radius-stale-')
  const endpoint = join(dir, 'live.sock')
  const server = createServer((socket) => {
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      const request = JSON.parse(chunk.slice(0, chunk.indexOf('\n'))) as { id: string; method: string }
      const value = request.method === 'handshake'
        ? { appVersion: '1.0.0', capabilities: {}, channel: 'stable', instanceId: 'live', protocol: 1 }
        : { appVersion: '1.0.0', instanceId: 'live' }
      socket.end(`${JSON.stringify({ id: request.id, ok: true, value })}\n`)
    })
  })
  await new Promise<void>((resolveListen) => server.listen(endpoint, resolveListen))
  try {
    const descriptor = (instanceId: string, path: string) => JSON.stringify({
      appVersion: '1.0.0', channel: 'stable', endpoint: path, instanceId, pid: process.pid,
      protocol: { min: 1, max: 1 }, token: 't', updatedAt: new Date().toISOString(),
    })
    // Same live pid (as when macOS reuses a crashed app's pid), but no socket.
    writeFileSync(join(dir, 'stale.json'), descriptor('stale', join(dir, 'gone.sock')))
    writeFileSync(join(dir, 'live.json'), descriptor('live', endpoint))
    const result = await execFileAsync(cli, ['doctor', '--json'], {
      env: { ...process.env, RADIUS_AUTOMATION_ENDPOINT: '', RADIUS_AUTOMATION_REGISTRY_DIR: dir },
    })
    const report = JSON.parse(result.stdout) as { compatible: boolean; instanceId: string; machineId: string }
    assert.equal(report.instanceId, 'live')
    assert.equal(report.compatible, true)
    assert.match(report.machineId, /^m_[0-9a-f]{32}$/u)
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- installer ---------------------------------------------------------------

test('installer: the CLI embeds the script it ships, and the script is valid sh', () => {
  const embedded = execFileSync(cli, ['app', 'install-script'], { encoding: 'utf8' })
  assert.equal(embedded, readFileSync(installScript, 'utf8'))
  assert.equal(spawnSync('sh', ['-n', installScript]).status, 0)
  // In the monorepo, radiusbrowser.com/install.sh serves a copy: `curl | sh` and `machine add --install` must run the same thing.
  const websiteInstallScript = resolve(import.meta.dirname, '../../../website/public/install.sh')
  if (existsSync(websiteInstallScript)) {
    assert.equal(readFileSync(websiteInstallScript, 'utf8'), embedded)
  }
})

test('installer: plans without touching anything, and refuses bad input before downloading', { skip: process.platform !== 'darwin' }, () => {
  const dir = scratch('radius-install-')
  try {
    const run = (args: string[], env: Record<string, string> = {}) => spawnSync('sh', ['-s', '--', ...args], {
      encoding: 'utf8',
      env: { ...process.env, RADIUS_INSTALL_BIN_DIR: join(dir, 'bin'), RADIUS_INSTALL_DIR: join(dir, 'Applications'), ...env },
      input: readFileSync(installScript, 'utf8'),
    })
    const plan = run(['--dry-run'])
    assert.equal(plan.status, 0, plan.stderr)
    assert.match(plan.stdout, new RegExp(`^radius-install-plan arch=(arm64|x64) existing=none dest=${join(dir, 'Applications')}/Radius\\.app url=https://radiusbrowser\\.com/download/latest/darwin/(arm64|x64)\\?source=install-script\\n$`, 'u'))
    assert.equal(existsSync(join(dir, 'Applications')), false)
    assert.equal(run(['--bogus']).status, 2)
    assert.equal(run([], { RADIUS_DOWNLOAD_URL: 'http://example.com/Radius.dmg' }).status, 2)
    // Something that is not Radius sitting at the destination is never trusted or linked.
    mkdirSync(join(dir, 'Applications', 'Radius.app', 'Contents'), { recursive: true })
    const impostor = run([])
    assert.equal(impostor.status, 13)
    assert.equal(existsSync(join(dir, 'bin', 'radius')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('--on: a command that started on the other Mac is never sent twice, however the connection then fails', async () => {
  await withFakeSsh(async ({ calls, dir, run, scenario }) => {
    await run(['machine', 'add', 'amika:demo-mac', '--json'])
    // Over a shared login, where any failure used to be retried.
    writeFileSync(join(dir, 'master'), '1')
    const before = calls().length
    scenario('drops-after-start')
    const dropped = await run(['--on', 'demo-mac', 'chat', 'send', 'Run the tests', '--project-path', '/p', '--watch', '--json'])
    assert.equal(dropped.code, 6)
    assert.equal(errorDetails(dropped.stderr).details.kind, 'unreachable')
    assert.ok(!dropped.stderr.includes('radius-remote-started'))
    assert.equal(readFileSync(join(dir, 'started.jsonl'), 'utf8').trim().split('\n').length, 1, 'the remote command ran once')
    assert.equal(calls().length - before, 1)
  })
})

test('--on through Amika: a shared login that turned out to be dead is opened again, since nothing was sent', async () => {
  await withFakeSsh(async ({ calls, dir, run, scenario }) => {
    await run(['machine', 'add', 'amika:demo-mac', '--json'])
    // ssh reports a shared login as up, but its master process is gone.
    writeFileSync(join(dir, 'master'), '1')
    const before = calls().filter((args) => !args.includes('-O')).length
    scenario('dead-shared-login')
    const routed = await run(['--on', 'demo-mac', 'tab', 'list', '--json'])
    assert.equal(routed.code, 3, routed.stderr)
    assert.match(routed.stdout, /^ROUTED /u)
    const sent = calls().filter((args) => !args.includes('-O')).slice(before)
    assert.equal(sent.length, 2)
    assert.ok(sent[0].includes('ControlMaster=no'), 'first over the shared login')
    assert.equal(sent[1][0], 'rig', 'then a fresh connection through Amika')
  })
})

test('--expect-machine: the CLI runs nothing unless it is the Mac that was added', async () => {
  await withFakeSsh(async ({ env, run }) => {
    const other = await run(['--expect-machine', `m_${'c'.repeat(32)}`, 'app', 'install-script', '--json'])
    assert.equal(other.code, 6)
    assert.equal(errorDetails(other.stderr).details.kind, 'identity_changed')
    assert.equal(other.stdout, '')
    const same = await run(['--expect-machine', String(env.RADIUS_MACHINE_ID), 'app', 'install-script'])
    assert.equal(same.code, 0, same.stderr)
    assert.match(same.stdout, /radius-install/u)
    assert.equal((await run(['--expect-machine'])).code, 2)
  })
})

test('machine update: replaces Radius only on the Mac that was added, including when Radius there cannot answer', async () => {
  await withFakeSsh(async ({ calls, dir, env, run, scenario }) => {
    await run(['machine', 'add', 'studio', '--json'])
    const installs = () => calls().filter((args) => String(args.at(-1)).includes('sh -s')).length
    const elsewhere = { ...env, FAKE_REMOTE_MACHINE_ID: `m_${'c'.repeat(32)}` }
    const update = async (environment: NodeJS.ProcessEnv) => {
      try {
        const result = await execFileAsync(cli, ['machine', 'update', 'studio', '--json'], { env: environment })
        return { code: 0, stderr: result.stderr }
      } catch (error) {
        const failure = error as { code?: number; stderr?: string }
        return { code: failure.code ?? -1, stderr: failure.stderr ?? '' }
      }
    }
    // The alias now reaches a different Mac whose Radius answers.
    const changed = await update(elsewhere)
    assert.equal(changed.code, 6)
    assert.equal(errorDetails(changed.stderr).details.kind, 'identity_changed')
    // The same, with no Radius there to ask: the id is derived over ssh.
    scenario('missing')
    const changedWithoutRadius = await update(elsewhere)
    assert.equal(errorDetails(changedWithoutRadius.stderr).details.kind, 'identity_changed')
    assert.equal(installs(), 0, 'nothing was installed on the other Mac')
    // The Mac that was added, with Radius missing: this is the repair `update` is for.
    const repaired = await update(env)
    assert.equal(repaired.code, 0, repaired.stderr)
    assert.equal(installs(), 1)
    void dir
  })
})

// The published declarations for `./machines` are written by hand; this fails to
// compile when they and the implementation stop describing the same thing.
const publishedMachinesApi: typeof import('../types/machines.js') = await import('../src/machines-api.js')
void publishedMachinesApi

test('the app\'s connection: ssh for an ssh target, the Amika CLI for a rig, and never a target ssh would read as an option', async () => {
  const { listRemoteMachines, remoteCommandFor } = await import('../src/machines-api.js')
  const previousHome = process.env.RADIUS_HOME
  const previousSsh = process.env.RADIUS_SSH
  const home = mkdtempSync(join(tmpdir(), 'radius-machines-api-'))
  process.env.RADIUS_HOME = home
  delete process.env.RADIUS_SSH
  try {
    const direct = remoteCommandFor('studio')
    assert.equal(direct.program, 'ssh')
    assert.equal(direct.args.at(-1), 'studio')
    assert.ok(direct.args.includes('BatchMode=yes'), 'a background connection never stops to ask')
    const rig = remoteCommandFor('amika:demo-mac')
    assert.match(rig.program, /amika$/)
    assert.deepEqual(rig.args.slice(0, 3), ['rig', 'ssh', '-T'])
    assert.equal(rig.args.at(-1), 'demo-mac')
    assert.throws(() => remoteCommandFor('-oProxyCommand=evil'))
    assert.deepEqual(listRemoteMachines(), [])
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, 'machines.json'), JSON.stringify({ version: 1, machines: [{
      name: 'desk', target: 'me@desk.local', machineId: 'm_0123456789abcdef0123456789abcdef', hostname: 'desk.local', user: 'me',
      arch: 'arm64', addedAt: '', lastSeenAt: '', appVersion: null, cliVersion: '0', osVersion: '',
    }] }))
    assert.deepEqual(listRemoteMachines(), [{
      name: 'desk', target: 'me@desk.local', machineId: 'm_0123456789abcdef0123456789abcdef', hostname: 'desk.local', user: 'me', arch: 'arm64',
    }])
  } finally {
    if (previousHome === undefined) delete process.env.RADIUS_HOME
    else process.env.RADIUS_HOME = previousHome
    if (previousSsh !== undefined) process.env.RADIUS_SSH = previousSsh
    rmSync(home, { recursive: true, force: true })
  }
})

test('the app adds a Mac without asking: success, what needs a terminal, and what needs a yes to installing', async () => {
  const { addRemoteMachine, listRemoteMachines, listSshHosts, savedTargetFor } = await import('../src/machines-api.js')
  // How a typed destination is matched against a saved machine: the way `machine add` saves it.
  assert.deepEqual(['studio', 'me@studio.local', 'me@studio.local:2222', 'ssh://me@studio.local:2222', 'amika:demo-mac'].map(savedTargetFor), ['studio', 'me@studio.local', 'ssh://me@studio.local:2222', 'ssh://me@studio.local:2222', 'amika:demo-mac'])
  await withFakeSsh(async ({ calls, dir, env, scenario }) => {
    const names = ['FAKE_SSH_DIR', 'RADIUS_HOME', 'RADIUS_AMIKA', 'RADIUS_MACHINE_ID', 'RADIUS_SSH', 'HOME'] as const
    const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]))
    const home = join(dir, 'home')
    mkdirSync(join(home, '.ssh'), { recursive: true })
    writeFileSync(join(home, '.ssh', 'config'), [
      'Host studio studio-lan', '  HostName Studio.local', '  User me', '',
      'Host github.com', '  User git', '',
      'Host *.internal', '  User ops', '',
      // What Amika writes for a rig: for its own connections, not a Mac to add by this name.
      'Host demo-mac.00000000-0000-4000-8000-000000000001.example.test', '  User admin', '',
    ].join('\n'))
    for (const name of names) process.env[name] = name === 'HOME' ? home : env[name]
    try {
      assert.deepEqual(listSshHosts(), [{ alias: 'studio', aliases: ['studio-lan'], hostname: 'Studio.local', user: 'me', addedAs: null }])

      // A password or a new host key is for a terminal: the line to run there comes back, and nothing is saved.
      for (const [name, kind] of [['denied', 'needs_login'], ['hostkey', 'host_key_unknown']] as const) {
        scenario(name)
        const result = await addRemoteMachine({ target: 'studio' })
        assert.equal(result.ok, false)
        if (result.ok) continue
        assert.deepEqual([result.kind, result.command, result.installable], [kind, 'radius machine add studio', false])
        // Added for agent sessions only: the line finishes that add, and never offers to install Radius there.
        const bare = await addRemoteMachine({ target: 'studio', withoutRadius: true })
        assert.equal(bare.ok, false)
        if (!bare.ok) assert.deepEqual([bare.kind, bare.command], [kind, 'radius machine add studio --without-radius'])
      }
      // No Radius there, or one too old: a yes to installing, not a terminal.
      for (const name of ['missing', 'old'] as const) {
        scenario(name)
        const result = await addRemoteMachine({ target: 'studio' })
        assert.equal(result.ok, false)
        if (result.ok) continue
        assert.deepEqual([result.command, result.installable], [null, true], name)
      }
      // Nothing to run and nothing to install: the reason alone.
      scenario('refused')
      const refused = await addRemoteMachine({ target: 'studio' })
      assert.equal(refused.ok, false)
      if (!refused.ok) {
        assert.deepEqual([refused.kind, refused.command, refused.installable], ['unreachable', null, false])
        assert.match(refused.message, /Connection refused/u)
        assert.match(refused.hint ?? '', /ssh studio/u)
      }
      const invalid = await addRemoteMachine({ target: '-oProxyCommand=evil' })
      assert.equal(invalid.ok, false)
      if (!invalid.ok) assert.equal(invalid.kind, 'invalid_target')
      assert.deepEqual(listRemoteMachines(), [])

      // It answers: saved, and the ssh config row says under which name.
      scenario('ok')
      const added = await addRemoteMachine({ target: 'studio' })
      assert.equal(added.ok, true)
      if (added.ok) {
        assert.deepEqual([added.machine.name, added.machine.target, added.machine.hostname, added.alreadyAdded, added.installedVersion], ['studio', 'studio', 'Studio.local', false, null])
      }
      assert.deepEqual(listSshHosts().map((host) => [host.alias, host.addedAs]), [['studio', 'studio']])
      const again = await addRemoteMachine({ target: 'studio' })
      assert.equal(again.ok && again.alreadyAdded, true)
      // Nothing here ever lets ssh stop to ask.
      assert.equal(calls().some((args) => args.at(-1) === 'exit'), false)
      for (const args of calls()) assert.ok(args.includes('BatchMode=yes'), args.join(' '))
    } finally {
      for (const name of names) {
        if (previous[name] === undefined) delete process.env[name]
        else process.env[name] = previous[name]
      }
    }
  })
})

/** Installs Radius on a Mac that has none and adds it, through the app's side of the package as `load` gives it. */
async function installsThenAdds(load: () => Promise<Pick<typeof import('../src/machines-api.js'), 'addRemoteMachine'>>): Promise<void> {
  const { addRemoteMachine } = await load()
  await withFakeSsh(async ({ env, scenario }) => {
    const names = ['FAKE_SSH_DIR', 'RADIUS_HOME', 'RADIUS_AMIKA', 'RADIUS_MACHINE_ID', 'RADIUS_SSH'] as const
    const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]))
    for (const name of names) process.env[name] = env[name]
    try {
      scenario('missing')
      const progress: string[] = []
      const result = await addRemoteMachine({ target: 'studio', install: true, onProgress: (message) => progress.push(message) })
      assert.equal(result.ok, true, JSON.stringify(result))
      if (result.ok) assert.ok(result.installedVersion)
      assert.match(progress.join('\n'), /Installing Radius on studio/u)
    } finally {
      for (const name of names) {
        if (previous[name] === undefined) delete process.env[name]
        else process.env[name] = previous[name]
      }
    }
  })
}

test('the app installs Radius on a Mac that has none when told to, and then adds it', async () => {
  await installsThenAdds(() => import('../src/machines-api.js'))
})

test('the built file Radius loads carries the installer: it installs with no install.sh beside it', async () => {
  // As it is inside Radius.app: dist/machines.js with nothing else of the package around it.
  const dir = scratch('radius-machines-dist-')
  try {
    mkdirSync(join(dir, 'dist'))
    copyFileSync(resolve(import.meta.dirname, '../dist/machines.js'), join(dir, 'dist', 'machines.js'))
    await installsThenAdds(() => import(pathToFileURL(join(dir, 'dist', 'machines.js')).href))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
