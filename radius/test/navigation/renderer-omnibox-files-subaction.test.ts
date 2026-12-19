import assert from 'node:assert/strict'
import test from 'node:test'
import { createFilePickerSubactions, filePickerAction, openFilePickerWorkspaces, type FilePickerWorkspace } from '../../src/renderer/features/navigation/services/renderer-omnibox-subactions'
import {
  parseFilePickerQuery,
  prepareFilePickerEntry,
  prepareFilePickerQuery,
  scoreFilePickerPath,
  scorePreparedFilePickerEntry,
  scorePreparedFilePickerPath,
} from '../../src/shared/files/file-picker'
import { parseFileViewerPageUrl } from '../../src/shared/internal-pages/urls'
import { parseNativeOmnibarInputEvent, parseOmnibarSubactionRequest } from '../../src/main/features/navigation/omnibar-native-payload'

function fixture() {
  let roots: FilePickerWorkspace[] = [{ rootPath: '/owned/project', label: 'Project', groupId: 'group', extras: { projectPath: '/owned/project' } },
    { rootPath: '/owned/worktree', label: 'Feature', extras: { workspaceKind: 'worktree' } }]
  let profile = 'profile'
  const calls: unknown[] = []
  const tabs: Parameters<typeof createFilePickerSubactions>[1]['readTabs'] extends () => infer T ? T : never = {
    tabs: [], addTab: async url => { calls.push(['tab', url]); return 9 },
    addTabToGroupRight: async (group, url, options) => { calls.push(['group', group, url, options]); return 9 },
    setActiveTab: async (id, options) => { calls.push(['active', id, options]) },
    loadAddress: async (url, options) => { calls.push(['navigate', url, options]); return url },
  }
  const requests: unknown[] = []
  const service = createFilePickerSubactions('p', { profileKey: () => profile, readWorkspaces: () => roots,
    readTabs: () => tabs, listFiles: async request => {
      requests.push(request)
      return { success: true, rootPath: request.rootPath, source: 'git', truncated: false,
        files: [{ path: 'src/a b#ü.ts', absolutePath: `${request.rootPath}/src/a b#ü.ts` }] }
    } })
  const read = (path = ['files', '/owned/project'], query = '', revision = 1) => service.read({ path, query, revision })
  return { service, calls, tabs, requests, read, setRoots: (value: FilePickerWorkspace[]) => { roots = value },
    setProfile: (value: string) => { profile = value } }
}

test('Files is a nested action, not a navigation or immediate command', () => {
  const row = filePickerAction('p')
  assert.equal(row.title, 'Open File Picker')
  assert.equal(row.subaction?.label, 'Files')
  assert.equal(row.url, '')
})

test('only open groups and live tab attachments become roots, deduplicating projects but retaining worktrees', () => {
  const input = { tabs: [{ tabId: 1 }, { tabId: 2 }], tabGroups: [{ id: 'group', projectId: 'p', tabIds: [1] }], tabGroupSections: [] }
  const roots = openFilePickerWorkspaces(input as Parameters<typeof openFilePickerWorkspaces>[0], {
    p: { rootPath: '/project/', label: 'Project' }, closed: { rootPath: '/closed', label: 'Closed' },
  }, id => ({ projectPath: id === 1 ? '/project' : '/worktree', workspaceKind: 'worktree',
    activeConversationId: 'not-to-copy' }))
  assert.deepEqual(roots.map(root => root.rootPath), ['/project', '/worktree'])
  assert.equal(roots[0].groupId, 'group')
  assert(roots.every(root => !root.extras?.activeConversationId))
})

test('workspace selection lists paths and marks worktrees', async () => {
  const h = fixture()
  const rows = await h.read(['files'])
  assert.deepEqual(rows.map(row => row.title), ['Open /owned/project', 'Open /owned/worktree'])
  assert.equal(rows[1].subtitle, 'Worktree')
  assert(rows.every(row => row.subaction?.label === 'Files'))
  assert.deepEqual(h.requests, [])
})

for (const kind of ['project', 'worktree'] as const) {
  test(`one open ${kind} enters file search directly and opens the chosen file`, async () => {
    const h = fixture()
    const root: FilePickerWorkspace = { rootPath: '/owned/only #ü', label: 'Only', groupId: 'group', extras: { workspaceKind: kind } }
    h.setRoots([root])
    const action = filePickerAction('p', [root])
    assert.equal(action.subaction?.label, 'Files')
    assert.equal(action.subaction?.placeholder, 'Search files in /owned/only #ü…')
    const path = [action.subaction!.id]
    const rows = await h.read(path, 'a:12:7')
    assert(rows.every(row => !row.subaction), 'No workspace choice is shown')
    assert.deepEqual(h.requests, [{ rootPath: root.rootPath, query: 'a', maxFiles: 50 }])
    await h.service.perform(rows[0])
    assert.deepEqual(parseFileViewerPageUrl((h.calls[0] as string[])[2]), {
      filePath: `${root.rootPath}/src/a b#ü.ts`, workspacePath: root.rootPath, line: 12, column: 7,
    })
  })
}

test('zero or multiple workspaces keep the chooser; duplicate open representations count once', () => {
  const root = { rootPath: '/owned/project', label: 'Project' }
  for (const roots of [[], [root, { rootPath: '/owned/worktree', label: 'Worktree' }]]) {
    assert.equal(filePickerAction('p', roots).subaction?.id, 'files')
  }
  const state = { tabs: [{ tabId: 1 }], tabGroups: [{ id: 'group', projectId: 'p', tabIds: [1] }], tabGroupSections: [{ id: 'group', projectId: 'p', tabIds: [1] }] }
  const roots = openFilePickerWorkspaces(state as Parameters<typeof openFilePickerWorkspaces>[0], { p: root }, () => ({ projectPath: '/owned/project/' }))
  assert.equal(roots.length, 1)
  assert.notEqual(filePickerAction('p', roots).subaction?.id, 'files')
})

test('direct search stays bound to its root if another opens, and never retargets after closure', async () => {
  const h = fixture(), root = { rootPath: '/owned/project', label: 'Project' }
  const other = { rootPath: '/owned/other', label: 'Other' }
  h.setRoots([root])
  const path = [filePickerAction('p', [root]).subaction!.id]
  const rows = await h.read(path)
  h.setRoots([root, other])
  await h.read(path, 'a', 2)
  assert((h.requests[1] as { rootPath: string }).rootPath === root.rootPath)
  h.setRoots([other])
  await assert.rejects(h.service.perform(rows[0]))
  const unavailable = await h.read(path, 'a', 3)
  assert.equal(unavailable[0].title, 'This workspace is no longer open')
  assert.equal(h.requests.length, 2)
  assert.deepEqual(h.calls, [])
})

test('a chooser filtered down to one result still asks before choosing that workspace', async () => {
  const h = fixture()
  const rows = await h.read(['files'], 'worktree')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].subaction?.id, '/owned/worktree')
  assert.deepEqual(h.requests, [])
})

test('fuzzy filename and path search support subsequences and line/column suffixes', () => {
  assert((scoreFilePickerPath('src/App.tsx', 'app') ?? 0) > (scoreFilePickerPath('app/src/model.ts', 'app') ?? 0))
  assert.notEqual(scoreFilePickerPath('src/browser-shell-model.ts', 'bsm'), null)
  assert.notEqual(scoreFilePickerPath('src/renderer/model.ts', 'src model'), null)
  assert.equal(scoreFilePickerPath('src/App.tsx', 'zzzz'), null)
  assert.deepEqual(parseFilePickerQuery('App.tsx:12:7'), { query: 'App.tsx', line: 12, column: 7 })
  assert.deepEqual(parseFilePickerQuery('C:\\src\\App.tsx:12'), { query: 'C:\\src\\App.tsx', line: 12, column: undefined })
})

test('canonically equivalent spellings rank as exact filename matches', () => {
  const composed = 'caf\u00e9.ts'
  const decomposed = 'cafe\u0301.ts'
  const exact = scoreFilePickerPath(`src/${composed}`, composed)
  assert.notEqual(exact, null)
  assert.equal(scoreFilePickerPath(`src/${decomposed}`, composed), exact)
  assert.equal(scoreFilePickerPath(`src/${composed}`, decomposed), exact)
  assert.equal(scoreFilePickerPath('src/cafe.ts', composed), null)
})

test('scorePreparedFilePickerEntry matches scorePreparedFilePickerPath across ASCII, Unicode, multi-token, and fuzzy queries', () => {
  const paths = [
    'README.md',
    'src/App.tsx',
    'src/browser-shell-model.ts',
    'src/renderer/model.ts',
    'packages\\chat-ui\\src\\ChatInput.tsx',
    'src/caf\u00e9.ts',
    'src/cafe\u0301.ts',
    '.github/workflows/ci.yml',
    'deep/a/b/c/module-042/component-987.tsx',
    'docs/🚀-launch-2026.md',
  ]
  const queries = [
    '',
    'app',
    'APP.TSX',
    'bsm',
    'src model',
    'chat input',
    'caf\u00e9',
    'cafe\u0301',
    'mod42',
    'c987',
    '🚀2026',
    'zzzz',
    'ci.yml',
  ]
  for (const rawQuery of queries) {
    const preparedQuery = prepareFilePickerQuery(rawQuery)
    for (const path of paths) {
      const entry = prepareFilePickerEntry(path)
      const expected = scorePreparedFilePickerPath(path, preparedQuery)
      assert.equal(
        scorePreparedFilePickerEntry(entry, preparedQuery),
        expected,
        `mismatch for path=${path} query=${rawQuery}`,
      )
      if (expected !== null) {
        assert.equal(
          scorePreparedFilePickerEntry(entry, preparedQuery, expected),
          expected,
          `pruned at exact minScore for path=${path} query=${rawQuery}`,
        )
      }
    }
  }
})

test('subsequence scoring treats characters after an astral character as adjacent', () => {
  const query = prepareFilePickerQuery('b🚀a')
  assert.equal(scorePreparedFilePickerEntry(prepareFilePickerEntry('bxx🚀a.ts'), query), 354)
  assert.equal(scorePreparedFilePickerEntry(prepareFilePickerEntry('bxx🚀xa.ts'), query), 348)
})

test('scorePreparedFilePickerEntry does not prune long fuzzy matches with finite minScore', () => {
  const longQuery = prepareFilePickerQuery(`${'a'.repeat(40)}b`)
  const fuzzyEntry = prepareFilePickerEntry(`${'a'.repeat(20)}x${'a'.repeat(20)}b.ts`)
  assert.equal(scorePreparedFilePickerPath(fuzzyEntry.path, longQuery), 508)
  assert.equal(scorePreparedFilePickerEntry(fuzzyEntry, longQuery, 504), 508)
  assert.equal(scorePreparedFilePickerEntry(fuzzyEntry, longQuery, 508), 508)
  assert.equal(scorePreparedFilePickerEntry(fuzzyEntry, longQuery, 520), null)

  // Very long query whose subsequence score exceeds 800 (checks 800/650/500 cutoffs too).
  const veryLongQuery = prepareFilePickerQuery(`${'a'.repeat(120)}b`)
  const veryLongEntry = prepareFilePickerEntry(`${'a'.repeat(60)}x${'a'.repeat(60)}b.ts`)
  const unpruned = scorePreparedFilePickerPath(veryLongEntry.path, veryLongQuery)
  assert(unpruned !== null && unpruned > 800)
  assert.equal(scorePreparedFilePickerEntry(veryLongEntry, veryLongQuery, unpruned - 1), unpruned)
  assert.equal(scorePreparedFilePickerEntry(veryLongEntry, veryLongQuery, unpruned), unpruned)
  assert.equal(scorePreparedFilePickerEntry(veryLongEntry, veryLongQuery, 900), null)
})

test('file results open real grouped file tabs with correct encoded paths and project', async () => {
  const h = fixture()
  const rows = await h.read(undefined, 'a b:12:7')
  await h.service.perform(rows[0])
  assert.deepEqual(h.requests, [{ rootPath: '/owned/project', query: 'a b', maxFiles: 50 }])
  const call = h.calls[0] as [string, string, string]
  assert.deepEqual(call.slice(0, 2), ['group', 'group'])
  assert.deepEqual(parseFileViewerPageUrl(call[2]), { filePath: '/owned/project/src/a b#ü.ts', workspacePath: '/owned/project', line: 12, column: 7 })
})

test('an open file is reused rather than duplicated, preserving the requested line', async () => {
  const h = fixture()
  const first = await h.read()
  await h.service.perform(first[0])
  const url = (h.calls[0] as string[])[2]
  h.tabs.tabs = [{ tabId: 25, url }] as typeof h.tabs.tabs
  h.calls.length = 0
  await h.service.perform((await h.read(undefined, 'a:42'))[0])
  assert.equal((h.calls[0] as unknown[])[0], 'navigate')
  assert.deepEqual(h.calls[1], ['active', 25, { focus: 'page', forceFocus: true }])
})

test('new grouped and ungrouped files explicitly transfer page focus after creation', async () => {
  for (const root of ['/owned/project', '/owned/worktree']) {
    const h = fixture()
    const rows = await h.read(['files', root])
    await h.service.perform(rows[0])
    assert.equal(h.calls.length, 2)
    assert.equal((h.calls[0] as unknown[])[0], root.endsWith('project') ? 'group' : 'tab')
    assert.deepEqual(h.calls[1], ['active', 9, { focus: 'page', forceFocus: true }])
  }
})

test('reopening the same file without a line still transfers keyboard ownership', async () => {
  const h = fixture()
  await h.service.perform((await h.read())[0])
  h.tabs.tabs = [{ tabId: 9, url: (h.calls[0] as string[])[2] }]
  h.calls.length = 0
  await h.service.perform((await h.read())[0])
  assert.deepEqual(h.calls, [['active', 9, { focus: 'page', forceFocus: true }]])
})

test('a failed file creation never focuses an unrelated tab', async () => {
  const h = fixture()
  h.tabs.addTabToGroupRight = async () => null
  await assert.rejects(h.service.perform((await h.read())[0]), /Could not open the file tab/)
  assert.deepEqual(h.calls, [])
})

test('stale query rows, closed workspaces, forged IDs and changed profiles cannot open tabs', async () => {
  for (const change of ['query', 'closed', 'forged', 'profile']) {
    const h = fixture(), rows = await h.read()
    if (change === 'query') await h.read(undefined, 'other', 2)
    if (change === 'closed') h.setRoots([])
    if (change === 'profile') h.setProfile('other')
    await assert.rejects(h.service.perform(change === 'forged' ? { ...rows[0], id: 'forged' } : rows[0]))
    assert.deepEqual(h.calls, [])
  }
})

test('empty workspace and no-match rows are non-executable', async () => {
  const h = fixture()
  h.setRoots([])
  const rows = await h.read(['files'])
  assert.equal(rows[0].type, 'radius-subaction-status')
  assert.equal(rows[0].allowedToBeDefaultMatch, false)
  await assert.rejects(h.service.perform(rows[0]))
})

test('native child-list generations survive parsing, malformed or oversized identities do not', () => {
  const request = { path: ['files', '/owned/project'], revision: 4, query: 'app' }
  assert.deepEqual(parseNativeOmnibarInputEvent(JSON.stringify({ value: '> app', subaction: request }), 'p').subaction, request)
  for (const value of [{ ...request, revision: -1 }, { ...request, path: Array(9).fill('x') }, { ...request, query: 7 }, { ...request, revision: '4' }]) {
    assert.equal(parseOmnibarSubactionRequest(value), undefined)
  }
})
