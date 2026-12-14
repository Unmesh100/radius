import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { resolveChatReviewDiffTarget } from '../../src/shared/chat/review-diff-target.ts'
import {
  MAX_SPLIT_URL_LENGTH,
  buildRadiusCoreProjectGitDiffPageUrl,
  parseProjectGitDiffPageUrl,
} from '../../src/shared/internal-pages/urls.ts'

const CHAT_SURFACE_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/chat/components/chat-surface.tsx'),
  'utf8',
)
const BRIDGE = readFileSync(join(process.cwd(), 'src/renderer/features/tabs/hooks/chat-command-bridge.ts'), 'utf8')
const INTERNAL_CHAT_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/internal-pages/chat/use-chat-transcript.tsx'),
  'utf8',
)
const INTERNAL_DIFFS_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/internal-pages/diffs/main.tsx'),
  'utf8',
)
const LIVE_TURN_PUBLISHER_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/chat/host/project-git-diff-live-turn-publisher.ts'),
  'utf8',
)
const LIVE_TURN_RELAY_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/tabs/runtime/renderer-project-git-diff-live-turn-service.ts'),
  'utf8',
)
const CHAT_TURN_SERVICE_SOURCE = readFileSync(
  join(process.cwd(), 'src/main/lib/chat/chat-turn-service.ts'),
  'utf8',
)

test('review diff navigation fits the split URL limit after URL encoding', () => {
  const review = {
    projectPath: '/repo/app',
    initialFilePath: 'src/index.ts',
    conversationId: 'conversation-1',
    turnId: 'turn-1',
    turnIndex: 4,
    turnFiles: [{
      path: 'src/index.ts',
      additions: 1,
      deletions: 0,
      diffContent: `@@ -0,0 +1 @@\n+${'λ'.repeat(4_000)}\n`,
    }],
  }

  const url = buildRadiusCoreProjectGitDiffPageUrl(review)
  assert.ok(url.length <= MAX_SPLIT_URL_LENGTH, `Review URL is ${url.length} characters`)
  const payload = parseProjectGitDiffPageUrl(url)
  assert.equal(payload?.projectPath, review.projectPath)
  assert.equal(payload?.initialFilePath, review.initialFilePath)
  assert.equal(payload?.conversationId, review.conversationId)
  assert.equal(payload?.turnId, review.turnId)
  assert.equal(payload?.turnIndex, review.turnIndex)
  assert.equal(payload?.turnFiles, undefined)
})

test('chat file review opens the last-turn diff in a split tab', () => {
  assert.match(CHAT_SURFACE_SOURCE, /buildRadiusCoreProjectGitDiffPageUrl/)
  assert.match(CHAT_SURFACE_SOURCE, /kind: 'internal-split', url: buildRadiusCoreProjectGitDiffPageUrl/)
  assert.match(INTERNAL_CHAT_SOURCE, /const turnId = context\.turnId \?\? context\.run\.turnId \?\? null/)
  assert.match(INTERNAL_CHAT_SOURCE, /onReviewFileChanges=\{canOpenReviewDiff \? handleReviewFileChanges : undefined\}/)
  assert.match(INTERNAL_CHAT_SOURCE, /type: 'open-review-diff'/)
  assert.match(BRIDGE, /const sourceTabId = getTab\(\)\?\.tabId \?\? browserTabId/)
  assert.match(BRIDGE, /const diffUrl = buildRadiusCoreProjectGitDiffPageUrl\(\{[\s\S]*?conversationId,[\s\S]*?turnId,[\s\S]*?initialFilePath,/)
  assert.match(BRIDGE, /target: \{ kind: 'internal-split', url: diffUrl \}/)
  assert.match(BRIDGE, /postReviewDiffTurnFilesToSplit\(tabId,/)
  assert.doesNotMatch(INTERNAL_CHAT_SOURCE, /canOpenReviewDiffDrawer|useOptionalProjectGitDiffDock/)
})

test('chat file review emits debug logs around target resolution and split open', () => {
  assert.match(INTERNAL_CHAT_SOURCE, /debugChatSend\('review-diff:handler-state'/)
  assert.match(INTERNAL_CHAT_SOURCE, /debugChatSend\('review-diff:click'/)
  assert.match(BRIDGE, /logChatSendDebug\('chat-bridge:review-diff-open'/)
  assert.match(BRIDGE, /logChatSendDebug\('chat-bridge:review-diff-split-result'/)
})

test('open last-turn diff follows host-owned completed file-change turns', () => {
  assert.doesNotMatch(INTERNAL_CHAT_SOURCE, /publishProjectGitDiffLiveTurnUpdate/)
  assert.match(LIVE_TURN_PUBLISHER_SOURCE, /browserShellRadiusTurnStore\.subscribeTurnCompleted/)
  assert.match(LIVE_TURN_PUBLISHER_SOURCE, /event\.kind === 'file\.patch\.updated'/)
  assert.match(
    LIVE_TURN_RELAY_SOURCE,
    /fanOutInternalPageMessage\([\s\S]*?webContents,[\s\S]*?PROJECT_GIT_DIFF_LIVE_TURN_CHANNEL,[\s\S]*?update,[\s\S]*?\)/,
  )
  assert.match(INTERNAL_DIFFS_SOURCE, /publishProjectGitDiffLiveTurnUpdate\(window\.localStorage, update\)/)
  assert.match(INTERNAL_DIFFS_SOURCE, /window\.addEventListener\('storage', handleStorage\)/)
  assert.match(INTERNAL_DIFFS_SOURCE, /applyProjectGitDiffLiveTurnUpdate\(payload, update\)/)
  assert.match(INTERNAL_DIFFS_SOURCE, /setTurnFiles\(\[\]\)/)
})

test('terminal-driven file deletions are synthesized before the turn completes', () => {
  assert.match(CHAT_TURN_SERVICE_SOURCE, /await this\.appendWorktreeSnapshotChanges\(active\)/)
  assert.match(CHAT_TURN_SERVICE_SOURCE, /kind: 'tool\.completed',[\s\S]*?toolName: 'TurnWorktreeDiff'/)
  assert.match(CHAT_TURN_SERVICE_SOURCE, /kind: 'file\.patch\.updated'/)
  assert.match(CHAT_TURN_SERVICE_SOURCE, /snapshotScope: 'turn'/)
  assert.match(CHAT_TURN_SERVICE_SOURCE, /snapshotComplete: true/)
  assert.match(CHAT_TURN_SERVICE_SOURCE, /snapshotPaths/)
  assert.doesNotMatch(CHAT_TURN_SERVICE_SOURCE, /snapshotChanges\.filter\(\(change\) => !existingPaths\.has/)
  const finalizeTurnSource = CHAT_TURN_SERVICE_SOURCE.slice(
    CHAT_TURN_SERVICE_SOURCE.indexOf('private async finalizeTurn'),
  )
  assert.ok(
    finalizeTurnSource.indexOf('await this.appendWorktreeSnapshotChanges(active)') <
      finalizeTurnSource.indexOf("this.appendServiceEvent(active, 'turn.completed'"),
  )
})

test('review diff target falls back to an attached diffs tab URL', () => {
  assert.deepEqual(
    resolveChatReviewDiffTarget({
      identity: {
        projectPath: null,
        projectLabel: null,
        cwdPath: null,
      },
      currentBrowserTabUrl: 'radius://diffs/?projectPath=%2FUsers%2Fexample%2Fdemo&projectLabel=Demo',
    }),
    {
      projectPath: '/Users/example/demo',
      projectLabel: 'Demo',
      source: 'diff-url',
    },
  )
})

test('review diff target prefers explicit project identity and can fall back to workspace paths', () => {
  assert.deepEqual(
    resolveChatReviewDiffTarget({
      identity: {
        projectPath: '/Users/example/project',
        projectLabel: 'Project',
        cwdPath: '/Users/example/cwd',
        persistenceRootPath: 'browser-shell:scratch:profile:tab-1:conversation',
      },
      currentBrowserTabUrl: 'radius://diffs/?projectPath=%2FUsers%2Fexample%2Fdiff',
    }),
    {
      projectPath: '/Users/example/project',
      projectLabel: 'Project',
      source: 'projectPath',
    },
  )

  assert.deepEqual(
    resolveChatReviewDiffTarget({
      identity: {
        projectPath: null,
        projectLabel: 'Workspace',
        cwdPath: '/Users/example/cwd',
        persistenceRootPath: 'browser-shell:scratch:profile:tab-1:conversation',
      },
      currentBrowserTabUrl: 'https://example.com/',
    }),
    {
      projectPath: '/Users/example/cwd',
      projectLabel: 'Workspace',
      source: 'cwdPath',
    },
  )

  assert.deepEqual(
    resolveChatReviewDiffTarget({
      identity: {
        projectPath: null,
        projectLabel: null,
        cwdPath: null,
        workspaceRootPath: null,
        sourceProjectPath: null,
        persistenceRootPath: 'browser-shell:scratch:profile:tab-1:conversation',
      },
      currentBrowserTabUrl: 'https://example.com/',
    }),
    {
      projectPath: 'browser-shell:scratch:profile:tab-1:conversation',
      projectLabel: null,
      source: 'persistenceRootPath',
    },
  )
})
