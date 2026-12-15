import assert from 'node:assert/strict'
import test from 'node:test'
import { prepareWindowSplitUrl } from '../../src/main/browser-runtime/split-url-policy'
import { windowSplitUrlCreator } from '../../src/main/browser-runtime/window-split-url'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import type { NativeSessionWindow } from '@inspector/browser-runtime/electron'
import { browserShellTabExtrasFromMetadata } from '@shared/tabs/tab-extras'
import { buildRadiusCoreChatPageUrl, parseChatPageUrl } from '@shared/chat/chat-url'
import { withChatPageContextSeed, readChatPageContextSeedFromUrl } from '@shared/chat/chat-page-context'
import { buildRadiusCoreTerminalPopoutPageUrl, parseTerminalPopoutPageUrl } from '@shared/internal-pages/urls'
import { readChatCreationSeed } from '@shared/chat/chat-creation-seed'
import { projectIdForRootPath } from '@shared/workspaces/project-record'

const runtime = { provider: 'codex' as const, model: 'gpt-test', intelligenceLevel: 'high' as const,
  speed: 'standard' as const, agentExecutionMode: 'project' as const }
function model(): BrowserWindowModel {
  return { revision: 3, layoutRevision: 2, activeTabId: 1, ids: [1],
    states: [{ id: 1, groupId: 7, url: 'radius://settings', metadata: { radius: { tabExtras: {
      profileId: 'profile', projectPath: '/old', activeConversationId: 'source-chat', persistenceRootPath: '/scratch',
    } } } }], groups: [{ id: 7, collapsed: false, title: 'Repo', metadataJson: JSON.stringify({ radius: { group: {
      kind: 'project-chat', id: 'group', projectId: projectIdForRootPath('/repo'),
    } } }) }], layout: { slots: [{ id: 'slot', root: { kind: 'leaf', id: 'cell', tabId: 1 } }],
      activeSlotId: 'slot', focusedCellId: 'cell' } }
}
const page = { chatId: 'destination', page: { kind: 'browser-tab' as const, path: 'browser-tab',
  id: 'tab:1', tabId: 'tab:1', url: 'radius://settings', label: 'Settings' } }
const chatUrl = withChatPageContextSeed(buildRadiusCoreChatPageUrl('destination'), page)

test('new page-chat split inherits native group scope but only explicit destination runtime and page context', () => {
  const before = model(), copy = structuredClone(before)
  const prepared = prepareWindowSplitUrl(before, 1, chatUrl, { projectPath: '/repo',
    startChatRuntime: runtime, chatPageContext: page }, 'profile', null, () => 'birth')
  const extras = browserShellTabExtrasFromMetadata(prepared.metadata)
  assert.equal(extras?.projectPath, '/repo')
  assert.equal(extras?.persistenceRootPath, '/repo')
  assert.equal(extras?.activeConversationId, undefined)
  assert.deepEqual(extras?.startChatRuntime, runtime)
  assert.deepEqual(extras?.chatPageContext, page)
  assert.equal(parseChatPageUrl(prepared.url), 'destination')
  assert.deepEqual(readChatPageContextSeedFromUrl(prepared.url), page)
  assert.equal(readChatCreationSeed(prepared.url)?.project?.label, 'Repo')
  assert.deepEqual(before, copy)
})

test('stale workspace, foreign profile and arbitrary native options fail before creation', () => {
  for (const extras of [{ projectPath: '/old' }, { profileId: 'foreign' }, { partition: 'foreign' },
    { preloadPath: '/tmp/evil' }, { activeConversationId: 'source-chat' }, { startChatRuntime: {} },
    { persistenceRootPath: '/scratch' }, { chatPageContext: { ...page, chatId: 'other-chat' } }]) {
    assert.throws(() => prepareWindowSplitUrl(model(), 1, chatUrl, extras, 'profile', null))
  }
  const stale = model(); stale.states[0].url = 'https://changed.test/'
  assert.throws(() => prepareWindowSplitUrl(stale, 1, chatUrl, undefined, 'profile', null), /attachment/)
  assert.throws(() => prepareWindowSplitUrl(model(), 99, chatUrl, undefined, 'profile', null), /anchor/)
})

test('an existing conversation keeps its identity without importing the source draft or attachment', () => {
  const url = buildRadiusCoreChatPageUrl('existing')
  const prepared = prepareWindowSplitUrl(model(), 1, url, undefined, 'profile', null)
  assert.equal(parseChatPageUrl(prepared.url), 'existing')
  assert.equal(readChatCreationSeed(prepared.url), null)
  assert.equal(browserShellTabExtrasFromMetadata(prepared.metadata)?.chatPageContext, undefined)
  assert.equal(browserShellTabExtrasFromMetadata(prepared.metadata)?.startChatRuntime, undefined)
  assert.throws(() => prepareWindowSplitUrl(model(), 1, url, { startChatRuntime: runtime }, 'profile', null), /new chat/)
})

test('terminal clone identity is fresh while explicit transfer retains instances and uses the new owner', () => {
  const raw = { scopeId: 'scope', conversationId: 'chat', terminalInstanceId: 'old-terminal',
    ownerBrowserTabId: 1, projectPath: '/repo' }
  const clone = prepareWindowSplitUrl(model(), 1, buildRadiusCoreTerminalPopoutPageUrl(raw), undefined, 'profile', null, () => 'fresh')
  assert.equal(parseTerminalPopoutPageUrl(clone.url)?.terminalInstanceId, 'terminal-fresh')
  assert.equal(parseTerminalPopoutPageUrl(clone.url)?.ownerBrowserTabId, undefined)
  const transfer = prepareWindowSplitUrl(model(), 1, buildRadiusCoreTerminalPopoutPageUrl({ ...raw, transferTerminalTabs: true }), undefined, 'profile', null)
  assert.equal(parseTerminalPopoutPageUrl(transfer.transferUrl!(42))?.ownerBrowserTabId, 42)
  assert.equal(parseTerminalPopoutPageUrl(transfer.transferUrl!(42))?.terminalInstanceId, 'old-terminal')
  assert.throws(() => prepareWindowSplitUrl(model(), 1, buildRadiusCoreTerminalPopoutPageUrl({ ...raw, projectPath: '/foreign' }), undefined, 'profile', null), /workspace/)
})

test('main URL creation uses one semantic native placement and never calls a renderer or repairs rejection', async () => {
  const calls: Record<string, unknown>[] = []
  const window = { isDestroyed: () => false, getBrowserTabObservationToken: () => null, getBrowserTabModelSnapshot: model,
    getBrowserTab: (id: number) => ({ id, focused: true }),
    applyBrowserTabModelTransaction() { throw Error('No repair') }, requestCloseBrowserTab() { throw Error('No fallback') },
    createPlacedBrowserTab(options: Record<string, unknown>) {
      calls.push(options)
      return { webContentsHandleId: 2, acceptedRevision: 4, acceptedLayoutRevision: 3 }
    },
  } as unknown as NativeSessionWindow
  const create = windowSplitUrlCreator(window, { newTabOptions: () => ({ partition: 'owned', preloadPath: '/owned',
    metadata: { radius: { surfaceInstance: 'new-instance' } } }), confirmBeforeUnload: async () => false,
    requestFocus: () => {} }, () => 'profile', () => null)
  const request = { model: model(), tabId: 1, direction: 'down' as const, url: chatUrl, authorized: () => true }
  assert.deepEqual(await create(request), { tabId: 2, acceptedRevision: 4, acceptedLayoutRevision: 3 })
  assert.deepEqual(calls[0].placement, { splitTabId: 1, direction: 'down' })
  assert.equal(calls[0].expectedRevision, 3)
  assert.equal(calls[0].partition, 'owned')
  assert.equal((calls[0].metadata as { radius: { surfaceInstance: string } }).radius.surfaceInstance, 'new-instance')
  await create({ ...request, size: 0.3, activeTab: 'anchor' })
  assert.deepEqual(calls[1].placement, { splitTabId: 1, direction: 'down', size: 0.3, activeTab: 'anchor' })
  await assert.rejects(create({ ...request, authorized: () => false }), /authorized/)
  window.createPlacedBrowserTab = () => null
  await assert.rejects(create(request), /rejected/)
  assert.equal(calls.length, 2)
})

test('terminal transfer is inert until its native id exists and late authorization or destination changes cannot attach it', async () => {
  for (const change of ['none', 'revoked', 'navigated', 'closed'] as const) {
    const native = model(), calls: unknown[][] = []
    let allowed = true
    const window = { isDestroyed: () => false, getBrowserTabObservationToken: () => null, getBrowserTabModelSnapshot: () => native,
      applyBrowserTabModelTransaction() { throw Error('No repair') }, requestCloseBrowserTab() { throw Error('No fallback') },
      getBrowserTab: (id: number) => {
        const tab = native.states.find(tab => tab.id === id)
        return tab ? { ...tab, webContentsHandleId: id, focused: true } : null
      },
      createPlacedBrowserTab(options: Record<string, unknown>) {
        calls.push(['create', options.url])
        native.states.push({ id: 2, url: change === 'navigated' ? 'https://elsewhere.test/' : 'about:blank' })
        if (change === 'revoked') allowed = false
        if (change === 'closed') native.states.pop()
        return { webContentsHandleId: 2, acceptedRevision: 4, acceptedLayoutRevision: 3 }
      },
      navigateBrowserTab: (id: number, url: string) => { calls.push(['navigate', id, url]); return true },
    } as unknown as NativeSessionWindow
    const create = windowSplitUrlCreator(window, { newTabOptions: () => ({}), confirmBeforeUnload: async () => false,
      requestFocus: (id, mode) => { calls.push(['focus', id, mode]) } }, () => 'profile', () => null)
    const pending = create({ model: native, tabId: 1, direction: 'right', authorized: () => allowed,
      url: buildRadiusCoreTerminalPopoutPageUrl({ scopeId: 'scope', conversationId: 'chat', terminalInstanceId: 'pty',
        ownerBrowserTabId: 1, transferTerminalTabs: true, projectPath: '/repo' }) })
    if (change === 'none') {
      assert.equal((await pending as { tabId: number }).tabId, 2)
      assert.equal(parseTerminalPopoutPageUrl(calls[1][2] as string)?.ownerBrowserTabId, 2)
      assert.deepEqual(calls[2], ['focus', 2, 'default'], 'focus follows destination-scoped navigation')
    } else {
      await assert.rejects(pending)
      assert.equal(calls.length, 1)
    }
    assert.deepEqual(calls[0], ['create', 'about:blank'])
  }
})

for (const kind of ['terminal', 'chat', 'web'] as const) {
  for (const change of ['none', 'anchor', 'switched', 'closed', 'revoked', 'profile', 'destroyed'] as const) {
    test(`${kind} split requests exact native input ownership only while selected: ${change}`, async () => {
      const calls: unknown[][] = []
      let created = false
      const window = { isDestroyed: () => created && change === 'destroyed',
        getBrowserTabModelSnapshot: model,
        getBrowserTabObservationToken: () => null,
        applyBrowserTabModelTransaction() { throw Error('No repair') },
        requestCloseBrowserTab() { throw Error('No fallback') },
        getBrowserTab: (id: number) => change === 'closed' ? null : { id, focused: change !== 'switched' },
        createPlacedBrowserTab() {
          calls.push(['create']); created = true
          return { webContentsHandleId: 2, acceptedRevision: 4, acceptedLayoutRevision: 3 }
        },
      } as unknown as NativeSessionWindow
      const create = windowSplitUrlCreator(window, { newTabOptions: () => ({}), confirmBeforeUnload: async () => false,
        requestFocus: (id, mode) => calls.push(['focus', id, mode]) },
      () => created && change === 'profile' ? 'other' : 'profile', () => null)
      const url = kind === 'terminal' ? buildRadiusCoreTerminalPopoutPageUrl({ scopeId: 'shortcut',
        conversationId: 'shortcut', terminalInstanceId: 'shortcut', projectPath: '/repo' })
        : kind === 'chat' ? chatUrl : 'https://example.test/'
      const receipt = await create({ model: model(), tabId: 1, direction: 'down', url,
        ...(change === 'anchor' ? { activeTab: 'anchor' as const } : {}),
        authorized: () => !created || change !== 'revoked' })
      assert.equal((receipt as { tabId: number }).tabId, 2)
      assert.deepEqual(calls, change === 'none' ? [['create'], ['focus', 2, 'default']] : [['create']])
    })
  }
}
