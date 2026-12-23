import assert from 'node:assert/strict'
import test from 'node:test'
import { AgentTabsOwnershipStore } from '../../src/shared/tabs/agent-tabs-ownership-store'
import { NativeAgentTabsService } from '../../src/main/features/browser-harness/agent-tabs/native-agent-tabs-service'
import { nativeAgentTabSnapshot } from '../../src/main/features/browser-harness/agent-tabs/native-agent-tab-snapshot'
import type { BrowserWindowModel, BrowserWindowCommand } from '../../src/shared/browser-runtime/window-session'
import type { AgentTabsCommand } from '../../src/shared/tabs/agent-tabs'

function fixture() {
  const model: BrowserWindowModel = { revision: 0, layoutRevision: 0, ids: [1, 2], activeTabId: 1,
    states: [1, 2].map(id => ({ id, browserTabId: id, browserWindowId: 93, url: `https://example.test/${id}`, groupId: -1 })),
    groups: [], layout: { slots: [], activeSlotId: null, focusedCellId: null } }
  const ownership = new AgentTabsOwnershipStore()
  const commands: BrowserWindowCommand[] = []
  const transactions: unknown[] = []
  let failGroup = false
  let closeAccepted = true
  const service = new NativeAgentTabsService({ read: () => model,
    execute: async command => {
      commands.push(command)
      if (command.type === 'open') {
        const id = model.ids.length + 1
        model.ids.push(id); model.states.push({ id, browserWindowId: 93, url: command.url })
        if (command.active) model.activeTabId = id
        return { tabId: id }
      }
      if (command.type === 'close') return { closed: closeAccepted }
      return { materialized: true }
    },
    transaction: plan => { transactions.push(plan); return { success: !failGroup, error: 'rejected group' } },
  }, ownership)
  const run = (command: Omit<AgentTabsCommand, 'requestId'>) => service.handleCommand({
    requestId: 'test', ownerId: 'owner', ...command,
  } as AgentTabsCommand)
  return { model, ownership, commands, transactions, service, run,
    failGrouping: () => { failGroup = true }, cancelClose: () => { closeAccepted = false } }
}

test('native background open owns policy before atomic grouping and retains native window identity', async () => {
  const f = fixture()
  const reply = await f.run({ kind: 'open', url: 'https://agent.test/', groupTitle: '  Task  A  ' } as AgentTabsCommand)
  assert.equal(reply.ok, true)
  assert.equal(reply.tab?.identity.browserWindowId, '93')
  assert.equal(f.model.activeTabId, 1)
  assert.deepEqual([...f.ownership.ownedTabIds()], [3])
  assert.deepEqual(f.commands, [{ type: 'open', url: 'https://agent.test/', active: false }])
  assert.equal(f.transactions.length, 1)
  const transaction = f.transactions[0] as { operations: Array<{ wcIds: number[]; title: string; metadata: unknown }> }
  assert.deepEqual(transaction.operations[0].wcIds, [3])
  assert.equal(transaction.operations[0].title, 'Task A')
  assert.equal(JSON.stringify(transaction).includes('owner'), false, 'owner/lease secrets are not native metadata')
})

test('claim materializes without activation or grouping; borrowed tabs remain persistent', async () => {
  const f = fixture()
  assert.equal((await f.run({ kind: 'commitClaim', tabId: '2' } as AgentTabsCommand)).ok, true)
  assert.deepEqual(f.commands, [{ type: 'materialize', tabId: 2 }])
  assert.equal(f.model.activeTabId, 1)
  assert.equal(f.ownership.ownership(2), 'borrowed')
  assert.deepEqual([...f.ownership.ownedTabIds()], [])
  assert.deepEqual(f.transactions, [])
})

test('invalid, conflicting, foreign and chat identities fail without mutating policy', async () => {
  const f = fixture()
  f.model.states.push({ id: 5, url: 'radius://chat/?id=conversation' })
  for (const input of [{ tabId: '999' }, { tabId: 'bad' }, { tabId: '1', browserTabId: '2' }, { tabId: '5' }]) {
    assert.equal((await f.run({ kind: 'commitClaim', ...input } as AgentTabsCommand)).ok, false)
  }
  assert.deepEqual(f.commands, [])
  assert.equal(f.ownership.getVersion(), 0)
})

test('release closes only a final owned reference; cancellation makes the retained page persistent', async () => {
  const f = fixture()
  f.ownership.set(2, { ownership: 'owned' }, 'owner')
  f.ownership.set(2, { ownership: 'borrowed' }, 'other')
  await f.run({ kind: 'release', tabId: '2', closeOwned: true } as AgentTabsCommand)
  assert.deepEqual(f.commands, [])
  f.ownership.deleteOwner('other')
  f.ownership.set(2, { ownership: 'owned' }, 'owner')
  f.cancelClose()
  const result = await f.run({ kind: 'release', tabId: '2', closeOwned: true } as AgentTabsCommand)
  assert.equal(result.ok && result.tab?.tabId, '2')
  assert.equal(f.ownership.ownership(2), null)
})

test('native popup ownership inherits multiple owners and release removes only its owner', async () => {
  const f = fixture()
  f.ownership.set(1, { ownership: 'owned', groupTitle: 'Task' }, 'owner')
  f.ownership.set(1, { ownership: 'borrowed' }, 'other')
  f.service.inheritPopup(1, 2)
  assert.equal(f.ownership.get(2, 'other')?.ownership, 'borrowed')
  assert.deepEqual([...f.ownership.ownedTabIds()], [1, 2])
  await f.run({ kind: 'releaseOwner' })
  assert.deepEqual([...f.ownership.ownedTabIds()], [])
  assert.equal(f.ownership.ownership(2), 'borrowed')
})

test('rejected native grouping cannot expose a newly owned tab to persistence', async () => {
  const f = fixture()
  f.failGrouping()
  assert.equal((await f.run({ kind: 'open' })).ok, false)
  assert.deepEqual([...f.ownership.ownedTabIds()], [3])
  await f.run({ kind: 'releaseOwner' })
  assert.deepEqual([...f.ownership.ownedTabIds()], [])
})

test('native snapshots publish one tab identity and retain the restored site favicon', () => {
  const snapshot = nativeAgentTabSnapshot({ id: 81, browserTabId: 81, browserWindowId: 93,
    title: 'Home', url: 'https://x.com/home', favicons: ['https://abs.twimg.com/favicons/twitter.3.ico'] }, null, null)
  assert.deepEqual(snapshot.identity, { tabId: '81', browserTabId: '81', browserWindowId: '93',
    targetId: null, targetWebContentsId: null })
  assert.equal(snapshot.favicon, 'https://abs.twimg.com/favicons/twitter.3.ico')
  assert.equal('webContentsId' in snapshot, false)
  assert.equal('rendererWebContentsId' in snapshot.identity, false)
  assert.equal(snapshot.active, false)
})

test('native resolution accepts public and legacy id prefixes without falling back on conflicts', async () => {
  const f = fixture()
  for (const tabId of ['1', 'tab_1', 'wc:1']) {
    const result = await f.run({ kind: 'resolve', tabId } as AgentTabsCommand)
    assert.equal(result.ok && result.tab?.tabId, '1')
  }
  for (const input of [{ tabId: '1', browserTabId: '2' }, { targetId: 'bad' }, { url: 'https://missing.test/' }]) {
    assert.equal((await f.run({ kind: 'resolve', ...input } as AgentTabsCommand)).ok, false)
  }
  assert.deepEqual(f.commands, [])
  assert.equal(f.ownership.getVersion(), 0)
})

test('claim and release preserve single-member and populated native user groups', async () => {
  for (const members of [[2], [1, 2]]) {
    const f = fixture()
    f.model.groups = [{ id: 7, title: 'User project', collapsed: true }]
    for (const tab of f.model.states) if (members.includes(tab.id)) tab.groupId = 7
    const before = structuredClone(f.model)
    assert.equal((await f.run({ kind: 'commitClaim', tabId: '2' } as AgentTabsCommand)).ok, true)
    const released = await f.run({ kind: 'release', tabId: '2', closeOwned: true } as AgentTabsCommand)
    assert.equal(released.ok && released.tab?.groupId, '7')
    assert.deepEqual(f.model, before)
    assert.deepEqual(f.transactions, [])
    assert.deepEqual(f.commands, [{ type: 'materialize', tabId: 2 }])
  }
})

test('a borrowed opener passes policy to its child without moving either native group', () => {
  const f = fixture()
  f.model.states[0].groupId = 8
  f.model.states[1].groupId = 9
  f.ownership.set(1, { ownership: 'borrowed' }, 'owner')
  f.service.inheritPopup(1, 2)
  assert.equal(f.ownership.get(2, 'owner')?.ownership, 'borrowed')
  assert.deepEqual(f.model.states.map(tab => tab.groupId), [8, 9])
  assert.deepEqual(f.transactions, [])
  assert.deepEqual(f.commands, [])
})

test('agent list excludes conversations and unowned background newtabs, but includes owned newtabs', async () => {
  const f = fixture()
  f.model.states = [{ id: 1, url: 'https://example.test/' }, { id: 2, url: 'radius://chat/' },
    { id: 3, url: 'radius://chat/?id=conversation' }]
  f.model.ids = [1, 2, 3]
  let result = await f.run({ kind: 'list' })
  assert.deepEqual(result.ok && result.tabs?.map(tab => tab.tabId), ['1'])
  f.ownership.set(2, { ownership: 'owned' }, 'owner')
  result = await f.run({ kind: 'list' })
  assert.deepEqual(result.ok && result.tabs?.map(tab => tab.tabId), ['1', '2'])
  f.ownership.deleteOwner('owner')
  f.model.activeTabId = 2
  result = await f.run({ kind: 'list' })
  assert.deepEqual(result.ok && result.tabs?.map(tab => tab.tabId), ['1', '2'])
})

test('agent list, resolve and claim reject privileged internal tabs and chat aliases', async () => {
  const f = fixture()
  const blocked = [
    'file:///etc/passwd',
    'chrome://password-manager/passwords',
    'chrome://history',
    'chrome-extension://abcdefghijklmnopabcdefghijklmnop/pages/terminal/index.html',
    'radius://files/',
    'radius://terminal/',
    'radius://project-settings/',
    'radius://chat/?id=conversation',
    'radius://newtab/?id=conversation',
    'chrome://newtab/?id=conversation',
    'javascript:alert(1)',
  ]
  f.model.states = [
    { id: 1, url: 'https://example.test/' },
    ...blocked.map((url, index) => ({ id: index + 2, url })),
  ]
  f.model.ids = f.model.states.map(tab => tab.id)
  f.model.activeTabId = 2

  const listed = await f.run({ kind: 'list' })
  assert.deepEqual(listed.ok && listed.tabs?.map(tab => tab.tabId), ['1'])

  for (const tab of f.model.states.slice(1)) {
    const resolved = await f.run({ kind: 'resolve', tabId: String(tab.id) } as AgentTabsCommand)
    assert.equal(resolved.ok, false, `resolve ${tab.url}`)
    const claimed = await f.run({ kind: 'commitClaim', tabId: String(tab.id) } as AgentTabsCommand)
    assert.equal(claimed.ok, false, `claim ${tab.url}`)
  }
  assert.deepEqual(f.commands, [])
  assert.equal(f.ownership.getVersion(), 0)
})

test('agent open accepts only safe web or start URLs', async () => {
  const f = fixture()
  const allowed = await f.run({ kind: 'open', url: 'radius://newtab/?projectAttached=1' } as AgentTabsCommand)
  assert.equal(allowed.ok, true)
  assert.deepEqual(f.commands.at(-1), {
    type: 'open',
    url: 'radius://chat/?projectAttached=1',
    active: false,
  })

  for (const url of [
    'file:///etc/passwd',
    'chrome://settings/passwords',
    'chrome://history',
    'radius://files/',
    'radius://chat/?id=conversation',
    'radius://newtab/?id=conversation',
    'javascript:alert(1)',
  ]) {
    const result = await f.run({ kind: 'open', url } as AgentTabsCommand)
    assert.equal(result.ok, false, `open ${url}`)
    assert.match(result.ok ? '' : result.error ?? '', /open http\(s\)|Invalid|Agent Tabs/)
  }
  assert.equal(f.commands.length, 1)
})

test('only an unpinned agent task group is reused for a newly owned tab', async () => {
  for (const pinned of [false, true]) {
    const f = fixture()
    f.model.groups = [{ id: 7, title: 'Agent Task', collapsed: true,
      metadataJson: JSON.stringify({ radius: { group: { kind: 'agent', pinned } } }) }]
    assert.equal((await f.run({ kind: 'open' })).ok, true)
    const plan = f.transactions[0] as { operations: Array<{ groupId?: number; metadata?: unknown }> }
    assert.equal(plan.operations[0].groupId, pinned ? undefined : 7)
    if (pinned) assert.equal(JSON.stringify(plan.operations[0].metadata).includes('"pinned":false'), true)
  }
})

test('releasing an ungrouped borrowed tab clears only its policy and does not close it', async () => {
  const f = fixture()
  f.ownership.set(2, { ownership: 'borrowed' }, 'owner')
  const result = await f.run({ kind: 'release', tabId: '2', closeOwned: true } as AgentTabsCommand)
  assert.equal(result.ok && result.tab?.groupId, null)
  assert.equal(f.ownership.get(2), undefined)
  assert.deepEqual(f.commands, [])
  assert.deepEqual(f.transactions, [])
})

test('concurrent native claims give control to one agent until it releases the tab', async () => {
  const f = fixture()
  const claims = await Promise.all([
    f.run({ kind: 'commitClaim', ownerId: 'first', targetId: 'wc:2' } as AgentTabsCommand),
    f.run({ kind: 'commitClaim', ownerId: 'second', tabId: 'tab_2' } as AgentTabsCommand),
  ])
  assert.equal(claims.filter(claim => claim.ok).length, 1)
  assert.match(claims.find(claim => !claim.ok)?.error ?? '', /Another browser-use agent controls this tab/)
  const winner = claims[0].ok ? 'first' : 'second'
  const contender = winner === 'first' ? 'second' : 'first'
  const claim = (ownerId: string) => f.run({ kind: 'commitClaim', ownerId, tabId: '2' } as AgentTabsCommand)
  assert.equal(f.ownership.get(2, contender), undefined)
  assert.equal((await claim(winner)).ok, true)

  f.ownership.setOwnerControlState(winner, 'stale')
  assert.equal((await claim(contender)).ok, false, 'a reconnect can restore the current agent')
  await f.run({ kind: 'release', ownerId: winner, tabId: '2' } as AgentTabsCommand)

  assert.equal((await claim(contender)).ok, true)
  assert.equal(f.model.activeTabId, 1)
})
