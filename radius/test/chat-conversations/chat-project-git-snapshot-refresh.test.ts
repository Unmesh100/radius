import { readChatPageSource } from '../helpers/chat-page-source.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

const repoRoot = resolve(import.meta.dirname, '../..')

test('project git changes refresh chat snapshots using the latest bridge dependencies', () => {
  const source = readFileSync(
    resolve(repoRoot, 'src/renderer/features/tabs/hooks/chat-command-bridge.ts'),
    'utf8',
  )
  const subscriptionStart = source.indexOf(
    'commandCleanups.push(subscribeProjectGitSurfaceStatus((projectPath) => {',
  )
  const subscriptionEnd = source.indexOf(
    'const postTerminalToggleToInternalPage',
    subscriptionStart,
  )

  assert.notEqual(subscriptionStart, -1, 'project-git snapshot subscription must be installed')
  assert.notEqual(subscriptionEnd, -1, 'project-git snapshot subscription must have a stable boundary')

  const subscriptionSource = source.slice(subscriptionStart, subscriptionEnd)
  assert.match(
    subscriptionSource,
    /const extras = getDeps\(\)\.getBrowserTabExtras\(/,
    'the long-lived subscriber must read the latest tab bindings from bridge dependencies',
  )
  assert.match(
    subscriptionSource,
    /getBrowserTabExtras\(selected\.browserTabId \?\? activeTab\?\.tabId \?\? -1\)/,
  )
  assert.match(subscriptionSource, /sendChatSnapshot\(/)
})

test('chat branch controls prefer a resolved workflow status over a stale surface snapshot', () => {
  const workflowSource = readFileSync(
    resolve(repoRoot, 'src/renderer/features/project-git/hooks/use-project-git-branch-workflow.ts'),
    'utf8',
  )
  const chatPageSource = readChatPageSource('use-chat-project.tsx', 'use-chat-page-bridge.ts')
  const dropdownSource = readFileSync(
    resolve(repoRoot, 'src/renderer/features/chat/components/chat-branch-dropdown.tsx'),
    'utf8',
  )

  assert.match(workflowSource, /const hasResolvedBranchStatus = projectBranchState !== null/)
  assert.match(workflowSource, /hasResolvedBranchStatus,[\s\S]*currentBranch,/)
  assert.match(
    chatPageSource,
    /const composerBranchName = hasResolvedBranchStatus[\s\S]*\? currentBranch[\s\S]*: hasResolvedSurfaceBranch\s*\? surfaceGit\.currentBranch/,
  )
  assert.match(
    dropdownSource,
    /projectGit !== undefined && fallbackBranchName !== undefined[\s\S]*\? hasResolvedBranchStatus[\s\S]*\? currentBranch[\s\S]*: fallbackBranch/,
  )
})

test('chat branch controls show the requested branch while checkout is pending', () => {
  const workflowSource = readFileSync(
    resolve(repoRoot, 'src/renderer/features/project-git/hooks/use-project-git-branch-workflow.ts'),
    'utf8',
  )
  const chatPageSource = readChatPageSource('use-chat-project.tsx', 'use-chat-page-bridge.ts')
  const dropdownSource = readFileSync(
    resolve(repoRoot, 'src/renderer/features/chat/components/chat-branch-dropdown.tsx'),
    'utf8',
  )
  const stylesSource = readFileSync(
    resolve(repoRoot, 'src/renderer/shared/styles/browser-shell.css'),
    'utf8',
  )

  assert.match(workflowSource, /const isSwitchingBranch = activePendingBranchName !== null/)
  assert.match(
    workflowSource,
    /pendingBranchRef\.current !== null[\s\S]*activeBranchOperationRequestIdRef\.current !== 0/,
    'the workflow must reject duplicate checkout requests while one is pending',
  )
  assert.match(
    chatPageSource,
    /const branchTriggerLabel = pendingBranchName[\s\S]*\? `Switching to \$\{pendingBranchName\}…`[\s\S]*: composerBranchName \?\? \(!hasResolvedBranchStatus && !hasResolvedSurfaceBranch && matchesCreationProject\s*\? creationBranchLabel\(chatCreationSeed\) : null\) \?\? BRANCH_TRIGGER_LABEL_FALLBACK/,
  )
  assert.match(chatPageSource, /aria-busy=\{\(isBranchControlLoading \|\| isSwitchingBranch\) \|\| undefined\}/)
  assert.match(chatPageSource, /const isBranchControlDisabled = isWorktreeUnavailable \|\| isSwitchingBranch/)
  assert.match(chatPageSource, /disabled=\{isBranchControlDisabled\}/)
  assert.match(chatPageSource, /className="newtab-branch-control-spinner"/)
  assert.match(
    dropdownSource,
    /const triggerLabel = lifecycleStatus === 'loading'[\s\S]*: activePendingBranchName[\s\S]*\? `Switching to \$\{activePendingBranchName\}…`[\s\S]*: displayBranch \?\? BRANCH_TRIGGER_LABEL_FALLBACK/,
  )
  assert.match(dropdownSource, /className="browser-shell-chat-branch-trigger-spinner"/)
  assert.match(dropdownSource, /'Unable to switch branches\.'/)
  assert.match(stylesSource, /@keyframes project-git-branch-switch-spin/)
})

test('chat branch state cannot cross project boundaries before effects reset', () => {
  const workflowSource = readFileSync(
    resolve(repoRoot, 'src/renderer/features/project-git/hooks/use-project-git-branch-workflow.ts'),
    'utf8',
  )
  const chatPageSource = readChatPageSource('use-chat-project.tsx', 'use-chat-page-bridge.ts')
  const dropdownSource = readFileSync(
    resolve(repoRoot, 'src/renderer/features/chat/components/chat-branch-dropdown.tsx'),
    'utf8',
  )

  assert.match(
    workflowSource,
    /const scopedBranchState = branchState\?\.projectPath === projectPath[\s\S]*\? branchState\.response[\s\S]*: null/,
    'cached workflow status must be synchronously scoped to the current project',
  )
  assert.match(
    workflowSource,
    /requestProjectPathByIdRef\.current\.set\(requestId, projectPath\)/,
    'each async branch request must retain the project that originated it',
  )
  assert.match(
    workflowSource,
    /requestProjectPath !== undefined[\s\S]*\? requestProjectPath !== projectPath[\s\S]*: !responseMatchesProjectPath/,
    'responses from a previous project must be ignored after the active project changes',
  )
  assert.match(
    dropdownSource,
    /status\?\.success && status\.projectPath === projectPath[\s\S]*\? status[\s\S]*: null/,
    'host-rendered chat controls must not display cached status from another project',
  )
  assert.match(
    chatPageSource,
    /const hasResolvedSurfaceBranch = surfaceGit\?\.status === 'ready'[\s\S]*?composerProjectPath \? surfaceGit\.projectPath === composerProjectPath[\s\S]*?matchesCreationProject[\s\S]*?chatCreationScopeKey\(surfaceGit\.projectPath\) === chatCreationSeed\?\.project\?\.scopeKey/,
    'snapshot fallback status must belong to the currently attached project',
  )
})
