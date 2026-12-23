import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { tmpdir } from 'node:os'

import {
  buildBrowserHarnessSkillHint,
  findDomainSkill,
  getBrowserHarnessProfileKey,
  getBrowserHarnessWorkspaceKey,
  loadBrowserHarnessHelperModules,
  sanitizeHarnessPathSegment,
  saveBrowserHarnessArtifact,
  type BrowserHarnessStorageRoots,
} from '../../src/main/features/browser-harness/workspace/workspace.ts'
import { writeBrowserTraceDigest } from '../../src/main/features/browser-harness/consolidation/trace-store.ts'
import {
  emitSkillsChanged,
} from '../../src/main/lib/skills/skills-service.ts'
import {
  normalizeBrowserRunInspectRoutesOptions,
  resolveBrowserRunInspectRouteUrls,
} from '../../src/main/features/browser-harness/user-runtime/inspection.ts'
import {
  normalizeBrowserHarnessTab,
} from '../../src/main/features/browser-harness/operations/browser-harness-observation.ts'
import { setBrowserHarnessRendererTabIdentity } from '../../src/main/features/browser-harness/session/renderer-tab-identity.ts'
import {
  CHAT_SURFACE_TARGET_ERROR,
  isChatSurfaceUrl,
} from '../../src/main/features/browser-harness/session/chat-surface-url.ts'
import { buildRadiusCoreChatPageUrl } from '../../src/shared/chat/chat-url.ts'
import type { RadiusAgentHostBrowserHarnessContext } from '../../src/shared/agent-runtime/agent-host-contracts.ts'

const repoRoot = join(import.meta.dirname, '../../..')
const browserUseDir = join(repoRoot, 'radius/src/main/lib/browser-use')

async function walkRuntimeExtensionFiles(dir: string): Promise<string[]> {
  const collected: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) collected.push(...(await walkRuntimeExtensionFiles(full)))
    else if (entry.isFile() && entry.name.endsWith('.ts')) collected.push(full)
  }
  return collected
}

async function readRuntimeExtensionAggregate(): Promise<string> {
  const files = [
    ...(await walkRuntimeExtensionFiles(browserUseDir)),
  ]
  const sources = await Promise.all(files.map((file) => readFile(file, 'utf8')))
  return sources.join('\n')
}

async function readBrowserPageSessionAggregate(): Promise<string> {
  const root = join(repoRoot, 'radius/src/main/features/browser-harness/page-session')
  const files = await readdir(root, { withFileTypes: true })
  const sources = await Promise.all(
    files
      .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
      .map((entry) => readFile(join(root, entry.name), 'utf8')),
  )
  return sources.join('\n')
}

async function readUserRuntimeAggregate(): Promise<string> {
  const root = join(repoRoot, 'radius/src/main/features/browser-harness/user-runtime')
  const walk = async (dir: string): Promise<string[]> => {
    const out: string[] = []
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) out.push(...(await walk(full)))
      else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full)
    }
    return out
  }
  const files = await walk(root)
  const sources = await Promise.all(files.map((file) => readFile(file, 'utf8')))
  return sources.join('\n')
}

async function readOperationsAggregate(): Promise<string> {
  const root = join(repoRoot, 'radius/src/main/features/browser-harness/operations')
  const files = await readdir(root, { withFileTypes: true })
  const sources = await Promise.all(
    files
      .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
      .map((entry) => readFile(join(root, entry.name), 'utf8')),
  )
  return sources.join('\n')
}

async function withTempWorkspace(fn: (roots: BrowserHarnessStorageRoots) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'radius-browser-harness-'))
  const prevRadiusBrowserHome = process.env.RADIUS_HOME
  process.env.RADIUS_HOME = join(root, '.radius-browser')
  try {
    await fn({
      workspaceRoot: join(root, 'workspaces', 'workspace-1'),
      profileRoot: join(root, 'profiles', 'profile-1'),
    })
  } finally {
    if (prevRadiusBrowserHome === undefined) delete process.env.RADIUS_HOME
    else process.env.RADIUS_HOME = prevRadiusBrowserHome
    emitSkillsChanged()
    await rm(root, { recursive: true, force: true })
  }
}

function makeContext(url = 'https://docs.example.com/guide/start'): RadiusAgentHostBrowserHarnessContext {
  return {
    identity: {
      browserTabId: 9999,
      conversationId: 'conversation-1',
      sessionId: 'session-1',
      scopeId: 'scope-1',
      profileId: 'profile-1',
      projectPath: '/Users/test/project',
      persistenceRootPath: '/Users/test/Library/Application Support/Radius',
    },
    currentBrowserTab: {
      tabId: 'renderer-tab-9999',
      title: 'Docs',
      url,
    },
    openBrowserTabs: [],
    browserUrl: url,
  }
}

test('browser harness built-in extension declares browser permissions', async () => {
  const extensionSource = await readFile(
    join(repoRoot, 'radius/src/main/features/browser-harness/workspace/browser-harness-extension.ts'),
    'utf8',
  )
  assert.match(extensionSource, /id: BROWSER_HARNESS_EXTENSION_ID/)
  assert.match(extensionSource, /trustLevel: 'builtin'/)
  for (const permission of [
    'agent.tools',
    'browser.tabs.read',
    'browser.page.read',
    'browser.page.inject',
    'browser.navigation',
    'filesystem.read',
    'filesystem.write',
  ]) {
    assert.match(extensionSource, new RegExp(permission.replace('.', '\\.')))
  }
})

test('browser harness workspace keys are stable per profile/project identity', () => {
  const context = makeContext()
  assert.equal(getBrowserHarnessWorkspaceKey(context), getBrowserHarnessWorkspaceKey(context))
  assert.notEqual(
    getBrowserHarnessWorkspaceKey(context),
    getBrowserHarnessWorkspaceKey({
      ...context,
      identity: { ...context.identity, projectPath: '/Users/test/other-project' },
    }),
  )
})

test('browser harness profile keys follow the profile across projects', () => {
  const context = makeContext()
  // Same profile, different project: site knowledge stays shared.
  assert.equal(
    getBrowserHarnessProfileKey(context),
    getBrowserHarnessProfileKey({
      ...context,
      identity: { ...context.identity, projectPath: '/Users/test/other-project' },
    }),
  )
  assert.notEqual(
    getBrowserHarnessProfileKey(context),
    getBrowserHarnessProfileKey({
      ...context,
      identity: { ...context.identity, profileId: 'profile-2' },
    }),
  )
  assert.equal(getBrowserHarnessProfileKey(undefined), 'default')
})

test('browser harness writes route site knowledge to the profile root and task state to the workspace', async () => {
  await withTempWorkspace(async (roots) => {
    const context = makeContext()

    const helper = await saveBrowserHarnessArtifact(roots, {
      kind: 'helper',
      name: 'read-title',
      content: 'export const readTitle = () => document.title\n',
    }, context)
    assert.equal(relative(roots.profileRoot, helper.path), 'helpers/read-title.mjs')
    assert.equal(await readFile(helper.path, 'utf8'), 'export const readTitle = () => document.title\n')

    const interaction = await saveBrowserHarnessArtifact(roots, {
      kind: 'interaction',
      name: 'login-flow',
      content: 'Prefer locators discovered from visible form labels.',
    }, context)
    assert.equal(relative(roots.workspaceRoot, interaction.path), 'interaction-skills/login-flow.md')

    const workflow = await saveBrowserHarnessArtifact(roots, {
      kind: 'workflow',
      name: 'route-crawl',
      content: '# Route Crawl\n\nInspect links, visit safe same-origin pages, summarize titles/headings/forms/buttons, then ask `is this done?`.',
    }, context)
    assert.equal(relative(roots.workspaceRoot, workflow.path), 'workflow-skills/route-crawl/SKILL.md')
    assert.equal(relative(roots.workspaceRoot, workflow.attemptsPath ?? ''), 'workflow-skills/route-crawl/ATTEMPTS.md')
    assert.match(await readFile(workflow.attemptsPath ?? '', 'utf8'), /# Attempts/)

    const domain = await saveBrowserHarnessArtifact(roots, {
      kind: 'domain',
      content: 'Docs pages use a nav tree with aria-current.',
    }, context)
    assert.equal(relative(roots.profileRoot, domain.path), 'domain-skills/docs.example.com/SKILL.md')
  })
})

test('browser harness rejects path traversal in writable artifact names', async () => {
  await withTempWorkspace(async (roots) => {
    const context = makeContext()
    await assert.rejects(
      () => saveBrowserHarnessArtifact(roots, {
        kind: 'helper',
        name: '../escape',
        content: 'export default {}',
      }, context),
      /path traversal/,
    )
    await assert.rejects(
      () => saveBrowserHarnessArtifact(roots, {
        kind: 'domain',
        domain: '../example.com',
        content: 'bad',
      }, context),
      /path traversal/,
    )
    await assert.rejects(
      () => saveBrowserHarnessArtifact(roots, {
        kind: 'workflow',
        name: '../route-crawl',
        content: 'bad',
      }, context),
      /path traversal/,
    )
  })
})

test('browser harness never treats dot or dot-dot URL hostnames as path segments', async () => {
  assert.equal(sanitizeHarnessPathSegment('.', 'fallback'), 'fallback')
  assert.equal(sanitizeHarnessPathSegment('..', 'fallback'), 'fallback')
  assert.equal(sanitizeHarnessPathSegment(' ../escape ', 'fallback'), '..-escape')

  await withTempWorkspace(async (roots) => {
    const context = makeContext('https://../')
    const saved = await saveBrowserHarnessArtifact(roots, {
      kind: 'domain',
      content: '# escaped hostname content\n',
    }, context)
    assert.equal(relative(roots.profileRoot, saved.path), 'domain-skills/current-site/SKILL.md')
    assert.equal(await readFile(saved.path, 'utf8'), '# escaped hostname content\n')
    await assert.rejects(() => readFile(join(roots.profileRoot, 'SKILL.md'), 'utf8'), /ENOENT/)

    await writeFile(join(roots.profileRoot, 'SKILL.md'), 'outside domain-skills', 'utf8')
    const found = await findDomainSkill(roots, '..')
    assert.ok(found)
    assert.equal(relative(roots.profileRoot, found.path), 'domain-skills/current-site/SKILL.md')

    const digestPath = await writeBrowserTraceDigest(roots.profileRoot, {
      turnId: '..',
      conversationId: 'conversation-1',
      domain: '..',
      startedAt: Date.now(),
      entries: [],
    })
    assert.equal(relative(roots.profileRoot, digestPath), 'traces/unknown-domain/turn.md')
  })
})

test('browser harness skill hint loads only the matching domain and small workflow/interaction sets', async () => {
  await withTempWorkspace(async (roots) => {
    const { workspaceRoot, profileRoot } = roots
    await mkdir(join(profileRoot, 'domain-skills', 'docs.example.com'), { recursive: true })
    await mkdir(join(profileRoot, 'domain-skills', 'other.example.com'), { recursive: true })
    await mkdir(join(workspaceRoot, 'interaction-skills'), { recursive: true })
    await mkdir(join(workspaceRoot, 'workflow-skills', 'crawl'), { recursive: true })
    await mkdir(join(workspaceRoot, 'workflow-skills', 'forms'), { recursive: true })
    await mkdir(join(workspaceRoot, 'workflow-skills', 'unused'), { recursive: true })
    await writeFile(join(profileRoot, 'domain-skills', 'docs.example.com', 'SKILL.md'), 'matching domain skill', 'utf8')
    await writeFile(join(profileRoot, 'domain-skills', 'other.example.com', 'SKILL.md'), 'wrong domain skill', 'utf8')
    await writeFile(join(workspaceRoot, 'interaction-skills', 'a.md'), 'first interaction', 'utf8')
    await writeFile(join(workspaceRoot, 'interaction-skills', 'b.md'), 'second interaction', 'utf8')
    await writeFile(join(workspaceRoot, 'interaction-skills', 'c.md'), 'third interaction', 'utf8')
    await writeFile(join(workspaceRoot, 'workflow-skills', 'crawl', 'SKILL.md'), 'crawl workflow', 'utf8')
    await writeFile(join(workspaceRoot, 'workflow-skills', 'forms', 'SKILL.md'), 'forms workflow', 'utf8')
    await writeFile(join(workspaceRoot, 'workflow-skills', 'unused', 'SKILL.md'), 'unused workflow', 'utf8')

    const hint = await buildBrowserHarnessSkillHint(roots, makeContext())

    assert.match(hint, /matching domain skill/)
    assert.doesNotMatch(hint, /wrong domain skill/)
    assert.match(hint, /first interaction/)
    assert.match(hint, /second interaction/)
    assert.doesNotMatch(hint, /third interaction/)
    assert.match(hint, /crawl workflow/)
    assert.match(hint, /forms workflow/)
    assert.doesNotMatch(hint, /unused workflow/)
    assert.match(hint, /persistent JavaScript workbench/)
    assert.match(hint, /tab\.playwright\.evaluate/)
    assert.match(hint, /do not call browser_tabs or browser_claim_tab just to confirm/)
    assert.match(hint, /try Playwright-shaped role\/text locators/)
    assert.match(hint, /## Browser Harness Site Skill Options/)
    assert.match(hint, /- figma \(figma\.com\): Use for Figma design files/)
    assert.match(hint, /- github \(github\.com\): Use for GitHub repositories/)
    assert.match(hint, /- linear \(linear\.app\): Use for Linear issues/)
    assert.doesNotMatch(hint, /## Browser Harness Site Skill: linear\.app/)
  })
})

test('browser harness domain skills prefer the profile root and fall back to legacy workspace copies', async () => {
  await withTempWorkspace(async (roots) => {
    const context = makeContext()

    // Only the legacy workspace copy exists: fallback read finds it.
    await mkdir(join(roots.workspaceRoot, 'domain-skills', 'docs.example.com'), { recursive: true })
    await writeFile(
      join(roots.workspaceRoot, 'domain-skills', 'docs.example.com', 'SKILL.md'),
      'legacy workspace domain skill',
      'utf8',
    )
    const legacyHint = await buildBrowserHarnessSkillHint(roots, context)
    assert.match(legacyHint, /legacy workspace domain skill/)

    // Once the profile copy exists it wins over the legacy one.
    await mkdir(join(roots.profileRoot, 'domain-skills', 'docs.example.com'), { recursive: true })
    await writeFile(
      join(roots.profileRoot, 'domain-skills', 'docs.example.com', 'SKILL.md'),
      'profile domain skill',
      'utf8',
    )
    const profileHint = await buildBrowserHarnessSkillHint(roots, context)
    assert.match(profileHint, /profile domain skill/)
    assert.doesNotMatch(profileHint, /legacy workspace domain skill/)
  })
})

test('browser harness helpers merge legacy workspace modules with profile modules winning collisions', async () => {
  await withTempWorkspace(async (roots) => {
    await mkdir(join(roots.workspaceRoot, 'helpers'), { recursive: true })
    await mkdir(join(roots.profileRoot, 'helpers'), { recursive: true })
    await writeFile(
      join(roots.workspaceRoot, 'helpers', 'legacy-only.mjs'),
      'export const source = "workspace"\n',
      'utf8',
    )
    await writeFile(
      join(roots.workspaceRoot, 'helpers', 'shared.mjs'),
      'export const source = "workspace"\n',
      'utf8',
    )
    await writeFile(
      join(roots.profileRoot, 'helpers', 'shared.mjs'),
      'export const source = "profile"\n',
      'utf8',
    )
    await writeFile(
      join(roots.profileRoot, 'helpers', 'profile-only.mjs'),
      'export const source = "profile"\n',
      'utf8',
    )

    const helpers = await loadBrowserHarnessHelperModules(roots)
    assert.equal((helpers['legacy-only'] as { source: string }).source, 'workspace')
    assert.equal((helpers['profile-only'] as { source: string }).source, 'profile')
    assert.equal((helpers.shared as { source: string }).source, 'profile')
  })
})

test('browser harness helpers drop stale entries when the overriding module fails to load', async () => {
  await withTempWorkspace(async (roots) => {
    await mkdir(join(roots.workspaceRoot, 'helpers'), { recursive: true })
    await mkdir(join(roots.profileRoot, 'helpers'), { recursive: true })
    await writeFile(
      join(roots.workspaceRoot, 'helpers', 'shared.mjs'),
      'export const source = "workspace"\n',
      'utf8',
    )
    // The profile copy is meant to win the collision but fails to import; the
    // stale workspace copy must not silently stand in for it.
    await writeFile(
      join(roots.profileRoot, 'helpers', 'shared.mjs'),
      'export const source = %%% not javascript %%%\n',
      'utf8',
    )
    // A broken sibling must not block the rest of the profile root.
    await writeFile(
      join(roots.profileRoot, 'helpers', 'working.mjs'),
      'export const source = "profile"\n',
      'utf8',
    )

    const helpers = await loadBrowserHarnessHelperModules(roots)
    assert.equal(helpers.shared, undefined)
    assert.equal((helpers.working as { source: string }).source, 'profile')
  })
})

test('browser harness skill hint resolves bundled site skills from the current browser domain', async () => {
  await withTempWorkspace(async (roots) => {
    const radiusBrowserHome = process.env.RADIUS_HOME
    assert.ok(radiusBrowserHome)
    const staleGithubSkillDir = join(radiusBrowserHome, 'skills', 'github')
    await mkdir(staleGithubSkillDir, { recursive: true })
    await writeFile(join(staleGithubSkillDir, 'SKILL.md'), [
      '---',
      'name: github',
      'description: stale user copy',
      '---',
      '',
      '# Stale user GitHub skill',
      '',
      'stale-user-github-marker',
      '',
    ].join('\n'), 'utf8')
    emitSkillsChanged()

    const githubHint = await buildBrowserHarnessSkillHint(
      roots,
      makeContext('https://github.com/sandbox-technologies/inspector/pull/205'),
    )

    assert.match(githubHint, /## Browser Harness Site Skill: github\.com/)
    assert.match(githubHint, /# GitHub/)
    assert.match(githubHint, /Source skill path: .*radius\/assets\/default-skills\/github\/SKILL\.md/)
    assert.match(githubHint, /Reference files available next to this skill:[\s\S]*radius\/assets\/default-skills\/github\/references\/pr-review\.md/)
    assert.doesNotMatch(githubHint, /stale-user-github-marker/)
    assert.doesNotMatch(githubHint, /# Figma/)

    const staleCurrentTabContext = makeContext('about:blank')
    staleCurrentTabContext.browserUrl = 'https://github.com/sandbox-technologies/inspector/pull/205'
    const activeUrlHint = await buildBrowserHarnessSkillHint(roots, staleCurrentTabContext)
    assert.match(activeUrlHint, /## Browser Harness Site Skill: github\.com/)
    assert.match(activeUrlHint, /# GitHub/)

    const evilGitHubHint = await buildBrowserHarnessSkillHint(
      roots,
      makeContext('https://github.evil.com/sandbox-technologies/inspector/pull/205'),
    )
    assert.doesNotMatch(evilGitHubHint, /## Browser Harness Site Skill: github\.com/)
    assert.doesNotMatch(evilGitHubHint, /GH_HOST=<hostname>/)

    const previousEnterpriseHosts = process.env.BROWSER_HARNESS_GITHUB_ENTERPRISE_HOSTS
    process.env.BROWSER_HARNESS_GITHUB_ENTERPRISE_HOSTS = 'https://github.company.com:8443'
    try {
      const enterpriseGitHubHint = await buildBrowserHarnessSkillHint(
        roots,
        makeContext('https://github.company.com/sandbox-technologies/inspector/pull/205'),
      )
      assert.match(enterpriseGitHubHint, /## Browser Harness Site Skill: github\.com/)
      assert.match(enterpriseGitHubHint, /GH_HOST=<hostname>/)
    } finally {
      if (previousEnterpriseHosts === undefined) delete process.env.BROWSER_HARNESS_GITHUB_ENTERPRISE_HOSTS
      else process.env.BROWSER_HARNESS_GITHUB_ENTERPRISE_HOSTS = previousEnterpriseHosts
    }

    const previousGhHostsPath = process.env.BROWSER_HARNESS_GH_HOSTS_PATH
    await mkdir(roots.workspaceRoot, { recursive: true })
    const ghHostsPath = join(roots.workspaceRoot, 'gh-hosts.yml')
    process.env.BROWSER_HARNESS_GH_HOSTS_PATH = ghHostsPath
    try {
      const beforeGhHostsFile = await buildBrowserHarnessSkillHint(
        roots,
        makeContext('https://github.internal.test/sandbox-technologies/inspector/pull/205'),
      )
      assert.doesNotMatch(beforeGhHostsFile, /## Browser Harness Site Skill: github\.com/)

      await writeFile(ghHostsPath, [
        'github.internal.test:',
        '  git_protocol: https',
        '  users:',
        '    test-user:',
        '  user: test-user',
        '',
      ].join('\n'), 'utf8')

      const afterGhHostsFile = await buildBrowserHarnessSkillHint(
        roots,
        makeContext('https://github.internal.test/sandbox-technologies/inspector/pull/205'),
      )
      assert.match(afterGhHostsFile, /## Browser Harness Site Skill: github\.com/)
      assert.match(afterGhHostsFile, /GH_HOST=<hostname>/)
    } finally {
      if (previousGhHostsPath === undefined) delete process.env.BROWSER_HARNESS_GH_HOSTS_PATH
      else process.env.BROWSER_HARNESS_GH_HOSTS_PATH = previousGhHostsPath
    }

    const figmaHint = await buildBrowserHarnessSkillHint(
      roots,
      makeContext('https://www.figma.com/design/abc/Brand?node-id=2-2747'),
    )

    assert.match(figmaHint, /## Browser Harness Site Skill: figma\.com/)
    assert.match(figmaHint, /# Figma/)
    assert.match(figmaHint, /Source skill path: .*radius\/assets\/default-skills\/figma\/SKILL\.md/)
    assert.match(figmaHint, /Reference files available next to this skill:[\s\S]*radius\/assets\/default-skills\/figma\/references\/dev-mode-read\.md/)
    assert.doesNotMatch(figmaHint, /# GitHub/)

    const linearHint = await buildBrowserHarnessSkillHint(
      roots,
      makeContext('https://linear.app/acme/issue/ISSUE-0'),
    )

    assert.match(linearHint, /## Browser Harness Site Skill: linear\.app/)
    assert.match(linearHint, /# Linear/)
    assert.match(linearHint, /Source skill path: .*radius\/assets\/default-skills\/linear\/SKILL\.md/)
    assert.doesNotMatch(linearHint, /# Figma/)
    assert.doesNotMatch(linearHint, /# GitHub/)

    const nonLinearHint = await buildBrowserHarnessSkillHint(
      roots,
      makeContext('https://linear.evil.com/acme/issue/ISSUE-0'),
    )
    assert.doesNotMatch(nonLinearHint, /## Browser Harness Site Skill: linear\.app/)
  })
})

test('browser harness skill hint resolves bundled site skills from explicit user intent', async () => {
  await withTempWorkspace(async (roots) => {
    const neutralContext = makeContext('https://example.com/')

    const neutralHint = await buildBrowserHarnessSkillHint(roots, neutralContext)
    assert.match(neutralHint, /## Browser Harness Site Skill Options/)
    assert.match(neutralHint, /- figma \(figma\.com\): Use for Figma design files/)
    assert.match(neutralHint, /- github \(github\.com\): Use for GitHub repositories/)
    assert.match(neutralHint, /- linear \(linear\.app\): Use for Linear issues/)
    assert.doesNotMatch(neutralHint, /## Browser Harness Site Skill:/)
    assert.doesNotMatch(neutralHint, /# Linear/)
    assert.doesNotMatch(neutralHint, /# GitHub/)
    assert.doesNotMatch(neutralHint, /# Figma/)

    const linearHint = await buildBrowserHarnessSkillHint(
      roots,
      neutralContext,
      'Use Linear to find ISSUE-0 and summarize its latest status.',
    )

    assert.match(linearHint, /## Browser Harness Site Skill: linear\.app/)
    assert.match(linearHint, /# Linear/)
    assert.doesNotMatch(linearHint, /# Figma/)
    assert.doesNotMatch(linearHint, /# GitHub/)

    const githubHint = await buildBrowserHarnessSkillHint(
      roots,
      neutralContext,
      'Review pr #265 and check the GitHub Actions run.',
    )

    assert.match(githubHint, /## Browser Harness Site Skill: github\.com/)
    assert.match(githubHint, /# GitHub/)
    assert.doesNotMatch(githubHint, /# Linear/)

    const figmaHint = await buildBrowserHarnessSkillHint(
      roots,
      neutralContext,
      'Use the Figma design-to-code workflow for the attached frame.',
    )

    assert.match(figmaHint, /## Browser Harness Site Skill: figma\.com/)
    assert.match(figmaHint, /# Figma/)
    assert.doesNotMatch(figmaHint, /# Linear/)

    const genericIssueHint = await buildBrowserHarnessSkillHint(
      roots,
      neutralContext,
      'Fix this issue in the current project.',
    )

    assert.match(genericIssueHint, /## Browser Harness Site Skill Options/)
    assert.doesNotMatch(genericIssueHint, /## Browser Harness Site Skill:/)
    assert.doesNotMatch(genericIssueHint, /# Linear/)
    assert.doesNotMatch(genericIssueHint, /# GitHub/)
    assert.doesNotMatch(genericIssueHint, /# Figma/)
  })
})

test('browser harness skill hint refreshes the system prompt after skills changes', async () => {
  await withTempWorkspace(async (roots) => {
    const initial = await buildBrowserHarnessSkillHint(roots, undefined)
    assert.match(initial, /persistent JavaScript workbench/)

    const radiusBrowserHome = process.env.RADIUS_HOME
    assert.ok(radiusBrowserHome)
    const harnessSkillDir = join(radiusBrowserHome, 'skills', 'radius-browser-harness')
    await mkdir(harnessSkillDir, { recursive: true })
    await writeFile(join(harnessSkillDir, 'SKILL.md'), [
      '---',
      'name: radius-browser-harness',
      'description: Updated hidden Radius system skill.',
      'hidden: true',
      'system: true',
      '---',
      '',
      'Updated harness prompt.',
      '',
    ].join('\n'), 'utf8')
    emitSkillsChanged()

    const refreshed = await buildBrowserHarnessSkillHint(roots, undefined)
    assert.match(refreshed, /Updated harness prompt/)
    assert.doesNotMatch(refreshed, /persistent JavaScript workbench/)
  })
})

test('browser run route inspection helpers keep crawls bounded and same-origin by default', () => {
  const options = normalizeBrowserRunInspectRoutesOptions({
    urls: ['/a', 'https://docs.example.com/b', 'https://elsewhere.example.com/c'],
    limit: 2,
  })

  assert.equal(options.sameOrigin, true)
  assert.equal(options.restoreStartUrl, true)
  assert.equal(options.waitUntil, 'domcontentloaded')
  assert.equal(options.limit, 2)

  assert.deepEqual(
    resolveBrowserRunInspectRouteUrls(
      options.urls,
      'https://docs.example.com/start',
      options.sameOrigin,
      options.limit,
    ),
    [
      'https://docs.example.com/a',
      'https://docs.example.com/b',
    ],
  )
})

test('browser harness tab identity does not alias hidden same-URL targets to the visible tab id', () => {
  const url = 'https://sso.gatech.edu/cas/login?service=https%3A%2F%2Fdegreeaudit.gatech.edu%2Flogin%2Fcas'
  const context: RadiusAgentHostBrowserHarnessContext = {
    ...makeContext(url),
    identity: {
      ...makeContext().identity,
      browserTabId: 5,
    },
    currentBrowserTab: {
      tabId: '5',
      title: 'GT | GT Login',
      url,
      favicon: 'https://sso.gatech.edu/favicon.ico',
    },
    openBrowserTabs: [{ tabId: '5', title: 'GT | GT Login', url, favicon: 'https://sso.gatech.edu/favicon.ico' }],
  }
  const hiddenTarget = {
    id: 17,
    getURL: () => url,
    getTitle: () => 'GT | GT Login',
  }
  const visibleTarget = {
    id: 5,
    getURL: () => 'https://api-4b6bfd4c.duosecurity.com/frame/v4/preauth/healthcheck',
    getTitle: () => 'Duo Security',
  }

  assert.equal(normalizeBrowserHarnessTab(context, hiddenTarget as never).browserTabId, null)
  assert.deepEqual(normalizeBrowserHarnessTab(context, visibleTarget as never), {
    id: 5,
    webContentsId: 5,
    targetId: 'wc:5',
    browserTabId: '5',
    url: 'https://api-4b6bfd4c.duosecurity.com/frame/v4/preauth/healthcheck',
    title: 'Duo Security',
  })

  const sameOriginTarget = {
    id: 5,
    getURL: () => 'https://sso.gatech.edu/cas/login/continue',
    getTitle: () => 'GT | Continue',
  }
  assert.equal(
    normalizeBrowserHarnessTab(context, sameOriginTarget as never).favicon,
    'https://sso.gatech.edu/favicon.ico',
  )
})

test('browser harness tab identity uses fork-native browser ids before WebContents ids', () => {
  const context: RadiusAgentHostBrowserHarnessContext = {
    ...makeContext('radius://chat/?id=test'),
    currentBrowserTab: {
      tabId: '1',
      browserTabId: '1',
      title: 'Chat',
      url: 'radius://chat/?id=test',
    },
    openBrowserTabs: [
      {
        tabId: '2',
        browserTabId: '2',
        title: 'X',
        url: 'https://x.com/',
        favicon: 'x-icon',
      },
      {
        tabId: '3',
        browserTabId: '3',
        title: 'Reddit',
        url: 'https://reddit.com/',
        favicon: 'reddit-icon',
      },
    ],
  }
  const xTarget = {
    id: 3,
    browserTabId: 2,
    getURL: () => 'https://x.com/',
    getTitle: () => 'X',
  }

  assert.deepEqual(normalizeBrowserHarnessTab(context, xTarget as never), {
    id: 3,
    webContentsId: 3,
    targetId: 'wc:3',
    browserTabId: '2',
    url: 'https://x.com/',
    title: 'X',
    favicon: 'x-icon',
  })
})

test('browser harness tab identity uses the session renderer identity across id namespaces', () => {
  const context: RadiusAgentHostBrowserHarnessContext = {
    ...makeContext('radius://chat/?id=test'),
    openBrowserTabs: [
      {
        tabId: '2',
        browserTabId: '3',
        title: 'X',
        url: 'https://x.com/',
        favicon: 'x-icon',
      },
      {
        tabId: '3',
        browserTabId: '4',
        title: 'Reddit',
        url: 'https://reddit.com/',
        favicon: 'reddit-icon',
      },
    ],
  }
  const xTarget = {
    id: 3,
    getURL: () => 'https://x.com/',
    getTitle: () => 'X',
  }
  setBrowserHarnessRendererTabIdentity(xTarget as never, {
    tabId: '2',
    browserTabId: '3',
  })

  assert.deepEqual(normalizeBrowserHarnessTab(context, xTarget as never), {
    id: 3,
    webContentsId: 3,
    targetId: 'wc:3',
    browserTabId: '3',
    url: 'https://x.com/',
    title: 'X',
    favicon: 'x-icon',
  })
})

test('browser harness refuses chat pages but allows newtab as a transient target', () => {
  // radius:// aliases radius:// — the chat-surface exclusion must hold
  // for both schemes or the agent could navigate its own chat UI.
  assert.equal(isChatSurfaceUrl('radius://chat/?id=chat%3Aabc'), true)
  assert.equal(isChatSurfaceUrl(buildRadiusCoreChatPageUrl('chat:abc')), true)
  assert.equal(isChatSurfaceUrl('radius://chat/'), false)
  assert.equal(isChatSurfaceUrl('radius://newtab/'), false)
  assert.equal(isChatSurfaceUrl('radius://chat/?id=chat%3Aabc'), true)
  assert.equal(isChatSurfaceUrl('radius://chat/'), false)
  assert.equal(isChatSurfaceUrl('radius://chat/'), false)
  assert.equal(isChatSurfaceUrl('https://example.com/'), false)
  assert.match(CHAT_SURFACE_TARGET_ERROR, /cannot target the chat page/)
})

test('browser harness service keeps resolved tab identity across navigation', async () => {
  const sessionSource = await readFile(
    join(repoRoot, 'radius/src/main/features/browser-harness/session/agent-browser-session.ts'),
    'utf8',
  )

  // Identity is the session's activePage: bound once, durable across
  // navigation and turns, self-healing on WebContents destruction. No
  // per-call cache keys, no turn-scoped maps.
  assert.match(sessionSource, /activePage: AgentPage \| null/)
  assert.match(sessionSource, /ensureActivePageWithInfo/)
  assert.match(sessionSource, /onDestroyed/)
  assert.doesNotMatch(sessionSource, /turnId/)
})

test('browser harness keeps fullscreen chat fullscreen when browser tools start browsing', async () => {
  const serviceSource = await readFile(
    join(repoRoot, 'radius/src/main/features/browser-harness/rpc/browser-harness-service.ts'),
    'utf8',
  )
  const nativeSource = await readOperationsAggregate()
  const runSource = await readFile(
    join(repoRoot, 'radius/src/main/features/browser-harness/operations/run.ts'),
    'utf8',
  )
  const sessionTabsSource = await readFile(
    join(repoRoot, 'radius/src/main/features/browser-harness/operations/session-tabs.ts'),
    'utf8',
  )
  const runtimeExtensionAggregate = await readRuntimeExtensionAggregate()

  assert.match(serviceSource, /case 'browser_navigate':/)
  assert.match(nativeSource, /parseBrowserNavigateInput/)
  // Target identity is the conversation session's activePage — operations
  // never run per-call cache/waterfall resolution. The goto error contract
  // (superseded-abort tolerance, genuine failures thrown) and the seeding
  // rules are covered behaviorally in agent-page.test.ts and
  // agent-browser-session.test.ts; this test only pins the wiring.
  assert.match(nativeSource, /browserSessions\.for\(context\)/)
  assert.doesNotMatch(nativeSource, /resolveTargetWebContents/)
  assert.doesNotMatch(nativeSource, /allowDisallowedInitialTarget/)
  assert.match(nativeSource, /ensureActivePageWithInfo\(context, \{[\s\S]*allowCreate: false,[\s\S]*groupTitle/)
  assert.match(nativeSource, /page\.goto\(url, \{ timeoutMs, label: 'browser_navigate' \}\)/)
  // browser_run reuses the durable session target — no chat-page fallback
  // fork, no second open path; user-code navigation shares goto.
  assert.match(runSource, /ensureActivePageWithInfo\(context, \{[\s\S]*allowCreate: false,[\s\S]*groupTitle/)
  assert.doesNotMatch(runSource, /isBrowserHarnessDisallowedTargetUrl/)
  assert.match(runSource, /gotoUrl: \(gotoTarget, gotoTimeoutMs, label, waitUntil\) => page\.goto\(/)
  assert.match(sessionTabsSource, /export function normalizedOpenedPage/)
  assert.match(runtimeExtensionAggregate, /export const BrowserNavigateParams: JsonSchema = \{/)
  assert.match(runtimeExtensionAggregate, /groupTitle[\s\S]*?only if this call must open a new agent-owned tab/)
  assert.match(runtimeExtensionAggregate, /Existing tabs keep their current tab and group layout/)
  assert.match(runtimeExtensionAggregate, /name: 'browser_navigate'/)
  assert.match(runtimeExtensionAggregate, /executeBrowserHarnessTool\('browser_navigate'/)
  assert.match(runtimeExtensionAggregate, /keeps? the chat full-screen/)
  assert.doesNotMatch(runtimeExtensionAggregate, /side-chat transition|cue.*side chat|moves? .*side chat/)
})

test('browser harness exposes the active native surface and keeps legacy RPC renderable', async () => {
  const serviceSource = await readFile(
    join(repoRoot, 'radius/src/main/features/browser-harness/rpc/browser-harness-service.ts'),
    'utf8',
  )
  const observationSource = await readFile(
    join(repoRoot, 'radius/src/main/features/browser-harness/operations/browser-harness-observation.ts'),
    'utf8',
  )
  const nativeSource = await readOperationsAggregate()
  const browserPageSessionSource = await readBrowserPageSessionAggregate()
  const observeOpsSource = await readFile(
    join(repoRoot, 'radius/src/main/features/browser-harness/operations/browser-harness-observe-ops.ts'),
    'utf8',
  )
  const inputSource = await readFile(
    join(repoRoot, 'radius/src/main/features/browser-harness/operations/browser-harness-inputs.ts'),
    'utf8',
  )
  const workspaceSource = await readFile(
    join(repoRoot, 'radius/src/main/features/browser-harness/workspace/workspace.ts'),
    'utf8',
  )
  const browserHarnessPrompt = await readFile(
    join(repoRoot, 'radius/assets/default-skills/radius-browser-harness/SKILL.md'),
    'utf8',
  )
  const runtimeExtensionAggregate = await readRuntimeExtensionAggregate()
  for (const method of [
    'browser_observe',
    'browser_navigate',
    'browser_tabs',
    'browser_claim_tab',
    'browser_run',
    'browser_save_skill',
  ]) {
    assert.match(runtimeExtensionAggregate, new RegExp(`name: '${method}'`))
  }
  assert.doesNotMatch(runtimeExtensionAggregate, /name: 'done'/)

  for (const method of [
    'browser_state',
    'browser_screenshot',
    'browser_visible_dom',
    'browser_click',
    'browser_double_click',
    'browser_copy',
    'browser_paste',
    'browser_move',
    'browser_drag',
    'browser_type',
    'browser_keypress',
    'browser_scroll',
    'browser_clipboard_read_text',
    'browser_clipboard_write_text',
    'browser_clipboard_read',
    'browser_clipboard_write',
    'browser_dom_click',
    'browser_dom_double_click',
    'browser_dom_scroll',
    'browser_dom_keypress',
    'browser_dom_type',
    'browser_wait',
  ]) {
    assert.match(serviceSource, new RegExp(`case '${method}':`))
    assert.doesNotMatch(runtimeExtensionAggregate, new RegExp(`name: '${method}'`))
  }

  assert.match(workspaceSource, /BROWSER_HARNESS_SYSTEM_SKILL_ID = 'radius-browser-harness'/)
  assert.match(workspaceSource, /stripSkillFrontmatter/)
  assert.match(workspaceSource, /loadBrowserHarnessAgentPrompt/)
  assert.match(workspaceSource, /formatSiteSkillOptions/)
  assert.match(browserHarnessPrompt, /Browser tools: browser_observe, browser_navigate, browser_tabs, browser_claim_tab, browser_run, browser_save_skill, done/)
  assert.match(browserHarnessPrompt, /web_search is available for current and factual information/)
  assert.match(browserHarnessPrompt, /Figma, GitHub, and Linear browser site skills are always visible as Browser Harness resolver options/)
  assert.match(browserHarnessPrompt, /tools:\n {2}- browser_observe[\s\S]* {2}- figma_copy_svg/)
  assert.match(browserHarnessPrompt, /## Sharing progress updates/)
  assert.match(browserHarnessPrompt, /Use existing browser authentication when available/)
  assert.match(browserHarnessPrompt, /tab\.query\.searchPage/)
  assert.match(browserHarnessPrompt, /tab\.query\.findText/)
  assert.match(browserHarnessPrompt, /tab\.query\.findElements/)
  assert.match(serviceSource, /case 'browser_observe':/)
  assert.match(nativeSource, /parseBrowserObserveInput/)
  assert.match(nativeSource, /resolveBrowserRunActionTraceMode/)
  assert.match(nativeSource, /INSPECTOR_AGENT_HARNESS === '1' \? 'evidence' : 'off'/)
  // The CDP capture goes through the page session (held in a local so the
  // letterbox clip can read its emulation state first).
  assert.match(observeOpsSource, /const session = getBrowserPageSession\(wc\)[\s\S]*session\.captureScreenshot\(/)
  assert.match(observeOpsSource, /wc\.capturePage\(surfaceRect\)/)
  assert.match(observeOpsSource, /deviceScaleFactor/)
  assert.match(observeOpsSource, /buffer\.toString\('base64'\)/)
  assert.match(observeOpsSource, /buildBrowserHarnessObservation/)
  assert.match(observationSource, /getBrowserPageSession\(wc\)\.observe/)
  assert.match(nativeSource, /summarizeBrowserHarnessActionDelta/)
  assert.match(nativeSource, /targetDelta/)
  assert.match(nativeSource, /captureTargetDeltaAround/)
  assert.match(nativeSource, /targetId/)
  assert.match(observeOpsSource, /getVisibleDom/)
  assert.match(observationSource, /BrowserHarnessObservation/)
  assert.match(observationSource, /BrowserHarnessControl/)
  assert.match(observationSource, /BrowserHarnessActionDelta/)
  assert.doesNotMatch(observationSource, /executeJavaScript|buildObservationExpression/)
  assert.match(browserPageSessionSource, /getBoundingClientRect/)
  assert.match(browserPageSessionSource, /valueSummary/)
  assert.match(browserPageSessionSource, /sensitivePattern/)
  assert.match(browserPageSessionSource, /aria-expanded/)
  assert.match(browserPageSessionSource, /aria-selected/)
  assert.match(browserPageSessionSource, /aria-checked/)
  assert.match(browserPageSessionSource, /role="combobox"/)
  assert.match(browserPageSessionSource, /role="listbox"/)
  assert.match(browserPageSessionSource, /role="menu"/)
  assert.match(browserPageSessionSource, /role="dialog"/)
  assert.match(browserPageSessionSource, /role="status"/)
  assert.match(browserPageSessionSource, /node_id: nodeIdFor\(node\)/)
  assert.match(browserPageSessionSource, /redacted: true/)
  assert.match(browserPageSessionSource, /Input\.dispatchMouseEvent/)
  assert.match(browserPageSessionSource, /DOM\.getBoxModel/)
  assert.match(serviceSource, /case 'browser_drag':/)
  assert.match(serviceSource, /case 'browser_tabs':/)
  assert.match(serviceSource, /case 'browser_claim_tab':/)
  assert.match(nativeSource, /wc\.copy\(\)/)
  assert.match(nativeSource, /wc\.paste\(\)/)
  assert.match(nativeSource, /electronClipboard\.readText\(\)/)
  assert.match(nativeSource, /electronClipboard\.writeText\(text\)/)
  assert.match(nativeSource, /electronClipboard\.write\(items\)/)
  assert.doesNotMatch(nativeSource, /clipboard\.readHTML\(\)|clipboard\.readRTF\(\)|clipboard\.readImage\(\)/)
  assert.match(nativeSource, /browser_dom_click/)
  assert.match(nativeSource, /getBrowserPageSession\(wc\)\.insertText\(text\)/)
  assert.doesNotMatch(nativeSource, /domNodeRectExpression|domNodeScrollExpression/)
  assert.doesNotMatch(nativeSource, /wc\.sendInputEvent|wc\.executeJavaScript|wc\.insertText/)
  assert.match(inputSource, /ControlOrMeta/i)
  assert.match(nativeSource, /document\.readyState/)
  assert.doesNotMatch(nativeSource, /allowDisallowedInitialTarget: true \}\)\n\s*const viewport/)
  assert.match(runtimeExtensionAggregate, /redactedBrowserHarnessValue/)
  assert.match(runtimeExtensionAggregate, /\[image data omitted\]/)
  assert.match(browserHarnessPrompt, /Use existing browser authentication when available/)
})

test('browser harness run VM exposes persistent Playwright-shaped workbench primitives', async () => {
  const nativeSource = await readOperationsAggregate()
  const runtimeSource = await readUserRuntimeAggregate()
  const browserPageSessionSource = await readBrowserPageSessionAggregate()
  const runtimeSessionSource = await readFile(
    join(repoRoot, 'radius/src/main/features/browser-harness/user-runtime/sandbox/session.ts'),
    'utf8',
  )
  const runtimeWebPrimitivesSource = await readFile(
    join(repoRoot, 'radius/src/main/features/browser-harness/user-runtime/sandbox/web-primitives.ts'),
    'utf8',
  )
  const runtimeInputSource = await readFile(
    join(repoRoot, 'radius/src/main/features/browser-harness/user-runtime/inputs.ts'),
    'utf8',
  )
  const runtimeNativeInputSource = await readFile(
    join(repoRoot, 'radius/src/main/features/browser-harness/user-runtime/native-input.ts'),
    'utf8',
  )
  const runtimeCapabilitiesSource = await readFile(
    join(repoRoot, 'radius/src/main/features/browser-harness/user-runtime/capabilities.ts'),
    'utf8',
  )
  const runtimeClipboardSource = await readFile(
    join(repoRoot, 'radius/src/main/features/browser-harness/user-runtime/facades/clipboard.ts'),
    'utf8',
  )
  const browserHarnessPrompt = await readFile(
    join(repoRoot, 'radius/assets/default-skills/radius-browser-harness/SKILL.md'),
    'utf8',
  )
  const chatTurnServiceSource = await readFile(
    join(repoRoot, 'radius/src/main/lib/chat/chat-turn-service.ts'),
    'utf8',
  )
  const runtimeExtensionAggregate = await readRuntimeExtensionAggregate()

  assert.match(nativeSource, /runBrowserHarnessCode/)
  assert.match(runtimeSessionSource, /createContext/)
  assert.match(runtimeSessionSource, /browserRunSessions/)
  assert.match(runtimeSource, /runInContext\(session\.vmContext/)
  assert.match(runtimeSessionSource, /BrowserRunSandboxTimers/)
  assert.match(runtimeSource, /createPlaywrightFacade/)
  assert.match(runtimeSource, /inspectBrowserRunPage/)
  assert.match(runtimeSource, /inspectRoutes/)
  assert.match(runtimeSource, /url: \(\) => wc\.getURL\(\)/)
  assert.match(runtimeSource, /getURL: \(\) => wc\.getURL\(\)/)
  assert.match(runtimeSource, /tab\.playwright\.waitForLoadState/)
  assert.match(runtimeSource, /tab\.query/)
  assert.match(runtimeSource, /createBrowserRunQueryFacade/)
  assert.match(runtimeSource, /createRadiuswrightFacade/)
  assert.match(runtimeSource, /tab\.radiuswright/)
  assert.match(runtimeSource, /selectModernControlOption/)
  assert.match(runtimeSource, /expectPopup/)
  assert.match(runtimeSource, /dragAndDrop/)
  assert.match(runtimeSource, /agent/)
  assert.match(runtimeSource, /browsers/)
  assert.match(runtimeSource, /capabilities: tabCapabilities/)
  assert.match(runtimeSource, /BROWSER_RUN_TAB_CAPABILITIES/)
  assert.match(runtimeCapabilitiesSource, /guardrails/)
  assert.match(runtimeNativeInputSource, /sendDragToWebContents/)
  assert.match(runtimeClipboardSource, /createBrowserRunClipboardFacade/)
  assert.match(runtimeSource, /options\.getObservation/)
  assert.match(runtimeSource, /options\.captureTargetDelta/)
  assert.match(runtimeSource, /targetId: `wc:\$\{wc\.id\}`/)
  assert.match(runtimeSource, /isRegExpLike/)
  assert.match(runtimeSource, /namePattern/)
  assert.match(browserHarnessPrompt, /do not call browser_tabs or browser_claim_tab just to confirm/)
  assert.match(browserHarnessPrompt, /Create new Radius tabs with the `radius` CLI/)
  assert.match(browserHarnessPrompt, /radius group create "Task title" --tab "\$RADIUS_TAB_ID"/)
  assert.match(browserHarnessPrompt, /radius tab open "\$url" --group "\$group_id" --background/)
  assert.match(browserHarnessPrompt, /Existing normal and pinned groups are reused as-is/)
  assert.match(browserHarnessPrompt, /Browser-use agents cannot foreground tabs/)
  assert.match(browserHarnessPrompt, /leave the tab backgrounded, release it/)
  assert.doesNotMatch(browserHarnessPrompt, /Use browser\.tabs\.focus/)
  assert.match(browserHarnessPrompt, /Do not rename, regroup, or move an existing group/)
  assert.match(browserHarnessPrompt, /preserve its current tab and group layout/)
  assert.match(runtimeExtensionAggregate, /BrowserRunParams[\s\S]*?groupTitle/)
  assert.match(browserHarnessPrompt, /Tabs under agent control are released automatically when your turn ends/)
  assert.match(browserHarnessPrompt, /including newly opened task-group tabs/)
  assert.match(chatTurnServiceSource, /emitHostEffect\(\{ type: 'ended', requestId: active\.requestId/)
  const desktop = await readFile(join(repoRoot, 'radius/src/main/lib/chat/chat-turn-runtime.ts'), 'utf8')
  assert.match(desktop, /browserSessions\.peek\(context\)\?\.releaseAgentControlledTabsAtTurnEnd\(context\)/)
  assert.match(desktop, /radiusAutomationEnvironment/)
  assert.match(desktop, /access: 'agent'/)
  assert.match(desktop, /tabId: encodeTabId\(nativeTabId\)/)
  assert.match(browserHarnessPrompt, /Use tab\.radiuswright\.selectOption/)
  assert.match(browserHarnessPrompt, /avoid spending a turn narrating DOM-topology guesses/)
  assert.match(runtimeSource, /parseBrowserRunLocatorSelector/)
  assert.match(runtimeSource, /function locatorActionSucceeded/)
  assert.match(runtimeSource, /\(result as Record<string, unknown>\)\.ok === false/)
  assert.match(runtimeSource, /:has-text/)
  assert.match(runtimeSource, /startsWith\('text='\)/)
  assert.match(runtimeSource, /createBrowserRunLocator/)
  assert.match(runtimeSource, /createBrowserRunFrameLocator/)
  assert.match(runtimeSource, /frameLocator/)
  assert.match(browserPageSessionSource, /queryAllDeep/)
  assert.match(browserPageSessionSource, /shadowRoot/)
  assert.match(browserPageSessionSource, /observe/)
  assert.match(browserPageSessionSource, /valuePattern/)
  assert.match(browserPageSessionSource, /frameElement/)
  assert.match(browserPageSessionSource, /strict mode violation: locator matched/)
  assert.match(browserPageSessionSource, /element is not visible/)
  assert.match(browserPageSessionSource, /element is not enabled/)
  assert.match(browserPageSessionSource, /element does not have a clickable bounding box/)
  assert.match(browserPageSessionSource, /element does not receive pointer events at the click point/)
  assert.match(runtimeSource, /scrollIntoViewIfNeeded/)
  assert.match(browserPageSessionSource, /scrollNodeIntoViewIfNeeded/)
  assert.match(browserPageSessionSource, /Page\.addScriptToEvaluateOnNewDocument/)
  assert.match(browserPageSessionSource, /Page\.createIsolatedWorld/)
  assert.match(browserPageSessionSource, /Page\.captureScreenshot/)
  assert.match(browserPageSessionSource, /Page\.setLifecycleEventsEnabled/)
  assert.match(browserPageSessionSource, /Target\.attachedToTarget/)
  assert.match(runtimeSource, /getByRole/)
  assert.match(runtimeSource, /getByText/)
  assert.match(runtimeSource, /dom_cua/)
  assert.match(runtimeInputSource, /parseBrowserRunClickInput/)
  assert.match(runtimeSessionSource, /createBrowserRunTimers/)
  assert.match(runtimeSessionSource, /setTimeout: safeSetTimeout/)
  assert.match(runtimeSessionSource, /createBrowserRunWebPrimitives/)
  assert.match(runtimeWebPrimitivesSource, /AbortController: globalThis\.AbortController/)
  assert.doesNotMatch(runtimeWebPrimitivesSource, /globalThis\.fetch/)
  assert.match(runtimeSource, /createBrowserRunPageFetch/)
  assert.match(runtimeSource, /fetch: browserFetch/)
  assert.match(runtimeSource, /actionTraceMode = options\.actionTraceMode \?\? 'off'/)
  assert.match(runtimeSource, /shouldRecordActionTrace = actionTraceMode !== 'off'/)
  assert.match(runtimeSource, /shouldCaptureActionEvidence = actionTraceMode === 'evidence'/)
  assert.match(runtimeSource, /\.\.\.\(shouldRecordActionTrace \? \{ actionTrace: \[\.\.\.actionTrace\], actionTraceDropped \} : \{\}\)/)
  assert.match(runtimeSource, /safeDomSummary: \(\) => options\.getDomSummary\(\)/)
  assert.match(runtimeSource, /sleep: sleepFn/)
  // tab.url()/tab.title() are async so `.then`/`.catch` chaining works like the rest of tab.*
  assert.match(runtimeSource, /url: async \(\) => wc\.getURL\(\)/)
  assert.match(runtimeSource, /title: async \(\) => wc\.getTitle\(\)/)
  // tab.playwright.evaluate waits for a parsed document so agent `document.body.*` reads don't hit a transient null
  assert.match(runtimeSource, /waitForEvaluableDocument\(wc\)/)
  assert.match(runtimeSource, /document\.readyState !== "loading" && !!document\.body/)
  // keypress accepts the bare-string form, consistent with scroll's positional form
  assert.match(runtimeInputSource, /if \(typeof input === 'string'\) \{/)
  assert.match(browserHarnessPrompt, /persistent JavaScript workbench/)
  assert.match(browserHarnessPrompt, /tab\.radiuswright\.selectOption/)
  assert.match(browserHarnessPrompt, /tab\.radiuswright\.expectPopup/)
  assert.match(browserHarnessPrompt, /tab\.playwright/)
  assert.match(browserHarnessPrompt, /frameLocator/)
  assert.match(browserHarnessPrompt, /auto-scroll/)
  assert.match(browserHarnessPrompt, /globalThis\.\*/)
  assert.match(browserHarnessPrompt, /fetch/)
  assert.match(runtimeExtensionAggregate, /AbortController/)
  assert.match(browserHarnessPrompt, /sleep/)
  assert.match(browserHarnessPrompt, /Never read or return hidden input values/)
})
