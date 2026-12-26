import assert from 'node:assert/strict'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  parseAgentTargets,
  removeAgents,
  resolveRadiusCommand,
  setupAgents,
  type SetupEnvironment,
} from '../src/agent-setup.js'
import { radiusAgentSkill } from '../src/agent-skill.js'

const COMMAND = '/Applications/Radius.app/Contents/Resources/cli/radius'

function environment(options: { claude?: boolean } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'radius-setup-'))
  const claudeCalls: string[][] = []
  const servers = new Map<string, string>()
  const env: SetupEnvironment = {
    home,
    command: COMMAND,
    runClaude: async (args) => {
      claudeCalls.push(args)
      if (!options.claude) throw new Error('claude: command not found')
      if (args[0] === '--version') return { stdout: '2.0.0' }
      if (args[0] === 'mcp' && args[1] === 'get') {
        const entry = servers.get(args[2])
        if (!entry) throw new Error('not found')
        return { stdout: entry }
      }
      if (args[0] === 'mcp' && args[1] === 'add') {
        servers.set(args[4], `${args[4]}:\n  Command: ${args.slice(6).join(' ')}`)
        return { stdout: '' }
      }
      if (args[0] === 'mcp' && args[1] === 'remove') servers.delete(args[4])
      return { stdout: '' }
    },
  }
  return { env, home, claudeCalls, servers }
}

test('the command to register is the app launcher beside radius-node, or the npm script', () => {
  assert.equal(resolveRadiusCommand('/Applications/Radius.app/Contents/Resources/cli/radius-node', 'app'), COMMAND)
  assert.equal(resolveRadiusCommand('/usr/local/lib/node_modules/x/dist/radius', 'npm'), '/usr/local/lib/node_modules/x/dist/radius')
})

test('targets default to every client and reject unknown names', () => {
  assert.deepEqual(parseAgentTargets([]), ['claude', 'codex', 'cursor'])
  assert.deepEqual(parseAgentTargets(['codex', 'codex']), ['codex'])
  assert.throws(() => parseAgentTargets(['vim']), /Unknown setup target: vim/)
})

test('setup installs the skill, the Claude link and every MCP registration, and is idempotent', async () => {
  const { env, home, servers } = environment({ claude: true })
  mkdirSync(join(home, '.codex'))
  writeFileSync(join(home, '.codex', 'config.toml'), 'model = "gpt"\n')
  mkdirSync(join(home, '.cursor'))
  writeFileSync(join(home, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } } }))

  const first = await setupAgents(env, parseAgentTargets([]))
  assert.ok(first.every((step) => step.status === 'done'), JSON.stringify(first, null, 2))

  const skill = join(home, '.agents', 'skills', 'radius-browser', 'SKILL.md')
  assert.equal(readFileSync(skill, 'utf8'), radiusAgentSkill())
  const link = join(home, '.claude', 'skills', 'radius-browser')
  assert.ok(lstatSync(link).isSymbolicLink())
  assert.equal(readlinkSync(link), join(home, '.agents', 'skills', 'radius-browser'))
  assert.equal(readFileSync(join(home, '.cursor', 'skills', 'radius-browser', 'SKILL.md'), 'utf8'), radiusAgentSkill())
  assert.match(servers.get('radius') ?? '', new RegExp(`${COMMAND} mcp`))

  const codex = readFileSync(join(home, '.codex', 'config.toml'), 'utf8')
  assert.match(codex, /^model = "gpt"\n\n# >>> radius setup/)
  assert.match(codex, /\[mcp_servers\.radius\]\ncommand = "\/Applications\/Radius\.app\/Contents\/Resources\/cli\/radius"\nargs = \["mcp"\]\ntool_timeout_sec = 900\n/)
  const cursor = JSON.parse(readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8'))
  assert.deepEqual(cursor.mcpServers, { other: { command: 'x' }, radius: { command: COMMAND, args: ['mcp'] } })

  const second = await setupAgents(env, parseAgentTargets([]))
  assert.ok(second.every((step) => step.status === 'unchanged'), JSON.stringify(second, null, 2))
  assert.equal(readFileSync(join(home, '.codex', 'config.toml'), 'utf8'), codex)
})

test('setup leaves edited and hand-written entries alone', async () => {
  const { env, home } = environment()
  await setupAgents(env, ['codex'])
  const skill = join(home, '.agents', 'skills', 'radius-browser', 'SKILL.md')
  writeFileSync(skill, `${radiusAgentSkill()}\nmy notes\n`)
  mkdirSync(join(home, '.codex'))
  writeFileSync(join(home, '.codex', 'config.toml'), '[mcp_servers.radius]\ncommand = "/mine"\n')

  const steps = await setupAgents(env, ['codex'])
  assert.deepEqual(steps.map((step) => step.status), ['skipped', 'skipped'])
  assert.match(readFileSync(skill, 'utf8'), /my notes/)
  assert.equal(readFileSync(join(home, '.codex', 'config.toml'), 'utf8'), '[mcp_servers.radius]\ncommand = "/mine"\n')

  const removed = await removeAgents(env, parseAgentTargets([]))
  assert.ok(existsSync(skill), 'an edited skill survives remove')
  assert.ok(removed.some((step) => step.status === 'skipped'))
})

test('missing clients are skipped, not created', async () => {
  const { env, home } = environment()
  const steps = await setupAgents(env, parseAgentTargets([]))
  assert.equal(steps[0].status, 'done')
  assert.ok(steps.slice(1).filter((step) => step.detail.startsWith('MCP')).every((step) => step.status === 'skipped'))
  assert.equal(existsSync(join(home, '.claude')), false)
  assert.equal(existsSync(join(home, '.codex')), false)
  assert.equal(existsSync(join(home, '.cursor')), false)
})

test('remove takes out exactly what setup put in', async () => {
  const { env, home, servers } = environment({ claude: true })
  mkdirSync(join(home, '.codex'))
  writeFileSync(join(home, '.codex', 'config.toml'), 'model = "gpt"\n\n[profiles.x]\nmodel = "y"\n')
  mkdirSync(join(home, '.cursor'))
  const originalCodex = readFileSync(join(home, '.codex', 'config.toml'), 'utf8')

  await setupAgents(env, parseAgentTargets([]))
  const removed = await removeAgents(env, parseAgentTargets([]))
  assert.ok(removed.every((step) => step.status === 'done'), JSON.stringify(removed, null, 2))

  assert.equal(readFileSync(join(home, '.codex', 'config.toml'), 'utf8'), originalCodex)
  assert.deepEqual(JSON.parse(readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8')).mcpServers, {})
  assert.equal(existsSync(join(home, '.agents', 'skills', 'radius-browser')), false)
  assert.equal(existsSync(join(home, '.claude', 'skills', 'radius-browser')), false)
  assert.equal(servers.has('radius'), false)
})

test('removing one client keeps the shared skill for the others', async () => {
  const { env, home } = environment()
  mkdirSync(join(home, '.codex'))
  await setupAgents(env, ['codex'])
  await removeAgents(env, ['codex'])
  assert.ok(existsSync(join(home, '.agents', 'skills', 'radius-browser', 'SKILL.md')))
  assert.doesNotMatch(readFileSync(join(home, '.codex', 'config.toml'), 'utf8'), /radius/)
})

test('a hand-made Claude entry and an edited Codex or Cursor entry are never replaced or removed', async () => {
  const { env, home, servers } = environment({ claude: true })
  servers.set('radius', 'radius:\n  Command: /my/own/server')
  mkdirSync(join(home, '.codex'))
  mkdirSync(join(home, '.cursor'))
  await setupAgents(env, ['codex', 'cursor'])
  assert.equal(servers.get('radius'), 'radius:\n  Command: /my/own/server')

  const codexPath = join(home, '.codex', 'config.toml')
  const editedCodex = readFileSync(codexPath, 'utf8').replace('tool_timeout_sec = 900', 'tool_timeout_sec = 60')
  writeFileSync(codexPath, editedCodex)
  const cursorPath = join(home, '.cursor', 'mcp.json')
  const cursor = JSON.parse(readFileSync(cursorPath, 'utf8'))
  cursor.mcpServers.radius.env = { TOKEN: 'mine' }
  writeFileSync(cursorPath, JSON.stringify(cursor))

  const again = await setupAgents({ ...env, command: '/new/place/radius' }, parseAgentTargets([]))
  assert.deepEqual(
    again.filter((step) => step.detail.startsWith('MCP')).map((step) => [step.target, step.status]),
    [['claude', 'skipped'], ['codex', 'skipped'], ['cursor', 'skipped']],
  )
  const removed = await removeAgents(env, parseAgentTargets([]))
  assert.ok(removed.filter((step) => step.detail.startsWith('MCP')).every((step) => step.status === 'skipped'))
  assert.equal(servers.get('radius'), 'radius:\n  Command: /my/own/server')
  assert.equal(readFileSync(codexPath, 'utf8'), editedCodex)
  assert.deepEqual(JSON.parse(readFileSync(cursorPath, 'utf8')).mcpServers.radius.env, { TOKEN: 'mine' })
})

test('an entry setup wrote moves with the app; config files keep their permissions', async () => {
  const { env, home } = environment()
  mkdirSync(join(home, '.codex'))
  const codexPath = join(home, '.codex', 'config.toml')
  writeFileSync(codexPath, 'model = "gpt"\n', { mode: 0o600 })
  chmodSync(codexPath, 0o600)
  mkdirSync(join(home, '.cursor'))
  await setupAgents(env, ['codex', 'cursor'])
  const moved = await setupAgents({ ...env, command: '/new/place/radius' }, ['codex', 'cursor'])
  assert.deepEqual(moved.filter((step) => step.detail.startsWith('MCP')).map((step) => step.status), ['done', 'done'])
  assert.match(readFileSync(codexPath, 'utf8'), /command = "\/new\/place\/radius"/)
  assert.equal(statSync(codexPath).mode & 0o777, 0o600)
  assert.equal(statSync(join(home, '.cursor', 'mcp.json')).mode & 0o777, 0o600)
})

test('remove deletes only the skill files setup wrote', async () => {
  const { env, home } = environment()
  await setupAgents(env, [])
  const directory = join(home, '.agents', 'skills', 'radius-browser')
  writeFileSync(join(directory, 'notes.md'), 'mine')
  const removed = await removeAgents(env, parseAgentTargets([]))
  assert.ok(removed.some((step) => /kept the other files/.test(step.detail)), JSON.stringify(removed, null, 2))
  assert.equal(existsSync(join(directory, 'SKILL.md')), false)
  assert.equal(readFileSync(join(directory, 'notes.md'), 'utf8'), 'mine')
})

test('writeAtomic updates symlinked config targets and preserves the links', async () => {
  const { env, home } = environment()
  const dotfiles = join(home, 'dotfiles')
  mkdirSync(join(dotfiles, 'codex'), { recursive: true })
  const codexTarget = join(dotfiles, 'codex', 'config.toml')
  writeFileSync(codexTarget, 'model = "gpt"\n')
  chmodSync(codexTarget, 0o640)
  mkdirSync(join(home, '.codex'))
  const codexPath = join(home, '.codex', 'config.toml')
  symlinkSync(codexTarget, codexPath)

  const cursorTarget = join(dotfiles, 'cursor', 'mcp.json')
  mkdirSync(join(home, '.cursor'))
  const cursorPath = join(home, '.cursor', 'mcp.json')
  symlinkSync(cursorTarget, cursorPath)

  const added = await setupAgents(env, ['codex', 'cursor'])
  assert.deepEqual(added.filter((step) => step.detail.startsWith('MCP')).map((step) => step.status), ['done', 'done'])
  assert.equal(lstatSync(codexPath).isSymbolicLink(), true)
  assert.equal(lstatSync(cursorPath).isSymbolicLink(), true)
  assert.equal(readlinkSync(codexPath), codexTarget)
  assert.equal(readlinkSync(cursorPath), cursorTarget)
  assert.match(readFileSync(codexTarget, 'utf8'), /\[mcp_servers\.radius\]/)
  assert.match(readFileSync(codexPath, 'utf8'), /\[mcp_servers\.radius\]/)
  assert.equal(statSync(codexTarget).mode & 0o777, 0o640)
  assert.deepEqual(JSON.parse(readFileSync(cursorTarget, 'utf8')).mcpServers.radius, {
    command: COMMAND,
    args: ['mcp'],
  })

  const removed = await removeAgents(env, ['codex', 'cursor'])
  assert.deepEqual(removed.filter((step) => step.detail.startsWith('MCP')).map((step) => step.status), ['done', 'done'])
  assert.equal(lstatSync(codexPath).isSymbolicLink(), true)
  assert.equal(lstatSync(cursorPath).isSymbolicLink(), true)
  assert.equal(readFileSync(codexTarget, 'utf8'), 'model = "gpt"\n')
  assert.deepEqual(JSON.parse(readFileSync(cursorTarget, 'utf8')).mcpServers, {})
})
