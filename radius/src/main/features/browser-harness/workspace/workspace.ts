import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import type { RadiusAgentHostBrowserHarnessContext } from '@shared/agent-runtime/agent-host-contracts'
import { writeUtf8File } from '../../../lib/encoding/safe-utf8.ts'
import {
  getDefaultSkillPaths,
  getSkill,
  onSkillsChanged,
  stripSkillFrontmatter,
} from '../../../lib/skills/skills-service.ts'

import { noteActiveDomainSkillVersion } from '../../../lib/observability/chat-telemetry/domain-skill-versions.ts'

import { BROWSER_HARNESS_EXTENSION_ID } from './browser-harness-ids.ts'

const BROWSER_HARNESS_SYSTEM_SKILL_ID = 'radius-browser-harness'
const BROWSER_HARNESS_SITE_SKILLS = [
  {
    skillId: 'figma',
    label: 'figma.com',
    summary: 'Use for Figma design files, Dev Mode, SVG/code extraction, and design-to-code workflows.',
    matches: (url: URL) => isFigmaHost(url.hostname),
    intentPatterns: [
      /\bfigma(?:\.com)?\b/i,
      /\bdesign[- ]to[- ]code\b/i,
      /\bdesign tokens?\b/i,
      /\bdev mode\b/i,
    ],
  },
  {
    skillId: 'github',
    label: 'github.com',
    summary: 'Use for GitHub repositories, pull requests, issues, Actions, releases, and repo settings.',
    matches: (url: URL) => isGitHubHost(url.hostname),
    intentPatterns: [
      /\bgithub(?:\.com)?\b/i,
      /\bgh\s+(?:pr|issue|repo|run)\b/i,
      /\bgithub actions?\b/i,
      /\bworkflow run\b/i,
      /\bpull request\b/i,
      /\bpr\s*#?\d+\b/i,
    ],
  },
  {
    skillId: 'linear',
    label: 'linear.app',
    summary: 'Use for Linear issues, teams, projects, cycles, triage, assignments, and status updates.',
    matches: (url: URL) => isLinearHost(url.hostname),
    intentPatterns: [
      /\blinear(?:\.app)?\b/i,
      /\b[A-Z][A-Z0-9]+-\d+\b/,
    ],
  },
] as const

const execFileAsync = promisify(execFile)

let browserHarnessAgentPromptCache: string | null = null

onSkillsChanged(() => {
  browserHarnessAgentPromptCache = null
})

export type BrowserHarnessArtifactKind = 'helper' | 'domain' | 'interaction' | 'workflow'

export type BrowserHarnessSaveArtifactInput = {
  kind?: BrowserHarnessArtifactKind
  name?: string
  domain?: string
  content?: string
}

export type BrowserHarnessSavedArtifact = {
  kind: BrowserHarnessArtifactKind
  path: string
  attemptsPath?: string
  detail?: string
}

// Caps keep agent saves from ballooning the injected prompt context (SKILL.md
// travels into every matching turn) and bound the notes fast-state file.
export const BROWSER_HARNESS_SKILL_MAX_BYTES = 64 * 1024
export const BROWSER_HARNESS_HELPER_MAX_BYTES = 128 * 1024
export const BROWSER_HARNESS_NOTES_MAX_BYTES = 256 * 1024

export function getDomainSkillDir(profileRoot: string, domain: string): string {
  return path.join(profileRoot, 'domain-skills', sanitizeHarnessPathSegment(domain, 'current-site'))
}

export function getBrowserHarnessWorkspacesRoot(userDataPath: string): string {
  return path.join(userDataPath, 'extensions', BROWSER_HARNESS_EXTENSION_ID, 'workspaces')
}

export function getBrowserHarnessProfilesRoot(userDataPath: string): string {
  return path.join(userDataPath, 'extensions', BROWSER_HARNESS_EXTENSION_ID, 'profiles')
}

export function getBrowserHarnessWorkspaceKey(
  context: RadiusAgentHostBrowserHarnessContext | undefined,
): string {
  const identity = context?.identity
  const stableParts = [
    identity?.profileId,
    identity?.projectPath,
    identity?.workspaceRootPath,
    identity?.cwdPath,
    identity?.persistenceRootPath,
    identity?.browsingSessionId,
  ].filter((part): part is string => Boolean(part?.trim()))

  const source = stableParts.length > 0
    ? stableParts.join('\n')
    : `tab:${identity?.browserTabId ?? 'default'}`
  return createHash('sha256').update(source).digest('hex').slice(0, 24)
}

export function getBrowserHarnessProfileKey(
  context: RadiusAgentHostBrowserHarnessContext | undefined,
): string {
  const profileId = context?.identity?.profileId?.trim()
  return profileId ? sanitizeHarnessPathSegment(profileId, 'default') : 'default'
}

export function getBrowserHarnessWorkspaceRoot(
  userDataPath: string,
  context: RadiusAgentHostBrowserHarnessContext | undefined,
): string {
  return path.join(getBrowserHarnessWorkspacesRoot(userDataPath), getBrowserHarnessWorkspaceKey(context))
}

export function getBrowserHarnessProfileRoot(
  userDataPath: string,
  context: RadiusAgentHostBrowserHarnessContext | undefined,
): string {
  return path.join(getBrowserHarnessProfilesRoot(userDataPath), getBrowserHarnessProfileKey(context))
}

export function getBrowserHarnessProfileRootForProfileId(
  userDataPath: string,
  profileId: string | null | undefined,
): string {
  const segment = profileId?.trim() ? sanitizeHarnessPathSegment(profileId, 'default') : 'default'
  return path.join(getBrowserHarnessProfilesRoot(userDataPath), segment)
}

/**
 * Storage split: site knowledge (domain skills, helpers) follows the browser
 * profile — the same cookies and sessions apply no matter which project the
 * chat runs from — while task-shaped state (interaction/workflow skills with
 * their attempt logs) stays keyed to the workspace it was learned in.
 */
export type BrowserHarnessStorageRoots = {
  workspaceRoot: string
  profileRoot: string
}

export function getBrowserHarnessStorageRoots(
  userDataPath: string,
  context: RadiusAgentHostBrowserHarnessContext | undefined,
): BrowserHarnessStorageRoots {
  return {
    workspaceRoot: getBrowserHarnessWorkspaceRoot(userDataPath, context),
    profileRoot: getBrowserHarnessProfileRoot(userDataPath, context),
  }
}

export function sanitizeHarnessPathSegment(raw: string, fallback: string): string {
  const trimmed = raw.trim()
  const safe = trimmed
    .replace(/[/\\]/g, '-')
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120)
  // `.` and `..` are relative path segments, not filenames. URL hostnames such
  // as `https://../` and caller-supplied labels can reach this helper, so never
  // let them escape the intended directory.
  if (!safe || safe === '.' || safe === '..') return fallback
  return safe
}

function parseHarnessUrl(rawUrl: string | undefined): URL | null {
  const trimmed = rawUrl?.trim()
  if (!trimmed) return null
  try {
    return new URL(trimmed)
  } catch {
    return null
  }
}

function urlsFromHarnessContext(
  context: RadiusAgentHostBrowserHarnessContext | undefined,
): URL[] {
  const urls: URL[] = []
  const seen = new Set<string>()
  for (const rawUrl of [context?.browserUrl, context?.currentBrowserTab?.url]) {
    const url = parseHarnessUrl(rawUrl)
    if (!url || seen.has(url.href)) continue
    seen.add(url.href)
    urls.push(url)
  }
  return urls
}

export function domainFromHarnessContext(
  context: RadiusAgentHostBrowserHarnessContext | undefined,
): string | null {
  return urlsFromHarnessContext(context)[0]?.hostname.toLowerCase() ?? null
}

function normalizeHostname(hostname: string): string {
  return hostname.toLowerCase().replace(/\.+$/, '')
}

function isFigmaHost(hostname: string): boolean {
  const normalized = normalizeHostname(hostname)
  return normalized === 'figma.com' || normalized.endsWith('.figma.com')
}

function isLinearHost(hostname: string): boolean {
  const normalized = normalizeHostname(hostname)
  return normalized === 'linear.app' || normalized.endsWith('.linear.app')
}

function normalizeConfiguredHost(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null

  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
    ? trimmed
    : `https://${trimmed}`
  try {
    return normalizeHostname(new URL(candidate).hostname)
  } catch {
    const fallback = trimmed.split('/')[0]?.split(':')[0]
    return fallback ? normalizeHostname(fallback) : null
  }
}

function configuredGitHubEnterpriseHosts(): string[] {
  return (process.env.BROWSER_HARNESS_GITHUB_ENTERPRISE_HOSTS ?? '')
    .split(/[,\s]+/)
    .map((host) => normalizeConfiguredHost(host))
    .filter((host): host is string => Boolean(host))
}

function getGitHubCliHostsPath(): string {
  const override = process.env.BROWSER_HARNESS_GH_HOSTS_PATH?.trim()
  if (override) return override

  const configHome = process.env.XDG_CONFIG_HOME?.trim() || path.join(homedir(), '.config')
  return path.join(configHome, 'gh', 'hosts.yml')
}

function parseGitHubCliHosts(content: string): string[] {
  const hosts: string[] = []
  for (const line of content.split(/\r?\n/)) {
    const match = /^([a-zA-Z0-9.-]+):\s*$/.exec(line)
    const host = match ? normalizeConfiguredHost(match[1]) : null
    if (host) hosts.push(host)
  }
  return hosts
}

async function loadKnownGitHubEnterpriseHosts(): Promise<Set<string>> {
  const hostsPath = getGitHubCliHostsPath()
  const hosts = new Set(configuredGitHubEnterpriseHosts())
  try {
    for (const host of parseGitHubCliHosts(await readFile(hostsPath, 'utf8'))) {
      hosts.add(host)
    }
  } catch {
    // The GitHub CLI is optional; absence just means no Enterprise allowlist.
  }
  hosts.delete('github.com')
  return hosts
}

async function isGitHubHost(hostname: string): Promise<boolean> {
  const normalized = normalizeHostname(hostname)
  if (normalized === 'github.com' || normalized.endsWith('.github.com')) return true

  const enterpriseHosts = await loadKnownGitHubEnterpriseHosts()
  return enterpriseHosts.has(normalized)
}

type BundledSiteSkill = {
  content: string
  path: string
  referencePaths: string[]
}

async function readBundledSkillReferencePaths(skillDir: string): Promise<string[]> {
  const referencesDir = path.join(skillDir, 'references')
  try {
    const entries = await readdir(referencesDir, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
      .map((entry) => path.join(referencesDir, entry.name))
      .sort()
  } catch {
    return []
  }
}

async function readBundledSiteSkill(skillId: string): Promise<BundledSiteSkill | null> {
  const skillPath = getDefaultSkillPaths().find((candidate) => path.basename(path.dirname(candidate)) === skillId)
  if (!skillPath) return null

  const content = await readIfExists(skillPath)
  if (!content?.trim()) return null
  return {
    content,
    path: skillPath,
    referencePaths: await readBundledSkillReferencePaths(path.dirname(skillPath)),
  }
}

function formatBundledSiteSkillPrompt(skill: BundledSiteSkill): string {
  const parts = [
    stripSkillFrontmatter(skill.content).trim(),
    '',
    `Source skill path: ${skill.path}`,
  ]
  if (skill.referencePaths.length > 0) {
    parts.push(
      'Reference files available next to this skill:',
      ...skill.referencePaths.map((referencePath) => `- ${referencePath}`),
    )
  }
  return parts.join('\n')
}

function formatSiteSkillOptions(): string {
  return [
    '## Browser Harness Site Skill Options',
    '',
    'These bundled browser site skills are always available as resolver options under Browser Harness, even when the active tab is elsewhere. The full site skill is injected below when the current browser context or user request matches.',
    '',
    ...BROWSER_HARNESS_SITE_SKILLS.map((rule) => `- ${rule.skillId} (${rule.label}): ${rule.summary}`),
  ].join('\n')
}

async function loadResolvedSiteSkillPrompts(
  context: RadiusAgentHostBrowserHarnessContext | undefined,
  userIntentText?: string,
): Promise<string[]> {
  const urls = urlsFromHarnessContext(context)
  const intentText = userIntentText?.trim() ?? ''
  if (urls.length === 0 && intentText.length === 0) return []

  const parts: string[] = []
  for (const rule of BROWSER_HARNESS_SITE_SKILLS) {
    let matched = false
    for (const url of urls) {
      if (await rule.matches(url)) {
        matched = true
        break
      }
    }
    if (!matched && intentText.length > 0) {
      matched = rule.intentPatterns.some((pattern) => pattern.test(intentText))
    }
    if (!matched) continue
    const skill = await readBundledSiteSkill(rule.skillId)
    if (!skill) continue
    parts.push('', `## Browser Harness Site Skill: ${rule.label}`, formatBundledSiteSkillPrompt(skill))
  }
  return parts
}

function ensureExtension(value: string, extension: string): string {
  return value.endsWith(extension) ? value : `${value}${extension}`
}

function assertSafeHarnessSegment(value: string | undefined, fieldName: string): void {
  if (value === undefined) return
  const trimmed = value.trim()
  if (
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('/') ||
    trimmed.includes('\\')
  ) {
    throw new Error(`Refusing browser harness artifact ${fieldName} with path traversal.`)
  }
}

function resolveArtifactPath(
  roots: BrowserHarnessStorageRoots,
  input: BrowserHarnessSaveArtifactInput,
  context: RadiusAgentHostBrowserHarnessContext | undefined,
): { kind: BrowserHarnessArtifactKind; baseRoot: string; filePath: string; attemptsPath?: string } {
  const kind = input.kind ?? 'domain'
  if (kind === 'helper') {
    assertSafeHarnessSegment(input.name, 'name')
    const name = ensureExtension(
      sanitizeHarnessPathSegment(input.name ?? 'helper', 'helper'),
      '.mjs',
    )
    return { kind, baseRoot: roots.profileRoot, filePath: path.join(roots.profileRoot, 'helpers', name) }
  }

  if (kind === 'interaction') {
    assertSafeHarnessSegment(input.name, 'name')
    const name = ensureExtension(
      sanitizeHarnessPathSegment(input.name ?? 'interaction', 'interaction'),
      '.md',
    )
    return { kind, baseRoot: roots.workspaceRoot, filePath: path.join(roots.workspaceRoot, 'interaction-skills', name) }
  }

  if (kind === 'workflow') {
    assertSafeHarnessSegment(input.name, 'name')
    const name = sanitizeHarnessPathSegment(input.name ?? 'browser-workflow', 'browser-workflow')
    const workflowRoot = path.join(roots.workspaceRoot, 'workflow-skills', name)
    return {
      kind,
      baseRoot: roots.workspaceRoot,
      filePath: path.join(workflowRoot, 'SKILL.md'),
      attemptsPath: path.join(workflowRoot, 'ATTEMPTS.md'),
    }
  }

  assertSafeHarnessSegment(input.domain, 'domain')
  const domain = sanitizeHarnessPathSegment(
    input.domain ?? domainFromHarnessContext(context) ?? 'current-site',
    'current-site',
  )
  return {
    kind: 'domain',
    baseRoot: roots.profileRoot,
    filePath: path.join(roots.profileRoot, 'domain-skills', domain, 'SKILL.md'),
  }
}

/**
 * Syntax-check the helper source in a staging directory before it lands in
 * helpers/, so parse errors surface at save time (where the agent can fix
 * them) instead of at browser_run time. Validation runs `node --check` in a
 * subprocess — it parses the module without executing its top-level code, so
 * agent-written source never runs during validation. Import-time failures
 * (missing dependencies) remain handled by the loader's per-module isolation.
 */
export async function validateBrowserHarnessHelperModule(finalPath: string, content: string): Promise<void> {
  const stagingDir = path.join(path.dirname(finalPath), '.staging')
  await mkdir(stagingDir, { recursive: true })
  const stagingPath = path.join(stagingDir, `${process.pid}-${Date.now()}.mjs`)
  await writeUtf8File(stagingPath, content)
  try {
    await execFileAsync(process.execPath, ['--check', stagingPath], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      timeout: 10_000,
    })
  } catch (error) {
    const failure = error as { stderr?: string; message?: string }
    const message = (failure.stderr?.trim() || failure.message || String(error)).slice(0, 500)
    throw new Error(`browser_save_skill helper module failed to parse; fix it and retry: ${message}`)
  } finally {
    await rm(stagingPath, { force: true })
  }
}

export function domainNotesPathForSkillPath(skillPath: string): string {
  return path.join(path.dirname(skillPath), 'NOTES.md')
}

const DOMAIN_NOTES_HEADER = [
  '# Notes',
  '',
  'Raw per-run observations for this domain. The offline consolidation pass',
  'folds these into SKILL.md and prunes consumed entries.',
  '',
].join('\n')

async function appendDomainNote(notesPath: string, content: string): Promise<void> {
  await mkdir(path.dirname(notesPath), { recursive: true })
  // Create-if-absent then O_APPEND: concurrent turns appending to the same
  // domain each land their entry, where a read-modify-write would silently
  // drop one writer's note.
  try {
    await writeFile(notesPath, DOMAIN_NOTES_HEADER, { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const entry = `\n---\n${new Date().toISOString()}\n\n${content.trim()}\n`
  await appendFile(notesPath, entry, 'utf8')

  const size = (await stat(notesPath)).size
  if (size <= BROWSER_HARNESS_NOTES_MAX_BYTES) return
  // Over the cap: drop oldest entries. This prune is a read-modify-write and
  // can race a concurrent append, but it only runs once the file is already
  // oversized — consolidation should prune long before this triggers.
  const current = (await readIfExists(notesPath)) ?? ''
  const parts = current.split('\n---\n')
  const header = parts.shift() ?? ''
  while (parts.length > 1 && Buffer.byteLength([header, ...parts].join('\n---\n'), 'utf8') > BROWSER_HARNESS_NOTES_MAX_BYTES) {
    parts.shift()
  }
  await writeUtf8File(notesPath, [header, ...parts].join('\n---\n'))
}

export async function saveBrowserHarnessArtifact(
  roots: BrowserHarnessStorageRoots,
  input: BrowserHarnessSaveArtifactInput,
  context: RadiusAgentHostBrowserHarnessContext | undefined,
): Promise<BrowserHarnessSavedArtifact> {
  const content = input.content
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new Error('browser_save_skill requires non-empty content.')
  }

  const { kind, baseRoot, filePath, attemptsPath } = resolveArtifactPath(roots, input, context)
  const relative = path.relative(baseRoot, filePath)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Refusing to write browser harness artifact outside the harness workspace.')
  }
  if (attemptsPath) {
    const attemptsRelative = path.relative(baseRoot, attemptsPath)
    if (attemptsRelative.startsWith('..') || path.isAbsolute(attemptsRelative)) {
      throw new Error('Refusing to write browser harness attempts outside the harness workspace.')
    }
  }

  const maxBytes = kind === 'helper' ? BROWSER_HARNESS_HELPER_MAX_BYTES : BROWSER_HARNESS_SKILL_MAX_BYTES
  if (Buffer.byteLength(content, 'utf8') > maxBytes) {
    throw new Error(
      `browser_save_skill content exceeds ${maxBytes} bytes for kind "${kind}"; save a tighter artifact.`,
    )
  }

  if (kind === 'helper') {
    await validateBrowserHarnessHelperModule(filePath, content)
  }

  if (kind === 'domain') {
    const existingSkill = await readIfExists(filePath)
    if (existingSkill?.trim()) {
      // Fast/slow split: the first save seeds SKILL.md; once it exists the
      // consolidation pass owns it, and agent saves append to NOTES.md.
      const notesPath = domainNotesPathForSkillPath(filePath)
      await appendDomainNote(notesPath, content)
      return {
        kind,
        path: notesPath,
        detail: 'A SKILL.md already exists for this domain, so this was appended to NOTES.md; the consolidation pass folds notes into SKILL.md.',
      }
    }
  }

  await mkdir(path.dirname(filePath), { recursive: true })
  await writeUtf8File(filePath, content)
  if (attemptsPath) {
    const existingAttempts = await readIfExists(attemptsPath)
    if (!existingAttempts?.trim()) {
      await writeUtf8File(attemptsPath, [
        '# Attempts',
        '',
        'Append observations after each workflow run. Include prompt, URL/title, browser tool-call count, JS snippets attempted, screenshots/DOM use, saved helpers, failures, tests, `is this done?`, and the next hypothesis.',
        '',
      ].join('\n'))
    }
  }
  return {
    kind,
    path: filePath,
    ...(attemptsPath ? { attemptsPath } : {}),
  }
}

async function readIfExists(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8')
  } catch {
    return null
  }
}

async function loadBrowserHarnessAgentPrompt(): Promise<string> {
  if (browserHarnessAgentPromptCache) return browserHarnessAgentPromptCache

  const skill = await getSkill(BROWSER_HARNESS_SYSTEM_SKILL_ID)
  if (skill.success && skill.content?.trim()) {
    browserHarnessAgentPromptCache = stripSkillFrontmatter(skill.content).trim()
    return browserHarnessAgentPromptCache
  }

  throw new Error(
    `Browser harness system skill not found: ${BROWSER_HARNESS_SYSTEM_SKILL_ID}`,
  )
}

async function readInteractionSkills(workspaceRoot: string, limit: number): Promise<Array<{ name: string; content: string }>> {
  const dir = path.join(workspaceRoot, 'interaction-skills')
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    const files = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
      .map((entry) => entry.name)
      .sort()
      .slice(0, limit)

    const skills: Array<{ name: string; content: string }> = []
    for (const file of files) {
      const content = await readIfExists(path.join(dir, file))
      if (content?.trim()) skills.push({ name: file, content })
    }
    return skills
  } catch {
    return []
  }
}

async function readWorkflowSkills(workspaceRoot: string, limit: number): Promise<Array<{ name: string; content: string }>> {
  const dir = path.join(workspaceRoot, 'workflow-skills')
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    const folders = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .slice(0, limit)

    const skills: Array<{ name: string; content: string }> = []
    for (const folder of folders) {
      const content = await readIfExists(path.join(dir, folder, 'SKILL.md'))
      if (content?.trim()) skills.push({ name: folder, content })
    }
    return skills
  } catch {
    return []
  }
}

export async function findDomainSkill(
  roots: BrowserHarnessStorageRoots,
  domain: string,
): Promise<{ content: string; path: string } | null> {
  const segment = sanitizeHarnessPathSegment(domain, 'current-site')
  const profilePath = path.join(roots.profileRoot, 'domain-skills', segment, 'SKILL.md')
  const profileSkill = await readIfExists(profilePath)
  if (profileSkill?.trim()) return { content: profileSkill, path: profilePath }
  // Legacy location: domain skills were workspace-keyed before they moved to
  // the profile root. Reads fall back so existing knowledge keeps resolving;
  // writes only ever go to the profile root.
  const legacyPath = path.join(roots.workspaceRoot, 'domain-skills', segment, 'SKILL.md')
  const legacySkill = await readIfExists(legacyPath)
  return legacySkill?.trim() ? { content: legacySkill, path: legacyPath } : null
}

export async function buildBrowserHarnessSkillHint(
  roots: BrowserHarnessStorageRoots,
  context: RadiusAgentHostBrowserHarnessContext | undefined,
  userIntentText?: string,
): Promise<string> {
  const parts = [await loadBrowserHarnessAgentPrompt()]

  parts.push('', formatSiteSkillOptions())

  parts.push(...(await loadResolvedSiteSkillPrompts(context, userIntentText)))

  const domain = domainFromHarnessContext(context)
  if (domain) {
    const domainSkill = await findDomainSkill(roots, domain)
    if (domainSkill) {
      const conversationId = context?.identity?.conversationId
      if (conversationId) {
        noteActiveDomainSkillVersion(
          conversationId,
          domain,
          createHash('sha256').update(domainSkill.content).digest('hex').slice(0, 12),
        )
      }
      parts.push('', `## Browser Harness Domain Skill: ${domain}`, domainSkill.content.trim())
    }
  }

  const interactionSkills = await readInteractionSkills(roots.workspaceRoot, 2)
  for (const skill of interactionSkills) {
    parts.push('', `## Browser Harness Interaction Skill: ${skill.name}`, skill.content.trim())
  }

  const workflowSkills = await readWorkflowSkills(roots.workspaceRoot, 2)
  for (const skill of workflowSkills) {
    parts.push('', `## Browser Harness Workflow Skill: ${skill.name}`, skill.content.trim())
  }

  return parts.join('\n')
}

async function loadHelperModulesFromDir(
  helpersDir: string,
  helpers: Record<string, unknown>,
): Promise<void> {
  let entries
  try {
    entries = await readdir(helpersDir, { withFileTypes: true })
  } catch {
    // No helpers directory under this root.
    return
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.mjs')) continue
    const filePath = path.join(helpersDir, entry.name)
    const name = path.basename(entry.name, '.mjs')
    try {
      const info = await stat(filePath)
      const moduleUrl = pathToFileURL(filePath)
      moduleUrl.searchParams.set('mtime', String(info.mtimeMs))
      helpers[name] = await import(moduleUrl.href)
    } catch (error) {
      // A module that fails to import must not leave a same-named module from
      // an earlier root standing: an absent helper fails loudly in browser_run,
      // silently running the stale one does not.
      delete helpers[name]
      console.warn('[browser-harness] failed to load helper module', filePath, error)
    }
  }
}

export async function loadBrowserHarnessHelperModules(
  roots: BrowserHarnessStorageRoots,
): Promise<Record<string, unknown>> {
  const helpers: Record<string, unknown> = {}
  // Legacy workspace helpers load first so a profile helper with the same
  // name wins.
  for (const root of [roots.workspaceRoot, roots.profileRoot]) {
    await loadHelperModulesFromDir(path.join(root, 'helpers'), helpers)
  }
  return helpers
}
