import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmdirSync, rmSync, statSync,
  symlinkSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { RADIUS_AGENT_SKILL_NAME, radiusAgentSkill } from './agent-skill.js'

/**
 * `radius setup` / `radius remove`: install what lets agents outside Radius
 * use its browser. The skill goes to ~/.agents/skills (Codex and other agents
 * read it), linked from ~/.claude/skills and copied to ~/.cursor/skills; the
 * `radius mcp` server is registered with each client. What setup wrote is
 * recorded (a hash beside each skill copy, the exact client entries in
 * ~/.radius/agent-setup.json), and nothing that differs from that record, or
 * that setup did not write, is overwritten or removed.
 */

export type AgentTarget = 'claude' | 'codex' | 'cursor'
export const AGENT_TARGETS: readonly AgentTarget[] = ['claude', 'codex', 'cursor']

export const MCP_SERVER_NAME = 'radius'
const SEED_HASH_FILE = '.radius-seed-hash'
const CODEX_BEGIN = '# >>> radius setup: Radius browser tools (remove with `radius remove codex`)'
const CODEX_END = '# <<< radius setup'
const MCP_TOOL_TIMEOUT_SEC = 900

export type SetupStep = { target: AgentTarget | 'skill' | 'access'; status: 'done' | 'unchanged' | 'skipped'; detail: string }

export type SetupEnvironment = {
  home: string
  /** Absolute path of the command clients start as `<command> mcp`. */
  command: string
  /** Runs `claude …`; rejects when Claude Code is not installed. */
  runClaude: (args: string[]) => Promise<{ stdout: string }>
}

const execFileAsync = promisify(execFile)

export function defaultSetupEnvironment(command: string): SetupEnvironment {
  return {
    home: process.env.RADIUS_SETUP_HOME?.trim() || homedir(),
    command,
    runClaude: async (args) => {
      const { stdout } = await execFileAsync('claude', args, { timeout: 30_000 })
      return { stdout: String(stdout) }
    },
  }
}

/** The command a client should start. The app's launcher next to radius-node, else this script. */
export function resolveRadiusCommand(argv1: string | undefined, distribution: 'app' | 'npm'): string {
  const script = resolve(argv1 ?? 'radius')
  if (distribution === 'app' && script.endsWith('/radius-node')) return join(dirname(script), 'radius')
  return script
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/**
 * Follow symlinks to the file a write should replace. Renaming onto the link
 * itself would replace the user's dotfiles symlink with a regular file, so the
 * atomic write targets the linked file instead. Dangling links resolve to the
 * path they point at, creating the link's destination on first use.
 */
function resolveWriteTarget(path: string): string {
  let target = path
  for (let depth = 0; depth < 40; depth += 1) {
    let stat: ReturnType<typeof lstatSync>
    try {
      stat = lstatSync(target)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return target
      throw error
    }
    if (!stat.isSymbolicLink()) return target
    target = resolve(dirname(target), readlinkSync(target))
  }
  throw new Error(`Too many symbolic links while resolving ${path}`)
}

/**
 * Replace a file in one step. An existing file keeps its permissions; a new
 * one gets `newMode`. Symlinked files are updated through the link so the
 * link survives. Client configs default to 0600: they can hold other servers'
 * credentials.
 */
function writeAtomic(path: string, text: string, newMode = 0o600): void {
  const target = resolveWriteTarget(path)
  mkdirSync(dirname(target), { recursive: true })
  let mode = newMode
  try { mode = statSync(target).mode & 0o777 } catch { /* new file */ }
  const temporary = `${target}.radius-${process.pid}.tmp`
  try {
    writeFileSync(temporary, text, { mode })
    chmodSync(temporary, mode)
    renameSync(temporary, target)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

/** What setup last wrote into each client's config, so it only ever changes its own entries. */
type SetupRecord = {
  claude?: { fingerprint: string }
  codex?: { block: string }
  cursor?: { entry: string }
}

function setupRecordPath(home: string): string {
  return join(home, '.radius', 'agent-setup.json')
}

function readSetupRecord(home: string): SetupRecord {
  try {
    const parsed = JSON.parse(readFileSync(setupRecordPath(home), 'utf8')) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as SetupRecord : {}
  } catch {
    return {}
  }
}

function updateSetupRecord(home: string, change: (record: SetupRecord) => void): void {
  const record = readSetupRecord(home)
  change(record)
  writeAtomic(setupRecordPath(home), `${JSON.stringify(record, null, 2)}\n`)
}

type SkillCopyState = 'missing' | 'ours' | 'edited' | 'foreign'

function skillCopyState(directory: string): SkillCopyState {
  const skill = join(directory, 'SKILL.md')
  if (!existsSync(skill)) return existsSync(directory) ? 'foreign' : 'missing'
  const seedPath = join(directory, SEED_HASH_FILE)
  if (!existsSync(seedPath)) return 'foreign'
  return readFileSync(seedPath, 'utf8').trim() === sha256(readFileSync(skill, 'utf8')) ? 'ours' : 'edited'
}

function writeSkillCopy(directory: string, label: string): SetupStep {
  const text = radiusAgentSkill()
  const state = skillCopyState(directory)
  if (state === 'foreign') return { target: 'skill', status: 'skipped', detail: `${label}: ${directory} is not Radius's; left as it is` }
  if (state === 'edited') return { target: 'skill', status: 'skipped', detail: `${label}: ${directory}/SKILL.md was edited; left as it is` }
  const skill = join(directory, 'SKILL.md')
  if (state === 'ours' && readFileSync(skill, 'utf8') === text) {
    return { target: 'skill', status: 'unchanged', detail: `${label}: ${skill}` }
  }
  writeAtomic(skill, text, 0o644)
  writeAtomic(join(directory, SEED_HASH_FILE), `${sha256(text)}\n`, 0o644)
  return { target: 'skill', status: 'done', detail: `${label}: wrote ${skill}` }
}

function removeSkillCopy(directory: string, label: string): SetupStep {
  const state = skillCopyState(directory)
  if (state === 'missing') return { target: 'skill', status: 'unchanged', detail: `${label}: not installed` }
  if (state !== 'ours') return { target: 'skill', status: 'skipped', detail: `${label}: ${directory} is not Radius's or was edited; left as it is` }
  // Only the files setup wrote: anything the user added stays, with its folder.
  rmSync(join(directory, 'SKILL.md'), { force: true })
  rmSync(join(directory, SEED_HASH_FILE), { force: true })
  if (readdirSync(directory).length > 0) {
    return { target: 'skill', status: 'done', detail: `${label}: removed SKILL.md; kept the other files in ${directory}` }
  }
  rmdirSync(directory)
  return { target: 'skill', status: 'done', detail: `${label}: removed ${directory}` }
}

function agentsSkillDir(home: string): string {
  return join(home, '.agents', 'skills', RADIUS_AGENT_SKILL_NAME)
}

function linkClaudeSkill(home: string): SetupStep {
  const link = join(home, '.claude', 'skills', RADIUS_AGENT_SKILL_NAME)
  const target = agentsSkillDir(home)
  let stat: ReturnType<typeof lstatSync> | null = null
  try { stat = lstatSync(link) } catch { stat = null }
  if (stat?.isSymbolicLink()) {
    const current = resolve(dirname(link), readlinkSync(link))
    if (current === target) return { target: 'claude', status: 'unchanged', detail: `skill: ${link} → ${target}` }
    return { target: 'claude', status: 'skipped', detail: `skill: ${link} points elsewhere; left as it is` }
  }
  if (stat) return writeSkillCopy(link, 'Claude Code skill')
  mkdirSync(dirname(link), { recursive: true })
  symlinkSync(target, link)
  return { target: 'claude', status: 'done', detail: `skill: linked ${link} → ${target}` }
}

function unlinkClaudeSkill(home: string): SetupStep {
  const link = join(home, '.claude', 'skills', RADIUS_AGENT_SKILL_NAME)
  let stat: ReturnType<typeof lstatSync> | null = null
  try { stat = lstatSync(link) } catch { stat = null }
  if (!stat) return { target: 'claude', status: 'unchanged', detail: 'skill: not installed' }
  if (stat.isSymbolicLink()) {
    if (resolve(dirname(link), readlinkSync(link)) !== agentsSkillDir(home)) {
      return { target: 'claude', status: 'skipped', detail: `skill: ${link} points elsewhere; left as it is` }
    }
    rmSync(link, { force: true })
    return { target: 'claude', status: 'done', detail: `skill: removed ${link}` }
  }
  return removeSkillCopy(link, 'Claude Code skill')
}

/**
 * The user-scope entry as `claude mcp get` prints it, without its live status
 * line or the closing hint: what setup compares to know an entry is still the
 * one it added.
 */
function claudeEntryFingerprint(output: string): string {
  const lines = output.split('\n')
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '')
  return sha256(lines.slice(0, end < 0 ? undefined : end).filter((line) => !/^\s*Status:/.test(line)).join('\n').trim())
}

async function readClaudeEntry(environment: SetupEnvironment): Promise<string> {
  try {
    return (await environment.runClaude(['mcp', 'get', MCP_SERVER_NAME])).stdout
  } catch {
    return ''
  }
}

async function registerClaude(environment: SetupEnvironment): Promise<SetupStep> {
  try {
    await environment.runClaude(['--version'])
  } catch {
    return { target: 'claude', status: 'skipped', detail: 'MCP: Claude Code is not installed (no `claude` command)' }
  }
  const existing = await readClaudeEntry(environment)
  if (existing && existing.includes(environment.command) && /\bmcp\b/.test(existing)) {
    return { target: 'claude', status: 'unchanged', detail: `MCP: "${MCP_SERVER_NAME}" already runs ${environment.command} mcp` }
  }
  if (existing) {
    // Replace only the entry setup added, unchanged since; never one made by hand.
    if (readSetupRecord(environment.home).claude?.fingerprint !== claudeEntryFingerprint(existing)) {
      return { target: 'claude', status: 'skipped', detail: `MCP: "${MCP_SERVER_NAME}" was not added by radius setup or was changed; left as it is` }
    }
    await environment.runClaude(['mcp', 'remove', '--scope', 'user', MCP_SERVER_NAME])
  }
  await environment.runClaude(['mcp', 'add', '--scope', 'user', MCP_SERVER_NAME, '--', environment.command, 'mcp'])
  const added = await readClaudeEntry(environment)
  updateSetupRecord(environment.home, (record) => {
    if (added) record.claude = { fingerprint: claudeEntryFingerprint(added) }
    else delete record.claude
  })
  return { target: 'claude', status: 'done', detail: `MCP: added "${MCP_SERVER_NAME}" (user scope) → ${environment.command} mcp` }
}

async function unregisterClaude(environment: SetupEnvironment): Promise<SetupStep> {
  const existing = await readClaudeEntry(environment)
  if (!existing) return { target: 'claude', status: 'unchanged', detail: 'MCP: not registered' }
  if (readSetupRecord(environment.home).claude?.fingerprint !== claudeEntryFingerprint(existing)) {
    return { target: 'claude', status: 'skipped', detail: `MCP: "${MCP_SERVER_NAME}" was not added by radius setup or was changed; left as it is` }
  }
  await environment.runClaude(['mcp', 'remove', '--scope', 'user', MCP_SERVER_NAME])
  updateSetupRecord(environment.home, (record) => { delete record.claude })
  return { target: 'claude', status: 'done', detail: `MCP: removed "${MCP_SERVER_NAME}"` }
}

function codexBlock(command: string): string {
  return [
    CODEX_BEGIN,
    `[mcp_servers.${MCP_SERVER_NAME}]`,
    `command = ${JSON.stringify(command)}`,
    'args = ["mcp"]',
    `tool_timeout_sec = ${MCP_TOOL_TIMEOUT_SEC}`,
    CODEX_END,
  ].join('\n')
}

/** Splits config.toml around Radius's marked block. */
function splitCodexConfig(text: string): { before: string; block: string | null; after: string } {
  const start = text.indexOf(CODEX_BEGIN)
  if (start < 0) return { before: text, block: null, after: '' }
  const endMarker = text.indexOf(CODEX_END, start)
  if (endMarker < 0) return { before: text, block: null, after: '' }
  const end = endMarker + CODEX_END.length
  return { before: text.slice(0, start), block: text.slice(start, end), after: text.slice(end) }
}

const CODEX_SERVER_TABLE = new RegExp(`^\\[mcp_servers\\.(?:${MCP_SERVER_NAME}|"${MCP_SERVER_NAME}")\\]\\s*$`, 'm')

function registerCodex(environment: SetupEnvironment): SetupStep {
  const codexHome = join(environment.home, '.codex')
  if (!existsSync(codexHome)) return { target: 'codex', status: 'skipped', detail: 'MCP: Codex is not set up (no ~/.codex)' }
  const path = join(codexHome, 'config.toml')
  const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
  const { before, block, after } = splitCodexConfig(text)
  const next = codexBlock(environment.command)
  if (block === next) return { target: 'codex', status: 'unchanged', detail: `MCP: ${path} already has [mcp_servers.${MCP_SERVER_NAME}]` }
  if (block && block !== readSetupRecord(environment.home).codex?.block) {
    return { target: 'codex', status: 'skipped', detail: `MCP: the radius setup block in ${path} was edited; left as it is` }
  }
  if (!block && CODEX_SERVER_TABLE.test(text)) {
    return { target: 'codex', status: 'skipped', detail: `MCP: ${path} already defines [mcp_servers.${MCP_SERVER_NAME}] by hand; left as it is` }
  }
  const updated = block
    ? `${before}${next}${after}`
    : `${text}${text && !text.endsWith('\n') ? '\n' : ''}${text ? '\n' : ''}${next}\n`
  writeAtomic(path, updated)
  updateSetupRecord(environment.home, (record) => { record.codex = { block: next } })
  return { target: 'codex', status: 'done', detail: `MCP: added [mcp_servers.${MCP_SERVER_NAME}] to ${path}` }
}

function unregisterCodex(environment: SetupEnvironment): SetupStep {
  const path = join(environment.home, '.codex', 'config.toml')
  if (!existsSync(path)) return { target: 'codex', status: 'unchanged', detail: 'MCP: not registered' }
  const text = readFileSync(path, 'utf8')
  const { before, block, after } = splitCodexConfig(text)
  if (!block) return { target: 'codex', status: 'unchanged', detail: 'MCP: not registered by radius setup' }
  if (block !== readSetupRecord(environment.home).codex?.block) {
    return { target: 'codex', status: 'skipped', detail: `MCP: the radius setup block in ${path} was edited; left as it is` }
  }
  writeAtomic(path, `${before.replace(/\n+$/, '\n')}${after.replace(/^\n+/, '')}`.replace(/^\n+$/, ''))
  updateSetupRecord(environment.home, (record) => { delete record.codex })
  return { target: 'codex', status: 'done', detail: `MCP: removed [mcp_servers.${MCP_SERVER_NAME}] from ${path}` }
}

type CursorConfig = { mcpServers?: Record<string, { command?: string; args?: unknown }> } & Record<string, unknown>

function readCursorConfig(path: string): CursorConfig | null {
  if (!existsSync(path)) return {}
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as CursorConfig : null
  } catch {
    return null
  }
}

function registerCursor(environment: SetupEnvironment): SetupStep {
  const cursorHome = join(environment.home, '.cursor')
  if (!existsSync(cursorHome)) return { target: 'cursor', status: 'skipped', detail: 'MCP: Cursor is not set up (no ~/.cursor)' }
  const path = join(cursorHome, 'mcp.json')
  const config = readCursorConfig(path)
  if (!config) return { target: 'cursor', status: 'skipped', detail: `MCP: ${path} is not valid JSON; left as it is` }
  const servers = { ...(config.mcpServers ?? {}) }
  const existing = servers[MCP_SERVER_NAME]
  const entry = { command: environment.command, args: ['mcp'] }
  if (existing && JSON.stringify(existing) === JSON.stringify(entry)) {
    return { target: 'cursor', status: 'unchanged', detail: `MCP: ${path} already has "${MCP_SERVER_NAME}"` }
  }
  if (existing && JSON.stringify(existing) !== readSetupRecord(environment.home).cursor?.entry) {
    return { target: 'cursor', status: 'skipped', detail: `MCP: ${path} has a "${MCP_SERVER_NAME}" server radius setup did not write, or one that was changed; left as it is` }
  }
  servers[MCP_SERVER_NAME] = entry
  writeAtomic(path, `${JSON.stringify({ ...config, mcpServers: servers }, null, 2)}\n`)
  updateSetupRecord(environment.home, (record) => { record.cursor = { entry: JSON.stringify(entry) } })
  return { target: 'cursor', status: 'done', detail: `MCP: added "${MCP_SERVER_NAME}" to ${path}` }
}

function unregisterCursor(environment: SetupEnvironment): SetupStep {
  const path = join(environment.home, '.cursor', 'mcp.json')
  const config = readCursorConfig(path)
  const existing = config?.mcpServers?.[MCP_SERVER_NAME]
  if (!config || !existing) return { target: 'cursor', status: 'unchanged', detail: 'MCP: not registered' }
  if (JSON.stringify(existing) !== readSetupRecord(environment.home).cursor?.entry) {
    return { target: 'cursor', status: 'skipped', detail: `MCP: "${MCP_SERVER_NAME}" in ${path} was not written by radius setup or was changed; left as it is` }
  }
  const servers = { ...config.mcpServers }
  delete servers[MCP_SERVER_NAME]
  writeAtomic(path, `${JSON.stringify({ ...config, mcpServers: servers }, null, 2)}\n`)
  updateSetupRecord(environment.home, (record) => { delete record.cursor })
  return { target: 'cursor', status: 'done', detail: `MCP: removed "${MCP_SERVER_NAME}" from ${path}` }
}

export function parseAgentTargets(values: readonly string[]): AgentTarget[] {
  const unknown = values.filter((value) => !(AGENT_TARGETS as readonly string[]).includes(value))
  if (unknown.length > 0) throw new Error(`Unknown setup target: ${unknown.join(', ')} (choose from ${AGENT_TARGETS.join(', ')})`)
  return values.length > 0 ? [...new Set(values)] as AgentTarget[] : [...AGENT_TARGETS]
}

export async function setupAgents(environment: SetupEnvironment, targets: readonly AgentTarget[]): Promise<SetupStep[]> {
  const steps: SetupStep[] = [writeSkillCopy(agentsSkillDir(environment.home), 'Agents skill (~/.agents)')]
  for (const target of targets) {
    if (target === 'claude') {
      const registered = await registerClaude(environment)
      const claudeHome = existsSync(join(environment.home, '.claude'))
      steps.push(registered.status === 'skipped' && !claudeHome
        ? { target: 'claude', status: 'skipped', detail: 'skill: Claude Code is not set up (no ~/.claude)' }
        : linkClaudeSkill(environment.home))
      steps.push(registered)
    } else if (target === 'codex') {
      steps.push(registerCodex(environment))
    } else {
      if (existsSync(join(environment.home, '.cursor'))) {
        steps.push({ ...writeSkillCopy(join(environment.home, '.cursor', 'skills', RADIUS_AGENT_SKILL_NAME), 'Cursor skill'), target: 'cursor' })
      }
      steps.push(registerCursor(environment))
    }
  }
  return steps
}

export async function removeAgents(environment: SetupEnvironment, targets: readonly AgentTarget[]): Promise<SetupStep[]> {
  const steps: SetupStep[] = []
  for (const target of targets) {
    if (target === 'claude') {
      steps.push(unlinkClaudeSkill(environment.home))
      steps.push(await unregisterClaude(environment))
    } else if (target === 'codex') {
      steps.push(unregisterCodex(environment))
    } else {
      steps.push({ ...removeSkillCopy(join(environment.home, '.cursor', 'skills', RADIUS_AGENT_SKILL_NAME), 'Cursor skill'), target: 'cursor' })
      steps.push(unregisterCursor(environment))
    }
  }
  // The shared ~/.agents copy goes only when every client is removed.
  if (AGENT_TARGETS.every((target) => targets.includes(target))) {
    steps.push(removeSkillCopy(agentsSkillDir(environment.home), 'Agents skill (~/.agents)'))
  }
  return steps
}
