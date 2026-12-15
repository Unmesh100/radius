import assert from 'node:assert/strict'
import test from 'node:test'
import { formatProjectGitDiffTitle } from '../../src/shared/internal-pages/project-git-diff-title.ts'
import { buildCodexSubagentPageUrl } from '../../src/shared/chat/chat-url.ts'

import {
  DEFAULT_BROWSER_SHELL_WINDOW_TITLE,
  CHAT_NOT_FOUND_CHROME_TITLE,
  DEFAULT_CHAT_CHROME_TITLE,
  getBrowserShellWindowTitle,
  getBrowserTabChromeTitle,
  normalizeChatChromeTitle,
} from '../../src/renderer/features/tabs/lib/browser-tab-title.ts'
import {
  DEFAULT_PROJECT_GIT_DIFF_CHROME_TITLE,
  deriveChatAddressBarDisplayMetadata,
  deriveChatTabDisplayMetadata,
  deriveFileViewerTabDisplayMetadata,
  deriveProjectGitDiffTabDisplayMetadata,
} from '../../src/renderer/features/tabs/lib/chat-tab-display-title.ts'
import {
  buildRadiusCoreFileViewerPageUrl,
  buildRadiusCoreProjectGitDiffPageUrl,
} from '../../src/shared/internal-pages/urls.ts'
import {
  CHAT_PAGE_CONVERSATION_DARK_FAVICON_DATA_URI,
  CHAT_PAGE_CONVERSATION_FAVICON_DATA_URI,
  getSubagentFaviconDataUri,
} from '../../src/renderer/features/tabs/lib/chat-page-favicon.ts'

const EMPTY_STATE = {
  conversationsByScopeId: {},
  conversationHistoryByScopeId: {},
}

test('subagent tabs and native pane headers keep child names instead of the parent title', () => {
  const child = buildCodexSubagentPageUrl('parent', 'child', 'Output check')
  assert.equal(deriveChatTabDisplayMetadata(child, EMPTY_STATE)?.displayTitle, 'Subagent — Output check')
  assert.equal(deriveChatTabDisplayMetadata(child, EMPTY_STATE)?.faviconOverride, getSubagentFaviconDataUri('Output check'))
  assert.equal(deriveChatAddressBarDisplayMetadata(child, EMPTY_STATE)?.displayTitle, 'Output check')
  const overview = buildCodexSubagentPageUrl('parent', null)
  assert.equal(deriveChatTabDisplayMetadata(overview, EMPTY_STATE)?.displayTitle, 'Subagents')
})

test('non-chat tabs do not receive chat display metadata', () => {
  assert.equal(
    deriveChatTabDisplayMetadata('https://example.com', EMPTY_STATE),
    null,
  )
})

test('diff tabs use the active comparison title and fall back to turn totals before loading', () => {
  const diffUrl = buildRadiusCoreProjectGitDiffPageUrl({
    projectPath: '/Users/dev/work/radius',
    projectLabel: 'inspector',
  })
  const turnDiffUrl = buildRadiusCoreProjectGitDiffPageUrl({
    projectPath: '/Users/dev/work/radius',
    projectLabel: 'inspector',
    turnFiles: [
      { path: 'src/a.ts', additions: 12, deletions: 2 },
      { path: 'src/b.ts', additions: 5, deletions: 1 },
    ],
  })

  const counts = { additions: 795, deletions: 33 }
  const title = formatProjectGitDiffTitle('branch', { current: 'feat/site-search', base: 'main' }, counts)
  assert.equal(title, 'feat/site-search → main +795 -33')
  assert.equal(deriveProjectGitDiffTabDisplayMetadata(diffUrl, 7, {}, title)?.displayTitle, title)
  assert.equal(formatProjectGitDiffTitle('branch', { current: null, base: null }), 'Detached HEAD → HEAD')
  assert.equal(formatProjectGitDiffTitle('unstaged', null, counts, true), 'Unstaged +795 -33 …')
  assert.equal(formatProjectGitDiffTitle('staged', null, { additions: 0, deletions: 0 }), 'Staged +0 -0')

  assert.deepEqual(
    deriveProjectGitDiffTabDisplayMetadata('https://example.com', 7, {
      diffStatsByTabId: {},
    }),
    null,
  )

  assert.deepEqual(
    deriveProjectGitDiffTabDisplayMetadata(diffUrl, 7, {
      diffStatsByTabId: {},
    }),
    {
      displayTitle: DEFAULT_PROJECT_GIT_DIFF_CHROME_TITLE,
      displayTitleSource: 'diff',
    },
  )

  assert.deepEqual(
    deriveProjectGitDiffTabDisplayMetadata('radius://diffs/', 7, {
      diffStatsByTabId: {},
    }),
    {
      displayTitle: DEFAULT_PROJECT_GIT_DIFF_CHROME_TITLE,
      displayTitleSource: 'diff',
    },
  )

  assert.deepEqual(
    deriveProjectGitDiffTabDisplayMetadata(turnDiffUrl, 7, {
      diffStatsByTabId: {},
    }),
    {
      displayTitle: 'Last turn +17 -3',
      displayTitleSource: 'diff',
      diffStats: { additions: 17, deletions: 3 },
    },
  )

  assert.deepEqual(
    deriveProjectGitDiffTabDisplayMetadata(turnDiffUrl, 7, {
      diffStatsByTabId: {
        7: { additions: 42, deletions: 9 },
      },
    }),
    {
      displayTitle: 'Last turn +42 -9',
      displayTitleSource: 'diff',
      diffStats: { additions: 42, deletions: 9 },
    },
  )
})

test('file viewer tabs display the file name and target line', () => {
  const fileUrl = buildRadiusCoreFileViewerPageUrl({
    filePath: '/Users/dev/example-site/app/page.jsx',
    line: 1,
  })

  assert.deepEqual(
    deriveFileViewerTabDisplayMetadata('https://example.com'),
    null,
  )

  assert.deepEqual(
    deriveFileViewerTabDisplayMetadata(fileUrl),
    {
      displayTitle: 'page.jsx:1',
      displayTitleSource: 'file',
      hoverPreviewText: '/Users/dev/example-site/app/page.jsx',
    },
  )

  assert.deepEqual(
    deriveFileViewerTabDisplayMetadata('chrome-extension://ipfpagldkkhnhogkiickbhfhealnoimd/Users/dev/example-site/app/page.jsx:1'),
    {
      displayTitle: 'page.jsx:1',
      displayTitleSource: 'file',
      hoverPreviewText: '/Users/dev/example-site/app/page.jsx',
    },
  )

  const workspaceFileUrl = buildRadiusCoreFileViewerPageUrl({
    filePath: '/Users/dev/.radius/worktrees/5baafbf3/inspector-monorepo/packages/chat-ui/src/agent-items/setiFileIcon.tsx',
    workspacePath: '/Users/dev/.radius/worktrees/5baafbf3/inspector-monorepo',
  })

  assert.deepEqual(
    deriveFileViewerTabDisplayMetadata(workspaceFileUrl),
    {
      displayTitle: 'setiFileIcon.tsx',
      displayTitleSource: 'file',
      hoverPreviewText: 'packages/chat-ui/src/agent-items/setiFileIcon.tsx',
    },
  )
})

test('chat URL without an id displays New Chat while routing canonicalizes it', () => {
  assert.deepEqual(
    deriveChatTabDisplayMetadata('radius://chat/', EMPTY_STATE),
    {
      displayTitle: DEFAULT_CHAT_CHROME_TITLE,
      displayTitleSource: 'chat',
      faviconOverride: CHAT_PAGE_CONVERSATION_FAVICON_DATA_URI,
    },
  )
})

test('new chat tab metadata uses the white chat fallback in dark theme', () => {
  assert.deepEqual(
    deriveChatTabDisplayMetadata('radius://chat/', {
      ...EMPTY_STATE,
      faviconTheme: 'dark',
    }),
    {
      displayTitle: DEFAULT_CHAT_CHROME_TITLE,
      displayTitleSource: 'chat',
      faviconOverride: CHAT_PAGE_CONVERSATION_DARK_FAVICON_DATA_URI,
    },
  )
})

test('chat address bar display uses attached project metadata for new chat tabs', () => {
  assert.deepEqual(
    deriveChatAddressBarDisplayMetadata(
      'radius://chat/',
      {
        conversationsByScopeId: {},
        conversationHistoryByScopeId: {},
        tabExtrasById: {
          7: {
            projectPath: '/Users/dev/work/radius',
            projectLabel: 'inspector',
          },
        },
      },
      7,
    ),
    {
      displayTitle: DEFAULT_CHAT_CHROME_TITLE,
      displaySubtitle: 'inspector',
      projectPath: '/Users/dev/work/radius',
    },
  )
})

test('chat tab title comes from open conversations first', () => {
  assert.deepEqual(
    deriveChatTabDisplayMetadata('radius://chat/?id=chat-1', {
      conversationsByScopeId: {
        profile: [{ id: 'chat-1', label: 'Refactor PR Review' }],
      },
      conversationHistoryByScopeId: {
        profile: [{ id: 'chat-1', label: 'Old title' }],
      },
    }),
    {
      displayTitle: 'Refactor PR Review',
      displayTitleSource: 'chat',
      faviconOverride: CHAT_PAGE_CONVERSATION_FAVICON_DATA_URI,
    },
  )
})

test('chat tab title can come from history', () => {
  assert.deepEqual(
    deriveChatTabDisplayMetadata('radius://chat/?id=chat-2', {
      conversationsByScopeId: {},
      conversationHistoryByScopeId: {
        project: [{ id: 'chat-2', label: 'Login Flow Cleanup' }],
      },
    }),
    {
      displayTitle: 'Login Flow Cleanup',
      displayTitleSource: 'chat',
      faviconOverride: CHAT_PAGE_CONVERSATION_FAVICON_DATA_URI,
    },
  )
})

test('chat tab metadata uses the chat favicon after first message activity', () => {
  assert.deepEqual(
    deriveChatTabDisplayMetadata('radius://chat/?id=chat-2', {
      conversationsByScopeId: {},
      conversationHistoryByScopeId: {
        project: [{ id: 'chat-2', label: 'Login Flow Cleanup', lastMessageAt: 123 }],
      },
    }),
    {
      displayTitle: 'Login Flow Cleanup',
      displayTitleSource: 'chat',
      faviconOverride: CHAT_PAGE_CONVERSATION_FAVICON_DATA_URI,
    },
  )
})

test('chat tab metadata uses the white chat favicon after first message activity in dark theme', () => {
  assert.deepEqual(
    deriveChatTabDisplayMetadata('radius://chat/?id=chat-2', {
      conversationsByScopeId: {},
      conversationHistoryByScopeId: {
        project: [{ id: 'chat-2', label: 'Login Flow Cleanup', lastMessageAt: 123 }],
      },
      faviconTheme: 'dark',
    }),
    {
      displayTitle: 'Login Flow Cleanup',
      displayTitleSource: 'chat',
      faviconOverride: CHAT_PAGE_CONVERSATION_DARK_FAVICON_DATA_URI,
    },
  )
})

test('chat tab metadata includes favicon response state for known conversations', () => {
  assert.deepEqual(
    deriveChatTabDisplayMetadata('radius://chat/?id=chat-2', {
      conversationsByScopeId: {},
      conversationHistoryByScopeId: {
        project: [{ id: 'chat-2', label: 'Login Flow Cleanup', lastMessageAt: 123 }],
      },
      conversationFaviconStatusById: {
        'chat-2': 'done',
      },
      faviconBadgeColor: '#7DAFEF',
    }),
    {
      displayTitle: 'Login Flow Cleanup',
      displayTitleSource: 'chat',
      faviconBadgeColor: '#7DAFEF',
      faviconStatus: 'done',
    },
  )
})

test('chat tab metadata carries the checked-out branch as hover-card subtext', () => {
  assert.deepEqual(
    deriveChatTabDisplayMetadata('radius://chat/?id=chat-2', {
      conversationsByScopeId: {},
      conversationHistoryByScopeId: {
        project: [{ id: 'chat-2', label: 'Login Flow Cleanup', lastMessageAt: 123 }],
      },
      conversationHoverPreviewTextById: {
        'chat-2': 'feature/native-hover-card-branch',
      },
    }),
    {
      displayTitle: 'Login Flow Cleanup',
      displayTitleSource: 'chat',
      faviconOverride: CHAT_PAGE_CONVERSATION_FAVICON_DATA_URI,
      hoverPreviewText: 'feature/native-hover-card-branch',
    },
  )
})

test('chat tab metadata carries dark favicon theme for response state', () => {
  assert.deepEqual(
    deriveChatTabDisplayMetadata('radius://chat/?id=chat-2', {
      conversationsByScopeId: {},
      conversationHistoryByScopeId: {
        project: [{ id: 'chat-2', label: 'Login Flow Cleanup', lastMessageAt: 123 }],
      },
      conversationFaviconStatusById: {
        'chat-2': 'done',
      },
      faviconBadgeColor: '#7DAFEF',
      faviconTheme: 'dark',
    }),
    {
      displayTitle: 'Login Flow Cleanup',
      displayTitleSource: 'chat',
      faviconBadgeColor: '#7DAFEF',
      faviconStatus: 'done',
      faviconTheme: 'dark',
    },
  )
})

test('missing chat ids render a not-found title', () => {
  assert.deepEqual(
    deriveChatTabDisplayMetadata('radius://chat/?id=missing', EMPTY_STATE),
    {
      displayTitle: CHAT_NOT_FOUND_CHROME_TITLE,
      displayTitleSource: 'chat',
      faviconOverride: CHAT_PAGE_CONVERSATION_FAVICON_DATA_URI,
    },
  )
})

test('chat address bar display combines the chat title and project folder from scope', () => {
  assert.deepEqual(
    deriveChatAddressBarDisplayMetadata('radius://chat/?id=chat-3', {
      conversationsByScopeId: {
        'scope:project:/Users/dev/radius-repo': [
          { id: 'chat-3', label: 'Address Bar Polish' },
        ],
      },
      conversationHistoryByScopeId: {},
    }),
    {
      displayTitle: 'Address Bar Polish',
      displaySubtitle: 'radius-repo',
      projectPath: '/Users/dev/radius-repo',
    },
  )
})

test('chat address bar display prefers active tab project label when available', () => {
  assert.deepEqual(
    deriveChatAddressBarDisplayMetadata(
      'radius://chat/?id=chat-4',
      {
        conversationsByScopeId: {
          'no-project:profile-1:12': [
            { id: 'chat-4', label: 'Checkout Flow' },
          ],
        },
        conversationHistoryByScopeId: {},
        tabExtrasById: {
          12: {
            activeConversationId: 'chat-4',
            projectPath: '/Users/dev/work/checkout-app',
            projectLabel: 'Checkout App',
          },
        },
      },
      12,
    ),
    {
      displayTitle: 'Checkout Flow',
      displaySubtitle: 'Checkout App',
      projectPath: '/Users/dev/work/checkout-app',
    },
  )
})

test('chat address bar project path comes from project workspaces', () => {
  assert.deepEqual(
    deriveChatAddressBarDisplayMetadata('radius://chat/?id=chat-workspace', {
      conversationsByScopeId: {
        'scope:project:/Users/dev/fallback': [
          {
            id: 'chat-workspace',
            label: 'Workspace Terminal',
            workspace: {
              kind: 'project',
              cwdPath: '/Users/dev/work/workspace-app',
              projectId: 'workspace-project',
            },
          },
        ],
      },
      conversationHistoryByScopeId: {},
      projectsById: {
        'workspace-project': {
          id: 'workspace-project',
          label: 'Workspace App',
          rootPath: '/Users/dev/work/project-record',
        },
      },
    }),
    {
      displayTitle: 'Workspace Terminal',
      displaySubtitle: 'Workspace App',
      projectPath: '/Users/dev/work/workspace-app',
    },
  )
})

test('chat address bar project path can come from project id metadata', () => {
  assert.deepEqual(
    deriveChatAddressBarDisplayMetadata('radius://chat/?id=chat-project-id', {
      conversationsByScopeId: {
        profile: [
          {
            id: 'chat-project-id',
            label: 'Project Metadata',
            projectId: 'project-1',
          },
        ],
      },
      conversationHistoryByScopeId: {},
      projectsById: {
        'project-1': {
          id: 'project-1',
          label: 'Metadata Project',
          rootPath: '/Users/dev/work/metadata-project',
        },
      },
    }),
    {
      displayTitle: 'Project Metadata',
      displaySubtitle: 'Metadata Project',
      projectPath: '/Users/dev/work/metadata-project',
    },
  )
})

test('chat address bar project path stays null for scratch workspaces', () => {
  assert.deepEqual(
    deriveChatAddressBarDisplayMetadata('radius://chat/?id=chat-scratch', {
      conversationsByScopeId: {
        'scope:project:/Users/dev/should-not-apply': [
          {
            id: 'chat-scratch',
            label: 'Scratch Chat',
            workspace: {
              kind: 'scratch',
              scratchId: 'scratch-1',
              cwdPath: '/Users/dev/Documents/Radius/scratch-1',
            },
          },
        ],
      },
      conversationHistoryByScopeId: {},
    }),
    {
      displayTitle: 'Scratch Chat',
      displaySubtitle: null,
      projectPath: null,
    },
  )
})

test('chat address bar display keeps missing chat ids as not found without a project suffix', () => {
  assert.deepEqual(
    deriveChatAddressBarDisplayMetadata(
      'radius://chat/?id=missing',
      {
        conversationsByScopeId: {},
        conversationHistoryByScopeId: {},
        tabExtrasById: {
          8: {
            activeConversationId: 'missing',
            projectPath: '/Users/dev/work/checkout-app',
          },
        },
      },
      8,
    ),
    {
      displayTitle: CHAT_NOT_FOUND_CHROME_TITLE,
      displaySubtitle: null,
      projectPath: null,
    },
  )
})

test('generic chat labels normalize to New Chat and display title wins over raw title', () => {
  assert.equal(normalizeChatChromeTitle('New chat'), DEFAULT_CHAT_CHROME_TITLE)
  assert.equal(
    getBrowserTabChromeTitle({
      displayTitle: DEFAULT_CHAT_CHROME_TITLE,
      displayTitleSource: 'chat',
      title: 'Chat',
    }),
    DEFAULT_CHAT_CHROME_TITLE,
  )
})

test('browser shell window title follows the active tab chrome title', () => {
  assert.equal(
    getBrowserShellWindowTitle({
      displayTitle: 'Refactor PR Review',
      displayTitleSource: 'chat',
      title: 'Chat',
    }),
    'Refactor PR Review',
  )
  assert.equal(
    getBrowserShellWindowTitle({
      title: 'Example Domain',
    }),
    'Example Domain',
  )
})

test('browser shell window title has user-facing fallbacks', () => {
  assert.equal(
    getBrowserShellWindowTitle({
      title: '   ',
    }),
    'New Tab',
  )
  assert.equal(getBrowserShellWindowTitle(null), DEFAULT_BROWSER_SHELL_WINDOW_TITLE)
})
