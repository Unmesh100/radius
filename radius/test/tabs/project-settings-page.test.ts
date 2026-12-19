import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

import {
  normalizeProjectSettingsState,
} from '../../src/renderer/internal-pages/project-settings/project-settings-state.ts'
import { deriveProjectSettingsTabDisplayMetadata } from '../../src/renderer/features/tabs/lib/project-settings-tab-display-metadata.ts'
import {
  buildRadiusCoreProjectSettingsPageUrl,
  PROJECT_SETTINGS_SECTION_IDS,
} from '../../src/shared/internal-pages/urls.ts'

const repoRoot = resolve(import.meta.dirname, '..', '..')
const menuModelSource = readFileSync(resolve(repoRoot, 'src/main/features/tabs/tab-context-menu-model.ts'), 'utf8')
const sidebarSource = readFileSync(resolve(repoRoot, 'src/renderer/features/tabs/components/tabs-sidebar.tsx'), 'utf8')
const pageSource = readFileSync(resolve(repoRoot, 'src/renderer/internal-pages/project-settings/main.tsx'), 'utf8')
const syncSource = readFileSync(
  resolve(repoRoot, 'src/renderer/internal-pages/project-settings/use-project-settings-sync.ts'),
  'utf8',
)
const openButtonSource = readFileSync(
  resolve(repoRoot, 'src/renderer/internal-pages/project-settings/open-shared-settings-button.tsx'),
  'utf8',
)

test('project section menu opens the restorable project settings surface', () => {
  assert.match(
    menuModelSource,
    /if \(request\.sectionId\) \{(?:(?!\} else if)[\s\S])*items\.push\(actionItem\('open-project-settings', t\('contextMenu\.tab\.projectSettings'\)\)\)/,
    'project section menus should offer Settings as the open-project-settings action',
  )
  assert.match(sidebarSource, /result\.action === 'open-project-settings'/)
  assert.match(sidebarSource, /buildRadiusCoreProjectSettingsPageUrl\(\{[\s\S]*projectPath: section\.rootPath/)
  assert.match(sidebarSource, /parseProjectSettingsPageUrl\(tab\.url\)/)
  assert.match(sidebarSource, /addTabToGroupRightForSidebar\(targetGroupId/)
})

test('project settings page exposes only environment, git, and scripts', () => {
  assert.deepEqual(PROJECT_SETTINGS_SECTION_IDS, ['environment', 'git', 'scripts'])
  for (const section of PROJECT_SETTINGS_SECTION_IDS) {
    assert.match(pageSource, new RegExp(`id: '${section}'`))
  }
  assert.doesNotMatch(pageSource, /id: 'actions'|id: 'misc'/)
  assert.doesNotMatch(pageSource, /<aside className="project-settings__sidebar"/)
  assert.doesNotMatch(pageSource, /<h2>/)
  assert.match(pageSource, /className="project-settings__page-header"/)
  assert.match(pageSource, /<nav aria-label="Project settings">/)
  assert.match(pageSource, /aria-labelledby=\{`project-settings-tab-\$\{activeSection\}`\}/)
  assert.match(pageSource, /Add environment variable/)
  assert.match(pageSource, /Files to copy/)
  assert.match(openButtonSource, /Open \{filename\}/)
  assert.match(openButtonSource, /PreferredEditorIcon editor=\{openApp\}/)
  assert.match(openButtonSource, /aria-haspopup="menu"/)
  assert.match(pageSource, /OpenSharedSettingsButton/)
  assert.doesNotMatch(pageSource, /Open shared file/)
  assert.match(pageSource, /Branch new worktrees from/)
  assert.match(pageSource, /function BaseRefPicker/)
  assert.match(pageSource, /placeholder="Find or choose a branch\.\.\."/)
  assert.match(pageSource, /role="listbox"/)
  assert.match(pageSource, /Auto-detect from \$\{remoteName\}\/HEAD/)
  assert.doesNotMatch(pageSource, /<select/)
  assert.match(pageSource, /projectGit\.status\(\{ projectPath: payload\.projectPath \}\)/)
  assert.match(pageSource, /Archive script/)
  assert.match(pageSource, /Run scripts/)
})

test('project settings tab uses a stable title, gear favicon, and project description', () => {
  const metadata = deriveProjectSettingsTabDisplayMetadata(
    buildRadiusCoreProjectSettingsPageUrl({
      projectPath: '/Users/alice/work/inspector-monorepo',
      projectLabel: 'inspector-monorepo',
    }),
    { faviconTheme: 'dark' },
  )

  assert.equal(metadata?.displayTitle, 'Project Settings')
  assert.equal(metadata?.hoverPreviewText, 'inspector-monorepo')
  assert.equal(metadata?.faviconTheme, 'dark')
  assert.match(metadata?.faviconOverride ?? '', /^data:image\/svg\+xml/)
  assert.match(decodeURIComponent(metadata?.faviconOverride ?? ''), /<circle cx="12" cy="12" r="3"/)
})

test('project settings state is project-scoped and rejects malformed rows', () => {
  assert.deepEqual(normalizeProjectSettingsState({
    environmentVariables: [
      { id: 'env-1', name: 'API_KEY', value: 'secret', secret: true },
      { id: '', name: 'INVALID', value: 'ignored' },
    ],
    envFiles: [{ id: 'file-1', path: '.env.local' }],
    actions: [{ id: 'action-1', label: 'Test', command: 'pnpm test' }],
    git: { baseBranch: 'main' },
    scripts: { setup: 'pnpm install', run: 'pnpm dev' },
  }), {
    environmentVariables: [{ id: 'env-1', name: 'API_KEY', value: 'secret', secret: true }],
    filesToCopy: ['.env.local'],
    git: {
      baseRef: 'main',
      deleteBranchOnArchive: false,
      pushAutoSetupRemote: true,
      remote: 'origin',
    },
    scripts: {
      archive: '',
      runScripts: [
        { id: 'action-1', name: 'Test', command: 'pnpm test' },
      ],
      setup: 'pnpm install',
    },
  })
})

test('environment form imports one batch through the existing local-settings save path', () => {
  assert.match(pageSource, /<EnvironmentVariableForm onAdd=\{addVariables\}/)
  assert.match(pageSource, /environmentVariables: mergeEnvironmentEntries\(previous\.environmentVariables, entries, secret/)
  assert.match(pageSource, /setRevealedIds\(new Set\(\)\)/)
  assert.match(pageSource, /useProjectSettingsSync\(settingsApi, /)
  assert.match(syncSource, /api\.updateLocal\(\{ projectPath, settings: next \}\)/)
})
