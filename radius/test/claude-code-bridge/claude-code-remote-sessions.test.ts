import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveRemoteClaudeAuth } from '../../src/main/lib/claude-code/remote-auth.ts'
import { ClaudeCodeRemoteSessions } from '../../src/main/lib/claude-code/remote-sessions.ts'
import { createClaudeCodeWorkspaceMcpServer, switchWorkspaceDescription } from '../../src/main/lib/claude-code/workspace-tools.ts'
import { cloudAgentsBaseUrl, DEFAULT_CLOUD_AGENTS_URL } from '../../src/main/lib/cloud-agents/client.ts'
import { parseCloudMacAlias, type EnsureCloudHostOptions, type RemoteHost } from '../../src/main/lib/remote-macs/host.ts'
import { otherMacsInstruction } from '../../src/main/lib/remote-macs/workspace-tool.ts'

const noKeychain = { readKeychain: async () => null }

test('sign-in for another Mac: what the session already uses, then a stored token, then a lent login only when asked', async () => {
  // An API key from Settings is the same credential on any Mac.
  assert.deepEqual(
    await resolveRemoteClaudeAuth({ ANTHROPIC_API_KEY: 'sk-key', CLAUDE_CONFIG_DIR: '/x' }, {}, noKeychain),
    { env: { ANTHROPIC_API_KEY: 'sk-key' }, source: 'session-environment' },
  )
  // A gateway is passed along; one on this Mac's loopback cannot be reached from there.
  assert.deepEqual(
    (await resolveRemoteClaudeAuth({ ANTHROPIC_AUTH_TOKEN: 't', ANTHROPIC_BASE_URL: 'https://gateway.example/v1' }, {}, noKeychain))?.env,
    { ANTHROPIC_AUTH_TOKEN: 't', ANTHROPIC_BASE_URL: 'https://gateway.example/v1' },
  )
  assert.equal(await resolveRemoteClaudeAuth({ ANTHROPIC_AUTH_TOKEN: 't', ANTHROPIC_BASE_URL: 'http://127.0.0.1:4141' }, {}, noKeychain), null)

  const keychain = (items: Record<string, string>) => ({ readKeychain: async (service: string) => items[service] ?? null, now: () => 1_000 })
  const login = JSON.stringify({ claudeAiOauth: { accessToken: 'login-access', refreshToken: 'never-leaves', expiresAt: 500_000 } })
  // The stored one-year token wins over the login, and the login is not read without the opt-in.
  assert.deepEqual(
    await resolveRemoteClaudeAuth({}, { RADIUS_CLAUDE_REMOTE_LEND_LOGIN: '1' }, keychain({ 'Radius Remote Claude Code': 'year-token', 'Claude Code-credentials': login })),
    { env: { CLAUDE_CODE_OAUTH_TOKEN: 'year-token' }, source: 'stored-token' },
  )
  assert.equal(await resolveRemoteClaudeAuth({}, {}, keychain({ 'Claude Code-credentials': login })), null)
  const lent = await resolveRemoteClaudeAuth({}, { RADIUS_CLAUDE_REMOTE_LEND_LOGIN: '1' }, keychain({ 'Claude Code-credentials': login }))
  assert.deepEqual(lent, { env: { CLAUDE_CODE_OAUTH_TOKEN: 'login-access' }, source: 'lent-login' })
  assert.ok(!JSON.stringify(lent).includes('never-leaves'))
  // An expired login is not lent, and neither is one that belongs to a different Claude home.
  const expired = JSON.stringify({ claudeAiOauth: { accessToken: 'old', expiresAt: 900 } })
  assert.equal(await resolveRemoteClaudeAuth({}, { RADIUS_CLAUDE_REMOTE_LEND_LOGIN: '1' }, keychain({ 'Claude Code-credentials': expired })), null)
  assert.equal(
    await resolveRemoteClaudeAuth({ CLAUDE_CONFIG_DIR: '/somewhere/else' }, { RADIUS_CLAUDE_REMOTE_LEND_LOGIN: '1' }, keychain({ 'Claude Code-credentials': login })),
    null,
  )
})

function fakeRemote(overrides: ConstructorParameters<typeof ClaudeCodeRemoteSessions>[0] = {}) {
  const mirrored: Array<{ from: string; to: string }> = []
  const moved: unknown[] = []
  const describe = (side: { place: { name: string } | null; folder: string }): string => `${side.place?.name ?? 'here'}:${side.folder}`
  const sessions = new ClaudeCodeRemoteSessions({
    listHosts: () => [{ name: 'mini', target: 'dev@mini.local', machineId: `m_${'d'.repeat(32)}` }],
    prepareHost: async () => ({ home: '/Users/dev', arch: 'arm64', installed: false }),
    resolveAuth: async () => ({ env: { CLAUDE_CODE_OAUTH_TOKEN: 'tok' }, source: 'stored-token' }),
    hostSignedIn: async () => false,
    mirrorFolder: async (from, to) => { mirrored.push({ from: describe(from), to: describe(to) }) },
    copyTranscript: async (...args) => { moved.push(args) },
    folderExists: async (_place, folder) => folder === '/Users/dev/app',
    pinnedPlan: () => ({ agentId: 'claude-code', label: 'Claude Code', version: '0.3.312', executable: 'package/claude', downloads: {} }),
    connectionFor: () => ({ program: 'ssh', args: ['-T', 'dev@mini.local'] }),
    attachmentRoot: () => '/Users/me/Library/Radius/chat-attachments',
    memoryRoot: async () => '/Users/me/code/app',
    attachmentNames: async () => [],
    // Only these exist as attachment folders on "this Mac".
    isLocalFolder: (folder) => ['att-1', 'att-2'].some((name) => folder === `/Users/me/Library/Radius/chat-attachments/${name}`),
    ...overrides,
  })
  return { sessions, mirrored, moved }
}

test('starting on another Mac: pinned runtime, sign-in, skills and memory copied, folders mapped', async () => {
  const { sessions, mirrored } = fakeRemote()
  const { remote, state } = await sessions.prepareSpawn({
    location: { host: 'mini', cwd: '/Users/dev/app' },
    localCwd: '/Users/me/code/app/.claude/worktrees/x',
    sessionEnv: {},
    claudeHome: '/Users/me/.claude',
    options: { plugins: [{ type: 'local', path: '/Users/me/.radius/skills/review' }] },
  })
  assert.deepEqual(remote.connection, { program: 'ssh', args: ['-T', 'dev@mini.local'] })
  assert.equal(remote.cwd, '/Users/dev/app')
  assert.deepEqual(remote.pinned, { version: '0.3.312', executable: 'package/claude' })
  assert.deepEqual(remote.env, { CLAUDE_CODE_OAUTH_TOKEN: 'tok' })
  // The saved identity goes to the launcher, which refuses to start on any other Mac.
  assert.equal(remote.machineId, `m_${'d'.repeat(32)}`)
  // Memory is keyed by the repository's main folder, not the worktree the chat sits in.
  assert.deepEqual(state.memory, {
    local: '/Users/me/.claude/projects/-Users-me-code-app/memory',
    remote: '/Users/dev/.radius/remote-claude/memory/-Users-me-code-app',
  })
  assert.deepEqual(remote.settings, { autoMemoryDirectory: '/Users/dev/.radius/remote-claude/memory/-Users-me-code-app' })
  const plugin = remote.folders?.find((folder) => folder.local === '/Users/me/.radius/skills/review')
  assert.match(plugin?.remote ?? '', /^\/Users\/dev\/\.radius\/remote-claude\/plugins\/review-[0-9a-f]{10}$/)
  assert.deepEqual(mirrored.map((entry) => entry.from).sort(), [
    'here:/Users/me/.claude/projects/-Users-me-code-app/memory',
    'here:/Users/me/.radius/skills/review',
  ])
  assert.ok(mirrored.every((entry) => entry.to.startsWith('mini:/Users/dev/.radius/remote-claude/')))
})

test('a turn that names attached files copies those folders over and points the text at the copies', async () => {
  const { sessions, mirrored } = fakeRemote()
  const { state } = await sessions.prepareSpawn({
    location: { host: 'mini', cwd: '/Users/dev/app' }, localCwd: '/Users/me/code/app', sessionEnv: {}, claudeHome: '/Users/me/.claude', options: {},
  })
  mirrored.length = 0
  const root = '/Users/me/Library/Radius/chat-attachments'
  const text = `Look at these.\n<attached-files>\n${root}/att-1/report.pdf\n${root}/att-2/data.csv\n${root}/att-1/notes.txt\n</attached-files>`
  const rewritten = await sessions.prepareTurnText(text, state)
  assert.ok(!rewritten.includes(root))
  assert.ok(rewritten.includes('/Users/dev/.radius/remote-claude/attachments/att-1/report.pdf'))
  assert.deepEqual(mirrored.map((entry) => `${entry.from} -> ${entry.to}`).sort(), [
    `here:${root}/att-1 -> mini:/Users/dev/.radius/remote-claude/attachments/att-1`,
    `here:${root}/att-2 -> mini:/Users/dev/.radius/remote-claude/attachments/att-2`,
  ])
  // Text without attachments is left alone and nothing is copied.
  mirrored.length = 0
  assert.equal(await sessions.prepareTurnText('no files here', state), 'no files here')
  assert.equal(mirrored.length, 0)
})

test('a skill picked for the conversation is copied with its nearby files, and text naming it points at the copy', async () => {
  const { sessions, mirrored } = fakeRemote()
  const skill = '/Users/me/.radius/skills/release-notes'
  const { remote, state } = await sessions.prepareSpawn({
    location: { host: 'mini', cwd: '/Users/dev/app' }, localCwd: '/Users/me/code/app', sessionEnv: {}, claudeHome: '/Users/me/.claude',
    options: { plugins: [{ type: 'local', path: '/Users/me/.radius/skills/review' }] },
    skillFolders: [skill, '/Users/me/.radius/skills/review'],
  })
  const copy = state.named.find((folder) => folder.local === skill)?.remote ?? ''
  assert.match(copy, /^\/Users\/dev\/\.radius\/remote-claude\/skills\/release-notes-[0-9a-f]{10}$/)
  assert.ok(mirrored.some((entry) => entry.from === `here:${skill}` && entry.to === `mini:${copy}`))
  // A folder that is already going over as a plugin is not copied a second time as a skill.
  assert.equal(state.named.length, 1)
  // The launcher is told where the folder is, so the session may read it there.
  assert.ok(remote.folders?.some((folder) => folder.local === skill && folder.remote === copy))
  const text = `Use the skill.\nSource: ${skill}/SKILL.md\nRun ${skill}/scripts/collect.sh first.`
  assert.equal(
    await sessions.prepareTurnText(text, state),
    `Use the skill.\nSource: ${copy}/SKILL.md\nRun ${copy}/scripts/collect.sh first.`,
  )
})

test('text cannot make Radius copy anything but a real attachment folder', async () => {
  const { sessions, mirrored } = fakeRemote()
  const { state } = await sessions.prepareSpawn({
    location: { host: 'mini', cwd: '/Users/dev/app' }, localCwd: '/Users/me/code/app', sessionEnv: {}, claudeHome: '/Users/me/.claude', options: {},
  })
  mirrored.length = 0
  const root = '/Users/me/Library/Radius/chat-attachments'
  // A parent folder, a hidden folder, a folder that is not there, and one real attachment.
  const text = [`${root}/../Cookies`, `${root}/..`, `${root}/.ssh/id`, `${root}/not-an-attachment/x`, `${root}/att-1/ok.txt`].join('\n')
  await sessions.prepareTurnText(text, state)
  assert.deepEqual(mirrored.map((entry) => entry.from), [`here:${root}/att-1`])
})

test('a move takes the transcript and the files attached earlier, and says where they are now', async () => {
  const root = '/Users/me/Library/Radius/chat-attachments'
  const asked: unknown[] = []
  const { sessions, mirrored, moved } = fakeRemote({
    attachmentNames: async (_id, at, roots) => { asked.push([at.place?.name ?? 'here', roots]); return ['att-1', '..', 'gone'] },
  })
  const id = '11111111-2222-4333-8444-555555555555'
  const out = await sessions.moveSession({ sessionId: id, from: null, to: { host: 'mini', cwd: '/Users/dev/app' }, localCwd: '/Users/me/code/app', claudeHome: '/Users/me/.claude' })
  assert.equal(moved.length, 1)
  // The transcript is searched where the session ran, for this Mac's folder and the copy on the other Mac.
  assert.deepEqual(asked, [['here', [root, '/Users/dev/.radius/remote-claude/attachments']]])
  assert.deepEqual(mirrored.map((entry) => `${entry.from} -> ${entry.to}`), [
    `here:${root}/att-1 -> mini:/Users/dev/.radius/remote-claude/attachments/att-1`,
  ])
  assert.match(out.attachmentNote ?? '', /are in \/Users\/dev\/\.radius\/remote-claude\/attachments here/)
  assert.match(out.attachmentNote ?? '', new RegExp(`name them under ${root.replace(/[.]/gu, '\\.')}`))

  // Coming home copies nothing: the files are this Mac's. The model is told the paths changed back.
  mirrored.length = 0
  const back = await sessions.moveSession({ sessionId: id, from: { host: 'mini', cwd: '/Users/dev/app' }, to: null, localCwd: '/Users/me/code/app', claudeHome: '/Users/me/.claude' })
  assert.equal(mirrored.length, 0)
  assert.match(back.attachmentNote ?? '', new RegExp(`are in ${root.replace(/[.]/gu, '\\.')} here`))

  // No attachments in the conversation: nothing to say.
  const plain = await fakeRemote().sessions.moveSession({ sessionId: id, from: null, to: { host: 'mini', cwd: '/Users/dev/app' }, localCwd: '/x', claudeHome: '/y' })
  assert.equal(plain.attachmentNote, null)
})

test('a destination is checked before anything is stopped, and each problem is a sentence the model can repeat', async () => {
  const { sessions } = fakeRemote({ foldersNear: async () => null })
  const message = async (remote: typeof sessions, cwd: string | null, host = 'mini'): Promise<string> => {
    const resolved = await remote.resolveDestination({ host, cwd }, {})
    return resolved.ok ? '' : resolved.message
  }
  assert.deepEqual(await sessions.resolveDestination({ host: 'mini', cwd: '/Users/dev/app' }, {}), { ok: true, location: { host: 'mini', cwd: '/Users/dev/app' } })
  assert.match(await message(sessions, 'app'), /^"app" is not an absolute path\. Give one, or leave the path out to start in the home folder on mini\.$/)
  assert.equal(await message(sessions, '/Users/dev/nope'), 'There is no folder /Users/dev/nope on mini. The home folder there is /Users/dev. Leave the path out to start in the home folder.')
  assert.match(await message(sessions, '/x', 'studio'), /"studio" is not one of this Mac's other Macs \(mini\)/)
  const signedOut = fakeRemote({ resolveAuth: async () => null }).sessions
  assert.match(await message(signedOut, '/Users/dev/app'), /has no sign-in to use on another Mac/)
  const unreachable = fakeRemote({ prepareHost: async () => { throw new Error('Could not get mini ready for Claude Code 0.3.312: Connection refused') } }).sessions
  assert.match(await message(unreachable, '/Users/dev/app'), /Connection refused/)
})

test('with no sign-in to hand over, a Mac signed in to Claude Code on its own uses that login', async () => {
  const checked: string[] = []
  const { sessions } = fakeRemote({
    resolveAuth: async () => null,
    hostSignedIn: async (host, plan) => { checked.push(`${host.name}@${plan.version}`); return true },
  })
  assert.deepEqual(await sessions.resolveDestination({ host: 'mini', cwd: '/Users/dev/app' }, {}), { ok: true, location: { host: 'mini', cwd: '/Users/dev/app' } })
  const { remote } = await sessions.prepareSpawn({
    location: { host: 'mini', cwd: '/Users/dev/app' },
    localCwd: '/Users/me/code/app',
    sessionEnv: {},
    claudeHome: '/Users/me/.claude',
    options: {},
  })
  // Nothing is handed over: Claude Code there signs itself in.
  assert.deepEqual(remote.env, {})
  assert.deepEqual(checked, ['mini@0.3.312', 'mini@0.3.312'])

  // A sign-in from here still wins, and the other Mac is not asked.
  checked.length = 0
  const handed = fakeRemote({ hostSignedIn: async () => { checked.push('asked'); return true } }).sessions
  const started = await handed.prepareSpawn({ location: { host: 'mini', cwd: '/Users/dev/app' }, localCwd: '/Users/me/code/app', sessionEnv: {}, claudeHome: '/Users/me/.claude', options: {} })
  assert.deepEqual(started.remote.env, { CLAUDE_CODE_OAUTH_TOKEN: 'tok' })
  assert.deepEqual(checked, [])
})

test('no folder means the home folder on that Mac, and ~ is a folder in it', async () => {
  const asked: string[] = []
  const { sessions } = fakeRemote({ folderExists: async (_place, folder) => { asked.push(folder); return true } })
  const at = async (cwd: string | null): Promise<string> => {
    const resolved = await sessions.resolveDestination({ host: 'mini', cwd }, {})
    return resolved.ok ? resolved.location.cwd : resolved.message
  }
  // The laptop's own paths are not guessed at: the other Mac says where its home is.
  assert.equal(await at(null), '/Users/dev')
  assert.equal(await at('  '), '/Users/dev')
  assert.equal(await at('~'), '/Users/dev')
  assert.equal(await at('~/code/app/'), '/Users/dev/code/app')
  assert.equal(await at('/Users/dev/app/'), '/Users/dev/app')
  assert.deepEqual(asked, ['/Users/dev', '/Users/dev', '/Users/dev', '/Users/dev/code/app', '/Users/dev/app'])
})

test('a folder that is not there is answered with what is, so the next try is not a guess', async () => {
  const looked: Array<{ folder: string; home: string }> = []
  const inHome = fakeRemote({
    foldersNear: async (_place, folder, home) => { looked.push({ folder, home }); return { folder: '/Users/dev', names: ['Desktop', 'code'] } },
  }).sessions
  const refusal = async (remote: typeof inHome, cwd: string): Promise<string> => {
    const resolved = await remote.resolveDestination({ host: 'mini', cwd }, {})
    return resolved.ok ? '' : resolved.message
  }
  // The laptop's home folder, tried on a Mac where the account has another name.
  assert.equal(
    await refusal(inHome, '/Users/me'),
    'There is no folder /Users/me on mini. The home folder there is /Users/dev; it has these folders: Desktop, code. Leave the path out to start in the home folder.',
  )
  assert.deepEqual(looked, [{ folder: '/Users/me', home: '/Users/dev' }])

  const deeper = fakeRemote({ foldersNear: async () => ({ folder: '/Users/dev/code', names: ['app-2'] }) }).sessions
  assert.equal(
    await refusal(deeper, '/Users/dev/code/nope'),
    'There is no folder /Users/dev/code/nope on mini. The closest folder that exists is /Users/dev/code; it has these folders: app-2. The home folder there is /Users/dev. Leave the path out to start in the home folder.',
  )
  const empty = fakeRemote({ foldersNear: async () => ({ folder: '/Users/dev', names: [] }) }).sessions
  assert.match(await refusal(empty, '/Users/dev/nope'), /The home folder there is \/Users\/dev; it has no folders in it\./)
  // Looking around is a courtesy: when it fails, the refusal still names the home folder.
  const blind = fakeRemote({ foldersNear: async () => { throw new Error('ssh: timed out') } }).sessions
  assert.equal(await refusal(blind, '/Users/dev/nope'), 'There is no folder /Users/dev/nope on mini. The home folder there is /Users/dev. Leave the path out to start in the home folder.')
})

test('the tool tells the model which machines exist, whose account each has, and where the session is now', () => {
  const description = switchWorkspaceDescription([{ name: 'mini', target: 't', user: 'devrunner' }, { name: 'studio', target: 't2' }], { host: 'mini', cwd: '/x' })
  assert.match(description, /Machines: "local" \(the Mac Radius runs on\), "mini" \(account devrunner\), "studio"\./)
  assert.match(description, /This session is now on: mini, in \/x\./)
  assert.match(description, /leave `path` out: the session starts in that Mac's home folder/)
  assert.match(switchWorkspaceDescription([], null), /This session is now on: local\./)
})

test('hosts from the ssh config are listed apart from added Macs, with account and address, and the first move adds one', () => {
  const description = switchWorkspaceDescription([
    { name: 'mini', target: 'mini', user: 'devrunner', hostname: 'workstation-mini.local', machineId: 'm_1' },
    { name: 'workstation-default', target: 'workstation-default', user: 'runner', hostname: '192.0.2.10', fromSshConfig: true },
  ], null)
  assert.match(description, /Machines: "local" \(the Mac Radius runs on\), "mini" \(account devrunner, at workstation-mini\.local\)\./)
  assert.match(description, /Also in the person's ssh config, not added yet \(personal SSH hosts, not Radius Cloud Macs — the first move adds one; it needs ssh key login, nothing installed there\): "workstation-default" \(account runner, at 192\.0\.2\.10\)\./)
  assert.doesNotMatch(switchWorkspaceDescription([{ name: 'mini', target: 'mini' }], null), /ssh config/)
})

test('the Claude Code move tool is never deferred behind tool search', async () => {
  const server = await createClaudeCodeWorkspaceMcpServer({ hosts: [], current: null, requestMove: async () => ({ ok: true, message: '' }) })
  const registered = (server.instance as unknown as { _registeredTools: Record<string, { _meta?: Record<string, unknown> }> })._registeredTools
  assert.equal(registered.switch_workspace?._meta?.['anthropic/alwaysLoad'], true)
})

test('Cloud Mac aliases, system instructions, packaged defaults, and tool descriptions frame Radius Cloud Macs clearly', () => {
  assert.deepEqual(parseCloudMacAlias('Cloud Mac'), { createNew: false })
  assert.deepEqual(parseCloudMacAlias('cloud-mac'), { createNew: false })
  assert.deepEqual(parseCloudMacAlias('cloud'), { createNew: false })
  assert.deepEqual(parseCloudMacAlias('New Cloud Mac'), { createNew: true })
  assert.deepEqual(parseCloudMacAlias('new-cloud-mac'), { createNew: true })
  assert.equal(parseCloudMacAlias('mini'), null)
  assert.equal(parseCloudMacAlias('Cloud Mac (ab12)'), null)

  // OSS builds default Radius Cloud Macs off on every channel unless explicitly enabled.
  assert.equal(cloudAgentsBaseUrl({}, { isPackaged: true, releaseChannel: 'nightly' }), null)
  assert.equal(cloudAgentsBaseUrl({}, { isPackaged: true, releaseChannel: 'stable' }), null)
  assert.equal(cloudAgentsBaseUrl({}, { isPackaged: true }), null)
  assert.equal(cloudAgentsBaseUrl({ RADIUS_CLOUD_AGENTS_ENABLED: '0' }, { isPackaged: true, releaseChannel: 'nightly' }), null)
  assert.equal(cloudAgentsBaseUrl({}, { isPackaged: false, releaseChannel: 'nightly' }), null)
  assert.equal(cloudAgentsBaseUrl({ RADIUS_CLOUD_AGENTS_ENABLED: '1' }, { isPackaged: false }), DEFAULT_CLOUD_AGENTS_URL)
  assert.equal(cloudAgentsBaseUrl({ RADIUS_CLOUD_AGENTS_URL: 'https://cloud-agents-stg.example.com/' }, { isPackaged: false }), 'https://cloud-agents-stg.example.com')

  // System prompt clearly distinguishes Radius Cloud Macs from personal SSH aliases and bans calling them "xnu".
  const prompt = otherMacsInstruction('mcp__radius_workspace__switch_workspace')
  assert.match(prompt, /Radius Cloud Macs \(Radius's managed, on-demand cloud macOS infrastructure\)/)
  assert.match(prompt, /Never refer to Radius Cloud Macs as "xnu" or "xnulinux"/)
  assert.match(prompt, /call that tool directly with "Cloud Mac"/)
  assert.match(prompt, /tell them Radius Cloud Macs are not enabled in this session/)
  // Setting a Mac up is discoverable from the CLI, while the work itself still moves with the tool.
  assert.match(prompt, /radius machine targets --json/)
  assert.doesNotMatch(prompt, /`radius machine`:/)

  // No existing Cloud Macs yet: advertises "Cloud Mac" as created on demand.
  const emptyCloud = switchWorkspaceDescription([], null, { cloudMacsEnabled: true })
  assert.match(emptyCloud, /"Cloud Mac" \(Radius Cloud Mac, spins up a new managed Cloud Mac on demand\)/)

  // Existing stopped Cloud Mac: notes it wakes on move and advertises "New Cloud Mac".
  const existingCloud = switchWorkspaceDescription(
    [{ name: 'Cloud Mac (ab12)', target: 'cloud:vm_0123456789abcdef01234567', cloudVmId: 'vm_0123456789abcdef01234567', cloudVmState: 'stopped' }],
    null,
    { cloudMacsEnabled: true },
  )
  assert.match(existingCloud, /"Cloud Mac \(ab12\)" \(Radius Cloud Mac, stopped, wakes on move\)/)
  assert.match(existingCloud, /Pass "Cloud Mac" to reuse or wake an existing Radius Cloud Mac, or "New Cloud Mac" to spin up a fresh Radius Cloud Mac on demand\./)
})

test('switch_workspace spins up, wakes, or creates a fresh Cloud Mac on demand without local provider auth', { skip: process.platform !== 'darwin' }, async () => {
  const calls: EnsureCloudHostOptions[] = []
  const createdHost: RemoteHost = {
    name: 'Cloud Mac (ab12)',
    target: 'cloud:vm_0123456789abcdef01234567',
    cloudVmId: 'vm_0123456789abcdef01234567',
    cloudVmState: 'running',
  }
  const secondHost: RemoteHost = {
    name: 'Cloud Mac 2 (cd34)',
    target: 'cloud:vm_abcdef0123456789abcdef01',
    cloudVmId: 'vm_abcdef0123456789abcdef01',
    cloudVmState: 'running',
  }
  let hosts: RemoteHost[] = []
  const sessions = new ClaudeCodeRemoteSessions({
    listHosts: () => hosts,
    cloudMacsEnabled: () => true,
    ensureCloudHost: async (options = {}) => {
      calls.push(options)
      if (options.createNew) {
        hosts = [...hosts, secondHost]
        return secondHost
      }
      if (options.vmId) {
        return { ...createdHost, cloudVmState: 'running' }
      }
      hosts = [createdHost]
      return createdHost
    },
    prepareHost: async () => ({ home: '/Users/xnu', arch: 'arm64', installed: false }),
    folderExists: async (_place, folder) => folder === '/Users/xnu',
    // Local auth is unavailable — Cloud Macs use the VM-side Egress Gateway instead.
    resolveAuth: async () => null,
  })

  // 1. Zero Cloud Macs exist: "Cloud Mac" spins one up on demand.
  assert.deepEqual(
    await sessions.resolveDestination({ host: 'Cloud Mac', cwd: null }, {}),
    { ok: true, location: { host: 'Cloud Mac (ab12)', cwd: '/Users/xnu' } },
  )
  assert.equal(calls[0]?.createNew, false)

  // 2. Existing Cloud Mac by explicit name: ensures/wakes that specific vmId.
  hosts = [{ ...createdHost, cloudVmState: 'stopped' }]
  assert.deepEqual(
    await sessions.resolveDestination({ host: 'Cloud Mac (ab12)', cwd: null }, {}),
    { ok: true, location: { host: 'Cloud Mac (ab12)', cwd: '/Users/xnu' } },
  )
  assert.equal(calls[1]?.vmId, 'vm_0123456789abcdef01234567')

  // 3. Explicit "New Cloud Mac": creates a fresh VM even when one already exists.
  assert.deepEqual(
    await sessions.resolveDestination({ host: 'New Cloud Mac', cwd: null }, {}),
    { ok: true, location: { host: 'Cloud Mac 2 (cd34)', cwd: '/Users/xnu' } },
  )
  assert.equal(calls[2]?.createNew, true)

  // 4. Disabled Cloud Macs refuse "New Cloud Mac" cleanly.
  const disabled = new ClaudeCodeRemoteSessions({
    listHosts: () => [],
    cloudMacsEnabled: () => false,
  })
  const denied = await disabled.resolveDestination({ host: 'New Cloud Mac', cwd: null }, {})
  assert.equal(denied.ok, false)
  if (!denied.ok) assert.match(denied.message, /Cloud Macs are not enabled/)
})

