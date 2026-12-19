import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildOmnibarDefaultActions, CONTACT_TEAM_URL, omnibarDefaultActionContext, performOmnibarDefaultAction,
} from '../../src/renderer/features/navigation/services/renderer-omnibox-default-actions'
import { NEWTAB_URL, parseTerminalPopoutPageUrl } from '../../src/shared/internal-pages/urls'
import type { BrowserShellTabExtras } from '../../src/renderer/features/tabs/state/tab-extras-store'
import { createProjectRecord } from '../../src/renderer/features/chat/lib/chat-project-domain'

const groupActions = ['new-chat-in-group', 'new-terminal-in-group'] as const
const normalActions = ['new-terminal', 'new-chat', 'contact-team'] as const

function projectFixture() {
  const { tabs, calls } = fixture()
  tabs.tabs = [{ tabId: 7, url: 'radius://chat/?id=old-chat' }, { tabId: 8, url: 'https://example.test' }] as typeof tabs.tabs
  let extras: BrowserShellTabExtras | undefined = {
    projectPath: '/repos/radius/worktrees/feature', projectLabel: 'Feature',
    profileId: 'profile', persistenceRootPath: '/repos/radius/worktrees/feature',
    workspaceKind: 'worktree', workspaceId: 'worktree-1', sourceProjectPath: '/repos/radius',
    activeConversationId: 'old-chat', browsingSessionId: 'old-session',
  }
  const grouped: Array<{ groupId: string; url?: string; extras?: BrowserShellTabExtras }> = []
  const splits: Array<{ anchorTabId?: number | null; url: string; extras?: BrowserShellTabExtras }> = []
  const attached: Array<{ tabId: number; project: unknown }> = []
  const started: number[] = []
  const services = {
    readTabExtras: (tabId: number) => tabId === 7 ? extras : undefined,
    startChatInCurrentTab: async ({ browserTabId }: { browserTabId: number }) => {
      started.push(browserTabId)
      return browserTabId
    },
    attachProject: (tabId: number, project: unknown) => { attached.push({ tabId, project }) },
  }
  tabs.addTabToGroupRight = async (groupId, url, options) => {
    grouped.push({ groupId, url, extras: options?.tabExtras })
    options?.onTabCreated?.(9)
    return 9
  }
  tabs.splitTabWithUrl = async (url, direction, options) => {
    assert.equal(direction, 'right')
    splits.push({ url, anchorTabId: options?.anchorTabId, extras: options?.tabExtras })
    options?.onTabCreated?.(9)
    return 9
  }
  const context = omnibarDefaultActionContext(tabs, 7, services.readTabExtras)
  const perform = (action: Parameters<typeof performOmnibarDefaultAction>[0], command = false) =>
    performOmnibarDefaultAction(action, context, command, tabs, () => 'fresh-terminal', undefined, services)
  return { tabs, calls, context, services, grouped, splits, attached, started, perform,
    setExtras: (next: typeof extras) => { extras = next } }
}

function fixture() {
  const calls: Array<{ kind: string; url?: string; group?: string; anchor?: number | null }> = []
  const tabs = {
    tabs: [{ tabId: 7 }, { tabId: 8 }],
    tabGroups: [{ id: 'group', tabIds: [7] }],
    addTab: async (url?: string) => { calls.push({ kind: 'tab', url }); return 9 },
    addTabToGroupRight: async (group: string, url?: string) => {
      calls.push({ kind: 'group', group, ...(url ? { url } : {}) }); return 9
    },
    splitTabWithUrl: async (url: string, direction?: string, options?: { anchorTabId?: number | null }) => {
      assert.equal(direction, 'right')
      calls.push({ kind: 'split', url, anchor: options?.anchorTabId })
      return 9
    },
  } as unknown as Parameters<typeof performOmnibarDefaultAction>[3]
  return { tabs, calls }
}

function projectFolderFixture(anchorExtras?: BrowserShellTabExtras) {
  const h = projectFixture()
  let project: ReturnType<typeof createProjectRecord> | undefined = createProjectRecord(
    '/repos/radius/worktrees/feature', 'Feature', 1, undefined,
    { kind: 'worktree', workspaceId: 'worktree-1', sourceProjectPath: '/repos/radius' },
  )
  h.tabs.tabGroups = [{ ...h.tabs.tabGroups[0], kind: 'project-chat', projectId: project.id, workspaceKind: 'worktree' }]
  h.tabs.tabs = [{ ...h.tabs.tabs[0], url: 'https://example.test/' }, h.tabs.tabs[1]]
  h.setExtras(anchorExtras)
  const services = {
    ...h.services,
    readProject: (projectId: string) => project?.id === projectId ? project : undefined,
  }
  const context = omnibarDefaultActionContext(h.tabs, 7, services.readTabExtras, services.readProject)
  const perform = (commandHeld = false) => performOmnibarDefaultAction(
    'new-terminal-in-group', context, commandHeld, h.tabs, () => 'group-terminal', undefined, services,
  )
  return { ...h, services, context, perform, setProject: (next: typeof project) => { project = next } }
}

test('all group actions precede normal actions and only appear on a group member', () => {
  const { tabs } = fixture()
  for (const tabId of [null, 8, 99]) {
    const context = omnibarDefaultActionContext(tabs, tabId)
    assert.deepEqual(buildOmnibarDefaultActions('p', context).map(row => row.title), ['New Terminal', 'New Chat', 'Contact the team'])
  }
  const rows = buildOmnibarDefaultActions('p', omnibarDefaultActionContext(tabs, 7), 'darwin')
  assert.deepEqual(rows.map(row => row.title), [
    'New Chat in Group', 'New Terminal in Group',
    'New Terminal', 'New Chat', 'Contact the team',
  ])
  assert.deepEqual(rows.map(row => row.paletteAction), [...groupActions, ...normalActions])
  assert.equal(rows.every(row => row.url === '' && !row.requestId), true)
  assert(rows.slice(0, -1).every(row => row.affordance === 'Hold ⌘ to split'))
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length)
  assert.equal(rows.at(-1)?.paletteAction, 'contact-team')
  assert.equal(rows.at(-1)?.affordance, undefined)
})

test('every grouped command supports Command-to-split from both menus', async () => {
  for (const action of groupActions) {
    for (const opensNewTab of [false, true]) {
      for (const commandHeld of [false, true]) {
        const { tabs, calls } = fixture()
        const context = { ...omnibarDefaultActionContext(tabs, 7), opensNewTab }
        assert.equal(await performOmnibarDefaultAction(action, context, commandHeld, tabs, () => 'fresh'), 9)
        assert.equal(calls.length, 1)
        assert.equal(calls[0].kind, commandHeld ? 'split' : 'group')
        if (commandHeld) assert.equal(calls[0].anchor, 7)
        else assert.equal(calls[0].group, 'group')
        if (action === 'new-terminal-in-group') {
          const terminal = parseTerminalPopoutPageUrl(calls[0].url!)
          assert.equal(terminal?.allowHomeDirectory, true)
          assert.equal(terminal?.terminalInstanceId, 'fresh')
        } else assert.equal(calls[0].url, commandHeld ? NEWTAB_URL : undefined)
      }
    }
  }
})

test('group commands reject closed, moved, removed and blank-pane targets instead of retargeting', async () => {
  for (const action of groupActions) {
    for (const change of ['closed', 'moved', 'removed', 'blank-picker'] as const) {
      const { tabs, calls } = fixture()
      const context = omnibarDefaultActionContext(tabs, 7)
      if (change === 'closed') tabs.tabs = []
      if (change === 'moved') tabs.tabGroups = [{ ...tabs.tabGroups[0], id: 'different' }]
      if (change === 'removed') tabs.tabGroups = []
      if (change === 'blank-picker') context.replaceBlankTab = true
      await assert.rejects(performOmnibarDefaultAction(action, context, false, tabs), /no longer available/)
      assert.deepEqual(calls, [])
    }
  }
})

test('group terminal sessions remain independent', async () => {
  const { tabs, calls } = fixture()
  const context = omnibarDefaultActionContext(tabs, 7)
  let sequence = 0
  for (const commandHeld of [false, true]) {
    await performOmnibarDefaultAction('new-terminal-in-group', context, commandHeld, tabs, () => `fresh-${++sequence}`)
  }
  const payloads = calls.map(call => parseTerminalPopoutPageUrl(call.url!))
  assert.notEqual(payloads[0]?.scopeId, payloads[1]?.scopeId)
  assert.notEqual(payloads[0]?.conversationId, payloads[1]?.conversationId)
  assert.notEqual(payloads[0]?.terminalInstanceId, payloads[1]?.terminalInstanceId)
})

test('new chat uses a real new chat URL and Command splits against the opening tab', async () => {
  const { tabs, calls } = fixture()
  const context = omnibarDefaultActionContext(tabs, 7)
  await performOmnibarDefaultAction('new-chat', context, false, tabs)
  await performOmnibarDefaultAction('new-chat', context, true, tabs)
  assert.deepEqual(calls, [{ kind: 'tab', url: NEWTAB_URL }, { kind: 'split', url: NEWTAB_URL, anchor: 7 }])
})

test('each terminal gets an independent valid terminal session in normal and split variants', async () => {
  const { tabs, calls } = fixture()
  const context = omnibarDefaultActionContext(tabs, 7)
  let sequence = 0
  for (const command of [false, true]) {
    await performOmnibarDefaultAction('new-terminal', context, command, tabs, () => `terminal-${++sequence}`)
  }
  assert.deepEqual(calls.map(c => c.kind), ['tab', 'split'])
  const payloads = calls.map(c => parseTerminalPopoutPageUrl(c.url!))
  assert.equal(payloads.every(p => p?.allowHomeDirectory), true)
  assert.notEqual(payloads[0]?.scopeId, payloads[1]?.scopeId)
  assert.notEqual(payloads[0]?.terminalInstanceId, payloads[1]?.terminalInstanceId)
  assert.equal(calls[1].anchor, 7)
})

test('empty window creates normally even with Command and missing anchor never retargets', async () => {
  const { tabs, calls } = fixture()
  await performOmnibarDefaultAction('new-chat', { anchorTabId: null, groupId: null }, true, tabs)
  assert.equal(calls[0].kind, 'tab')
  await assert.rejects(performOmnibarDefaultAction('new-chat',
    { anchorTabId: 99, groupId: null }, true, tabs), /no longer available/)
  assert.equal(calls.length, 1)
})

test('blank split picker fills the captured pane for terminal/chat/help, regardless of Command', async () => {
  for (const action of ['new-terminal', 'new-chat', 'contact-team'] as const) {
    for (const commandHeld of [false, true]) {
      const { tabs, calls } = fixture()
      tabs.tabs = [{ tabId: 7, url: 'about:blank' }] as typeof tabs.tabs
      const context = { anchorTabId: 7, groupId: 'group', replaceBlankTab: true }
      const navigations: Array<{ tabId: number; url: string }> = []
      assert.deepEqual(buildOmnibarDefaultActions('p', context).map(row => [row.title, row.affordance]),
        [['New Terminal', undefined], ['New Chat', undefined], ['Contact the team', undefined]])
      const result = await performOmnibarDefaultAction(action, context, commandHeld, tabs, () => 'terminal',
        (tabId, url) => { navigations.push({ tabId, url }) })
      assert.equal(result, 7)
      assert.deepEqual(calls, [], 'must not create a standalone tab or a third split leaf')
      assert.equal(navigations.length, 1)
      assert.equal(navigations[0].tabId, 7)
      if (action === 'new-terminal') {
        assert.equal(parseTerminalPopoutPageUrl(navigations[0].url)?.ownerBrowserTabId, 7)
      } else assert.equal(navigations[0].url, action === 'contact-team' ? CONTACT_TEAM_URL : NEWTAB_URL)
    }
  }
})

test('contact opens the help page in an ordinary tab, never a split or a chat', async () => {
  for (const commandHeld of [false, true]) {
    const { tabs, calls } = fixture()
    const result = await performOmnibarDefaultAction('contact-team',
      omnibarDefaultActionContext(tabs, 7), commandHeld, tabs,
      () => { assert.fail('contact must not create a terminal session') })
    assert.equal(result, 9)
    assert.deepEqual(calls, [{ kind: 'tab', url: 'https://radius.computer/get-help' }])
  }
})

test('a stale blank-pane action cannot overwrite a navigated or closed page', async () => {
  for (const currentTabs of [[], [{ tabId: 7, url: 'https://example.test' }]]) {
    const { tabs, calls } = fixture()
    tabs.tabs = currentTabs as typeof tabs.tabs
    await assert.rejects(performOmnibarDefaultAction('new-chat',
      { anchorTabId: 7, groupId: null, replaceBlankTab: true }, false, tabs, undefined,
      () => { assert.fail('must not navigate') }), /no longer available/)
    assert.deepEqual(calls, [])
  }
})

test('project chats have one group chat command and one group terminal, with no duplicate new-tab or replacement row', () => {
  const h = projectFixture()
  const rows = buildOmnibarDefaultActions('project', h.context, 'darwin')
  assert.deepEqual(rows.map(row => [row.paletteAction, row.title]), [
    ['new-chat-in-group', 'New Chat in Group'],
    ['new-terminal-in-group', 'New Terminal in Group'],
    ['new-terminal', 'New Terminal'],
    ['new-chat', 'New Chat'],
    ['contact-team', 'Contact the team'],
  ])
  assert(rows.every(row => row.type === 'radius-action'))
  assert(rows.slice(0, -1).every(row => row.affordance === 'Hold ⌘ to split'))
  // Only the macOS native omnibar reports a held Command key.
  for (const platform of ['win32', 'linux'] as const) {
    assert(buildOmnibarDefaultActions('project', h.context, platform).every(row => row.affordance === undefined))
  }
  assert.deepEqual(buildOmnibarDefaultActions('new-tab', { ...h.context, opensNewTab: true }).map(row => row.paletteAction),
    [...groupActions, ...normalActions])
  assert.deepEqual(buildOmnibarDefaultActions('blank', { ...h.context, replaceBlankTab: true }).map(row => row.paletteAction),
    ['new-terminal', 'new-chat', 'contact-team'])
  assert.equal(omnibarDefaultActionContext(h.tabs, 8, () => h.services.readTabExtras(7)).projectChat, undefined,
    'a website in the same project does not become a chat surface')
  assert.equal(omnibarDefaultActionContext(h.tabs, 7, () => undefined).projectChat, undefined)
  assert.deepEqual(buildOmnibarDefaultActions('ungrouped', { ...h.context, groupId: null }).map(row => row.paletteAction),
    normalActions)
})

test('New Chat in Project creates a fresh conversation in the captured tab without a tab or split', async () => {
  const h = projectFixture()
  for (const command of [false, true]) assert.equal(await h.perform('new-chat-in-project', command), 7)
  assert.deepEqual(h.started, [7, 7])
  assert.deepEqual(h.grouped, [])
  assert.deepEqual(h.calls, [])
})

test('grouped actions create natively with workspace metadata and a fresh terminal in the worktree directory', async () => {
  const h = projectFixture()
  assert.equal(await h.perform('new-chat-in-group'), 9)
  assert.equal(await h.perform('new-terminal-in-group'), 9)
  assert.deepEqual(h.grouped.map(row => row.groupId), ['group', 'group'])
  assert.equal(h.grouped[0].url, undefined, 'use the grouped-chat creation/focus path')
  assert.deepEqual(h.grouped.map(row => row.extras), [h.context.projectChat, h.context.projectChat])
  assert.equal(h.grouped[0].extras?.activeConversationId, undefined)
  assert.equal(h.grouped[0].extras?.browsingSessionId, undefined)
  assert.equal(h.attached.length, 2)
  const terminal = parseTerminalPopoutPageUrl(h.grouped[1].url!)
  assert.equal(terminal?.projectPath, '/repos/radius/worktrees/feature')
  assert.equal(terminal?.projectLabel, 'Feature')
  assert.equal(terminal?.terminalInstanceId, 'fresh-terminal')
  assert.notEqual(terminal?.conversationId, 'old-chat')
  assert.equal(terminal?.allowHomeDirectory, false)
  assert.deepEqual(h.calls, [], 'unmodified group commands must not create outside the group')
})

test('project-folder terminals use the group workspace even when the opening web tab has no project', async () => {
  for (const commandHeld of [false, true]) {
    const h = projectFolderFixture()
    assert.equal(await h.perform(commandHeld), 9)
    const creation = commandHeld ? h.splits[0] : h.grouped[0]
    const terminal = parseTerminalPopoutPageUrl(creation.url!)
    assert.equal(terminal?.projectPath, '/repos/radius/worktrees/feature')
    assert.equal(terminal?.projectLabel, 'Feature')
    assert.equal(terminal?.allowHomeDirectory, false)
    assert.equal(creation.extras?.workspaceKind, 'worktree')
    assert.equal(creation.extras?.workspaceId, 'worktree-1')
    assert.equal(creation.extras?.sourceProjectPath, '/repos/radius')
    assert.equal(creation.extras?.persistenceRootPath, terminal?.projectPath)
    assert.deepEqual(h.attached, [{ tabId: 9, project: h.context.groupProject }])
    assert.deepEqual(h.calls, [])
  }
})

test('project-folder context overrides a moved tab\'s old project without copying its conversation', async () => {
  const h = projectFolderFixture({
    projectPath: '/another/project', persistenceRootPath: '/another/project',
    workspaceKind: 'project', workspaceId: 'another-workspace', sourceProjectPath: '/another/source',
    projectLabel: 'Another project', profileId: 'profile', activeConversationId: 'old-chat',
  })
  await h.perform()
  const creation = h.grouped[0]
  assert.equal(parseTerminalPopoutPageUrl(creation.url!)?.projectPath, '/repos/radius/worktrees/feature')
  assert.equal(creation.extras?.workspaceId, 'worktree-1')
  assert.equal(creation.extras?.profileId, 'profile')
  assert.equal(creation.extras?.activeConversationId, undefined)
})

test('project-folder actions reject invalid or changed folders instead of falling back to Home', async () => {
  for (const change of ['invalid-before-open', 'removed', 'replaced', 'group-rebound'] as const) {
    const h = projectFolderFixture()
    if (change === 'replaced') {
      const project = h.services.readProject(h.tabs.tabGroups[0].projectId!)!
      h.setProject({ ...project, rootPath: '/another/project' })
    } else if (change === 'group-rebound') {
      h.tabs.tabGroups = [{ ...h.tabs.tabGroups[0], projectId: 'different-project' }]
    } else h.setProject(undefined)
    if (change === 'invalid-before-open') h.tabs.tabGroups = [{ ...h.tabs.tabGroups[0], projectId: 'project:%ZZ' }]
    const context = change === 'invalid-before-open'
      ? omnibarDefaultActionContext(h.tabs, 7, h.services.readTabExtras, h.services.readProject)
      : h.context
    await assert.rejects(performOmnibarDefaultAction(
      'new-terminal-in-group', context, false, h.tabs, () => 'fresh', undefined, h.services,
    ), /original group project/)
    assert.deepEqual([h.grouped, h.splits, h.attached, h.calls], [[], [], [], []])
  }
})

test('ordinary New Terminal still opens in Home from a project folder', async () => {
  const h = projectFolderFixture()
  await performOmnibarDefaultAction('new-terminal', h.context, false, h.tabs, () => 'fresh', undefined, h.services)
  const terminal = parseTerminalPopoutPageUrl(h.calls[0].url!)
  assert.equal(terminal?.allowHomeDirectory, true)
  assert.equal(terminal?.projectPath, null)
  assert.deepEqual(h.attached, [])
})

test('Command-New Terminal inherits the native split anchor\'s project folder from either menu', async () => {
  for (const opensNewTab of [false, true]) {
    const h = projectFolderFixture({ profileId: 'profile', projectPath: '/another/project', activeConversationId: 'old-chat' })
    assert.equal(await performOmnibarDefaultAction('new-terminal', { ...h.context, opensNewTab },
      true, h.tabs, () => 'split-terminal', undefined, h.services), 9)
    assert.equal(h.splits.length, 1)
    assert.equal(h.splits[0].anchorTabId, 7)
    assert.deepEqual(h.splits[0].extras, h.context.groupProject)
    const terminal = parseTerminalPopoutPageUrl(h.splits[0].url)
    assert.equal(terminal?.projectPath, '/repos/radius/worktrees/feature')
    assert.equal(terminal?.projectLabel, 'Feature')
    assert.equal(terminal?.allowHomeDirectory, false)
    assert.equal(terminal?.terminalInstanceId, 'split-terminal')
    assert.equal(h.splits[0].extras?.profileId, 'profile')
    assert.equal(h.splits[0].extras?.activeConversationId, undefined)
    assert.deepEqual(h.attached, [{ tabId: 9, project: h.context.groupProject }])
    assert.deepEqual([h.calls, h.grouped], [[], []])
  }
})

test('blank split terminal picks the group folder and binds the existing pane before navigation', async () => {
  for (const commandHeld of [false, true]) {
    const h = projectFolderFixture({ profileId: 'profile' })
    h.tabs.tabs = [{ ...h.tabs.tabs[0], url: 'about:blank' }]
    const context = { ...h.context, replaceBlankTab: true }
    const navigations: number[] = []
    assert.equal(await performOmnibarDefaultAction('new-terminal', context, commandHeld, h.tabs,
      () => 'blank-terminal', (tabId, url) => {
        assert.deepEqual(h.attached, [{ tabId: 7, project: context.groupProject }])
        const terminal = parseTerminalPopoutPageUrl(url)
        assert.equal(terminal?.projectPath, '/repos/radius/worktrees/feature')
        assert.equal(terminal?.projectLabel, 'Feature')
        assert.equal(terminal?.allowHomeDirectory, false)
        assert.equal(terminal?.ownerBrowserTabId, 7)
        assert.equal(context.groupProject?.profileId, 'profile')
        assert.equal(context.groupProject?.workspaceId, 'worktree-1')
        navigations.push(tabId)
      }, h.services), 7)
    assert.deepEqual(navigations, [7])
    assert.deepEqual([h.calls, h.grouped, h.splits], [[], [], []], 'must not create a third pane')
  }
})

test('blank split chat seeds its inherited workspace before navigation and without a new binding', async () => {
  const h = projectFixture()
  h.tabs.tabs = [{ ...h.tabs.tabs[0], url: 'about:blank' }]
  let navigated = false
  assert.equal(await performOmnibarDefaultAction('new-chat', { ...h.context, replaceBlankTab: true }, false,
    h.tabs, undefined, (tabId, rawUrl) => {
      const url = new URL(rawUrl)
      assert.equal(tabId, 7)
      assert.equal(url.searchParams.get('projectAttached'), '1')
      assert.equal(url.searchParams.get('projectLabel'), 'Feature')
      assert.equal(rawUrl.includes('/repos/'), false)
      navigated = true
    }, h.services), 7)
  assert.equal(navigated, true)
  assert.deepEqual([h.attached, h.started, h.calls, h.splits], [[], [], [], []])
})

test('split terminals reject stale group/project context before creating, binding or navigating', async () => {
  for (const replaceBlankTab of [false, true]) {
    for (const change of ['invalid', 'removed', 'replaced', 'group-rebound', 'ungrouped', 'moved', 'closed', 'navigated'] as const) {
      if (change === 'navigated' && !replaceBlankTab) continue
      const h = projectFolderFixture()
      h.tabs.tabs = [{ ...h.tabs.tabs[0], url: replaceBlankTab ? 'about:blank' : 'https://example.test/' }]
      if (change === 'invalid') {
        h.setProject(undefined)
        h.tabs.tabGroups = [{ ...h.tabs.tabGroups[0], projectId: 'missing-project' }]
      }
      const context = { ...omnibarDefaultActionContext(h.tabs, 7, h.services.readTabExtras, h.services.readProject), replaceBlankTab }
      if (change === 'removed') h.setProject(undefined)
      if (change === 'replaced') h.setProject({
        ...h.services.readProject(context.groupProjectId!)!, rootPath: '/different/project',
      })
      if (change === 'group-rebound') h.tabs.tabGroups = [{ ...h.tabs.tabGroups[0], projectId: 'different-project' }]
      if (change === 'ungrouped') h.tabs.tabGroups = []
      if (change === 'moved') h.tabs.tabGroups = [{ ...h.tabs.tabGroups[0], id: 'another-group' }]
      if (change === 'closed') h.tabs.tabs = []
      if (change === 'navigated') h.tabs.tabs = [{ ...h.tabs.tabs[0], url: 'https://example.test/' }]
      await assert.rejects(performOmnibarDefaultAction('new-terminal', context, !replaceBlankTab, h.tabs,
        () => 'fresh', () => assert.fail('must not navigate'), h.services), /no longer available/, change)
      assert.deepEqual([h.calls, h.grouped, h.splits, h.attached], [[], [], [], []])
    }
  }
})

test('split terminals in ordinary groups preserve an attached workspace without copying conversation identity', async () => {
  const h = projectFixture()
  await h.perform('new-terminal', true)
  assert.deepEqual(h.splits[0].extras, h.context.groupProject)
  assert.equal(parseTerminalPopoutPageUrl(h.splits[0].url)?.projectPath, '/repos/radius/worktrees/feature')
  assert.equal(h.splits[0].extras?.activeConversationId, undefined)
})

test('restored folder identity opens without the chat cache and only matching extras enrich it', async () => {
  for (const matches of [false, true]) {
    const h = projectFolderFixture({
      projectPath: matches ? '/repos/radius/worktrees/feature' : '/another/project',
      workspaceKind: 'worktree', workspaceId: 'worktree-1', sourceProjectPath: '/repos/radius',
    })
    h.setProject(undefined)
    const context = omnibarDefaultActionContext(h.tabs, 7, h.services.readTabExtras, h.services.readProject)
    const action = performOmnibarDefaultAction(
      'new-terminal-in-group', context, false, h.tabs, () => 'fresh', undefined, h.services,
    )
    await action
    assert.equal(parseTerminalPopoutPageUrl(h.grouped[0].url!)?.projectPath, '/repos/radius/worktrees/feature')
    assert.equal(h.grouped[0].extras?.workspaceKind, 'worktree')
    assert.equal(h.grouped[0].extras?.workspaceId, matches ? 'worktree-1' : undefined)
    assert.equal(h.grouped[0].extras?.sourceProjectPath, matches ? '/repos/radius' : undefined)
  }
})

test('project terminal menu and blank split pane use the restored folder before chat-project hydration', async () => {
  for (const mode of ['group', 'split', 'blank'] as const) {
    const h = projectFolderFixture()
    h.setProject(undefined)
    if (mode === 'blank') h.tabs.tabs = [{ ...h.tabs.tabs[0], url: 'about:blank' }]
    const context = { ...omnibarDefaultActionContext(h.tabs, 7, h.services.readTabExtras, h.services.readProject),
      replaceBlankTab: mode === 'blank' }
    const navigations: string[] = []
    await performOmnibarDefaultAction(mode === 'group' ? 'new-terminal-in-group' : 'new-terminal',
      context, mode === 'split', h.tabs, () => 'fresh', (_id, url) => { navigations.push(url) }, h.services)
    const url = mode === 'blank' ? navigations[0] : (mode === 'group' ? h.grouped[0].url : h.splits[0].url)
    assert.equal(parseTerminalPopoutPageUrl(url!)?.projectPath, '/repos/radius/worktrees/feature')
    assert.equal(parseTerminalPopoutPageUrl(url!)?.allowHomeDirectory, false)
    assert.deepEqual(h.calls, [])
  }
})

test('project actions reject a detached or replaced workspace without changing another project', async () => {
  for (const action of ['new-chat-in-project', ...groupActions] as const) {
    for (const change of ['detach', 'project', 'workspace', 'profile', 'persistence', 'close'] as const) {
      const h = projectFixture()
      const extras = h.services.readTabExtras(7)!
      if (change === 'detach') h.setExtras(undefined)
      if (change === 'project') h.setExtras({ ...extras, projectPath: '/different' })
      if (change === 'workspace') h.setExtras({ ...extras, workspaceId: 'different' })
      if (change === 'profile') h.setExtras({ ...extras, profileId: 'different' })
      if (change === 'persistence') h.setExtras({ ...extras, persistenceRootPath: '/different' })
      if (change === 'close') h.tabs.tabs = []
      await assert.rejects(h.perform(action), /no longer available/, `${action}/${change}`)
      assert.deepEqual([h.started, h.grouped, h.attached, h.calls], [[], [], [], []])
    }
  }
  for (const action of groupActions) {
    const h = projectFixture()
    h.tabs.tabGroups = []
    await assert.rejects(h.perform(action), /original tab group/)
    assert.deepEqual(h.grouped, [])
  }
})

test('group creation keeps project metadata from chat, terminal and web tabs in both menus', async () => {
  for (const url of ['radius://chat/?id=old-chat', 'radius://terminal/', 'https://example.test/']) {
    for (const opensNewTab of [false, true]) {
      const h = projectFixture()
      h.tabs.tabs = [{ ...h.tabs.tabs[0], url }]
      const context = { ...omnibarDefaultActionContext(h.tabs, 7, h.services.readTabExtras), opensNewTab }
      assert.deepEqual(context.groupProject, h.context.groupProject)
      assert.deepEqual(buildOmnibarDefaultActions('p', context).slice(0, 2).map(row => row.paletteAction), groupActions)
      for (const action of groupActions) {
        for (const held of [false, true]) {
          await performOmnibarDefaultAction(action, context, held, h.tabs, () => 'fresh', undefined, h.services)
        }
      }
      assert(h.grouped.every(row => row.groupId === 'group' && row.extras?.projectPath === context.groupProject?.projectPath))
      assert(h.grouped.every(row => row.extras?.activeConversationId === undefined && row.extras?.browsingSessionId === undefined))
      assert.equal(parseTerminalPopoutPageUrl(h.grouped[1].url!)?.projectPath, context.groupProject?.projectPath)
      assert.equal(h.splits.length, 2)
      assert.equal(h.splits[0].url, NEWTAB_URL)
      assert(h.splits.every(row => row.anchorTabId === 7))
      assert.deepEqual(h.splits.map(row => row.extras), [context.groupProject, context.groupProject])
      assert.equal(parseTerminalPopoutPageUrl(h.splits[1].url)?.projectPath, context.groupProject?.projectPath)
      assert.equal(h.attached.length, 4)
      assert.deepEqual([h.started, h.calls], [[], []])
    }
  }
})

test('navigation within a captured group preserves grouped commands, but never replaces a non-chat page', async () => {
  const h = projectFixture()
  h.tabs.tabs = [{ ...h.tabs.tabs[0], url: 'https://example.test/' }]
  for (const action of groupActions) assert.equal(await h.perform(action), 9)
  await assert.rejects(h.perform('new-chat-in-project'), /original chat project/)
  assert.deepEqual(h.started, [])
})

test('Command-T and blank pickers cannot invoke in-place project replacement', async () => {
  for (const mode of [{ opensNewTab: true }, { replaceBlankTab: true }]) {
    const h = projectFixture()
    await assert.rejects(performOmnibarDefaultAction('new-chat-in-project', { ...h.context, ...mode },
      false, h.tabs, undefined, undefined, h.services), /original chat project/)
    assert.deepEqual([h.started, h.grouped, h.calls], [[], [], []])
  }
})

test('native grouped creation failures surface without falling back to ordinary tabs', async () => {
  for (const action of groupActions) {
    for (const held of [false, true]) {
      const { tabs, calls } = fixture()
      tabs.addTabToGroupRight = async () => null
      tabs.splitTabWithUrl = async () => null
      await assert.rejects(performOmnibarDefaultAction(action, omnibarDefaultActionContext(tabs, 7), held, tabs),
        /could not be created/)
      assert.deepEqual(calls, [])
    }
  }
})
