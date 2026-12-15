import assert from 'node:assert/strict'
import test from 'node:test'
import { openPageChatSplit, openSelectionSideChat } from '../../src/renderer/features/chat/open-page-chat-split.ts'
import { withPageContextAttachment } from '../../src/renderer/features/chat/input/chat-page-context-attachment.ts'
import { normalizeChatPageContextSeed, pageContextForChat, readChatPageContextSeedFromUrl, stripChatPageContextSeedFromUrl, withChatPageContextSeed, withPageContextMention } from '../../src/shared/chat/chat-page-context.ts'
import { createChatPageContextBootstrap } from '../../src/renderer/internal-pages/chat/page-context-bootstrap.ts'
import { hasInitialChatComposerFocus, parseChatPageUrl } from '../../src/shared/chat/chat-url.ts'
import { buildNewtabTabSnapshot } from '../../src/renderer/features/tabs/runtime/renderer-newtab-snapshot-service.ts'
import { applyBoundNewtabTabSnapshot } from '../../src/renderer/internal-pages/newtab/newtab-tab-snapshot.ts'
import { browserShellMetadataWithTabExtras, browserShellTabExtrasFromMetadata, type BrowserShellTabExtras } from '../../src/renderer/features/tabs/state/tab-extras-store.ts'
import { RendererChatConversationService } from '../../src/renderer/features/chat/host/renderer-chat-conversation-service.ts'
import { createInitialBrowserShellChatHostState } from '../../src/renderer/features/chat/host/browser-shell-chat-host-state.ts'
import { getDefaultShortcutAccelerator } from '../../src/shared/shortcuts/contracts.ts'
import { descriptorToTabAttachment } from '../../src/renderer/features/chat/input/browser-shell-mention-context.ts'
import { buildChatQuoteContext, createChatSurfaceQuoteAttachment } from '../../src/renderer/features/chat/host/chat-surface-quote-attachments.ts'
import { loadChatPageState, normalizeChatPageState, type ChatPageStatePatch } from '../../src/renderer/internal-pages/chat/chat-page-state.ts'
import { saveSideChatSelectionDraft } from '../../src/renderer/internal-pages/chat/side-chat-selection.ts'
import { sendChatSurfaceOpenSideChat } from '../../src/shared/internal-pages/chat-surface-commands.ts'

function fixture() {
  let state = createInitialBrowserShellChatHostState()
  const byId: Record<number, BrowserShellTabExtras> = {
    7: { profileId: 'profile', projectPath: '/repo/worktree', projectLabel: 'Repo',
      workspaceKind: 'worktree', workspaceId: 'worktree-1', sourceProjectPath: '/repo', browsingSessionId: 'session' },
  }
  const extras = {
    getSnapshot: () => byId,
    getExtras: (id: number) => byId[id],
    updateExtras: (id: number, patch: Partial<BrowserShellTabExtras>) => (byId[id] = { ...byId[id], ...patch }),
    removeExtras: (id: number) => { delete byId[id] },
  }
  const conversations = new RendererChatConversationService({
    getSnapshot: () => state,
    setState: update => { const next = typeof update === 'function' ? update(state) : update; const changed = next !== state; state = next; return changed },
  }, extras)
  const original = conversations.createConversationWithId({ browserTabId: 7, conversationId: 'original',
    profileId: 'profile', projectPath: '/repo/worktree', label: 'Original chat' })
  conversations.updateConversationInputState(original.scopeId, original.conversation.id, { inputValue: 'keep this draft' })
  extras.updateExtras(7, { workspaceKind: 'worktree', workspaceId: 'worktree-1', sourceProjectPath: '/repo' })
  Object.assign(state.projectsById[original.conversation.projectId!], {
    kind: 'worktree', workspaceId: 'worktree-1', sourceProjectPath: '/repo',
  })
  const calls: unknown[][] = []
  let nextId = 20
  const target = { activeTabId: 7 as number | null,
    tabGroups: [] as Parameters<typeof openPageChatSplit>[0]['tabGroups'],
    tabs: [{ tabId: 7, url: 'https://example.test/article', title: 'An article', favicons: ['https://example.test/icon.png'] }],
    splitTabWithUrl: async (...args: Parameters<Parameters<typeof openPageChatSplit>[0]['splitTabWithUrl']>) => {
      calls.push(args); const id = ++nextId; args[2]?.onTabCreated?.(id); return id
    },
  }
  let sequence = 0
  const open = () => openPageChatSplit(target, extras, () => `new-chat-${++sequence}`, conversations, id => state.projectsById[id])
  return { target, extras, conversations, original, byId, calls, open, state: () => state }
}

test('page chat creates one native right split and binds a fresh conversation only to the new tab', async () => {
  const h = fixture()
  const sourceExtras = structuredClone(h.byId[7])
  const first = await h.open()
  const second = await h.open()
  assert.notEqual(first, second)
  assert.equal(h.calls.length, 2)
  for (const [index, [url, direction, options]] of h.calls.entries()) {
    assert.equal(parseChatPageUrl(String(url)), `new-chat-${index + 1}`)
    assert.equal(new URL(String(url)).searchParams.get('projectAttached'), '1')
    assert.equal(new URL(String(url)).searchParams.get('projectLabel'), sourceExtras.projectLabel)
    assert.ok(hasInitialChatComposerFocus(String(url)))
    assert.equal(direction, 'right')
    assert.equal((options as { anchorTabId: number }).anchorTabId, 7)
    assert.equal(typeof (options as { onTabCreated: unknown }).onTabCreated, 'function')
    assert.equal((options as { tabExtras: BrowserShellTabExtras }).tabExtras.projectPath, '/repo/worktree')
  }
  assert.deepEqual(h.byId[7], sourceExtras)
  assert.equal(h.state().activeConversationIdByBrowserTabId[7], 'original')
  assert.equal(h.state().conversationsByScopeId[h.original.scopeId]?.find(c => c.id === 'original')?.inputState?.inputValue, 'keep this draft')
  const extra = h.byId[first!]!
  assert.equal(extra.activeConversationId, 'new-chat-1')
  assert.equal(extra.projectPath, '/repo/worktree')
  assert.equal(extra.workspaceId, 'worktree-1')
  assert.equal(extra.chatPageContext?.page.tabId, 'tab:7')
  assert.equal(extra.chatPageContext?.page.url, 'https://example.test/article')
  assert.equal(extra.chatPageContext?.page.label, 'An article')
  assert.equal(extra.chatPageContext?.page.favicon, 'https://example.test/icon.png')
})

test('source context is captured before split activation and internal pages remain attachable', async () => {
  for (const url of ['radius://chat/?id=original', 'radius://terminal/', 'about:blank', 'file:///tmp/example.html']) {
    const h = fixture()
    h.target.tabs[0]!.url = url
    h.target.splitTabWithUrl = async (_url, _direction, options) => {
      h.target.activeTabId = 99
      h.target.tabs[0]!.url = 'https://navigated.test/'
      options?.onTabCreated?.(21)
      return 21
    }
    await h.open()
    assert.equal(h.byId[21]?.chatPageContext?.page.url, url)
    assert.equal(h.byId[21]?.chatPageContext?.page.tabId, 'tab:7')
    assert.equal(h.byId[7]?.activeConversationId, 'original')
  }
})

test('missing/closed anchors and rejected native operations do not create a conversation or metadata', async () => {
  const h = fixture()
  const before = structuredClone(h.state())
  h.target.activeTabId = null
  assert.equal(await h.open(), null)
  h.target.activeTabId = 999
  assert.equal(await h.open(), null)
  assert.equal(h.calls.length, 0)
  h.target.activeTabId = 7
  h.target.splitTabWithUrl = async () => { throw new Error('native rejected') }
  await assert.rejects(h.open(), /native rejected/)
  assert.deepEqual(h.state(), before)
  assert.deepEqual(Object.keys(h.byId), ['7'])
})

test('page attachment survives native metadata and snapshot delivery without leaking into other chats/tabs', async () => {
  const h = fixture()
  const id = (await h.open())!
  const restored = browserShellTabExtrasFromMetadata(browserShellMetadataWithTabExtras({}, h.byId[id], false))!
  assert.deepEqual(restored.chatPageContext, h.byId[id]?.chatPageContext)
  const incoming = buildNewtabTabSnapshot(id, restored, null, x => x)
  const bound = applyBoundNewtabTabSnapshot({ ...incoming, chatPageContext: undefined }, incoming)
  assert.equal(pageContextForChat(bound.chatPageContext, 'new-chat-1', null)?.tabId, 'tab:7')
  assert.equal(pageContextForChat(bound.chatPageContext, 'another-chat', null), null)
  assert.equal(pageContextForChat(bound.chatPageContext, 'new-chat-1', 'tab:7'), null)
  assert.equal(applyBoundNewtabTabSnapshot(bound, { ...incoming, browserTabId: 99 }), bound)
})

test('the visible removable page card is the exact mention and tab attachment sent to the agent', async () => {
  const h = fixture()
  const id = (await h.open())!
  const page = h.byId[id]!.chatPageContext!.page
  let dismissed: string | null = null
  const feature = withPageContextAttachment(false, page, id => { dismissed = id })
  assert.ok(feature)
  assert.equal(feature.items[0]?.kind, 'page')
  assert.equal(feature.items[0]?.title, page.label)
  assert.equal(feature.items[0]?.countsForSubmit, false, 'Attachment alone must not auto-send')
  const mentions = withPageContextMention([], page)
  assert.deepEqual(mentions, [page])
  assert.equal(withPageContextMention(mentions, page), mentions, 'Do not attach the same tab twice')
  const attachment = descriptorToTabAttachment(mentions[0]!, { expandGroup: () => [] })
  assert.equal(attachment?.tabId, page.tabId)
  assert.equal(attachment?.url, page.url)
  feature.onRemove?.(feature.items[0]!.id)
  assert.equal(dismissed, page.id)
  assert.deepEqual(withPageContextMention([], pageContextForChat(h.byId[id]?.chatPageContext, 'new-chat-1', dismissed)), [])
})

test('page-context seed validation ignores malformed persisted data', () => {
  for (const value of [null, {}, { chatId: 'chat', page: {} }, { chatId: 'chat', page: { kind: 'browser-tab', tabId: 'invalid', url: 'https://example.test' } }]) {
    assert.equal(normalizeChatPageContextSeed(value), undefined)
  }
  assert.equal(getDefaultShortcutAccelerator('chat.split-with-page', 'darwin'), 'CommandOrControl+Shift+E')
  assert.equal(getDefaultShortcutAccelerator('chat.split-with-page', 'win32'), 'CommandOrControl+Shift+E')
})

test('an ungrouped chat gets fresh scratch state instead of reusing the source chat workspace', async () => {
  const h = fixture()
  h.byId[7] = { activeConversationId: 'original', profileId: 'profile',
    persistenceRootPath: '/scratch/original-chat' }
  const id = (await h.open())!
  assert.notEqual(h.byId[id]?.persistenceRootPath, '/scratch/original-chat')
  assert.equal(h.byId[id]?.projectPath, undefined)
  assert.equal(h.byId[7]?.activeConversationId, 'original')
  assert.equal(h.byId[id]?.chatPageContext?.page.tabId, 'tab:7')
})

test('a native null result is a failure and cannot create orphaned chat state', async () => {
  const h = fixture()
  const state = structuredClone(h.state())
  await assert.rejects(openPageChatSplit({ ...h.target, splitTabWithUrl: async () => null },
    h.extras, () => 'rejected-chat', h.conversations), /could not be created/)
  assert.deepEqual(h.state(), state)
  assert.deepEqual(Object.keys(h.byId), ['7'])
})

test('the native split URL contains context before creation ACK or the first metadata snapshot', async () => {
  const h = fixture()
  let release: (id: number) => void = () => {}
  h.target.splitTabWithUrl = (...args) => {
    h.calls.push(args)
    return new Promise<number>(resolve => { release = id => { args[2]?.onTabCreated?.(id); resolve(id) } })
  }
  const opening = h.open()
  const url = String(h.calls[0]?.[0])
  const seed = readChatPageContextSeedFromUrl(url)!
  assert.equal(seed.chatId, 'new-chat-1')
  assert.equal(seed.page.url, h.target.tabs[0]!.url)
  assert.equal(seed.page.label, 'An article')
  assert.equal(h.byId[21], undefined, 'page boot must not depend on post-ACK tab extras')
  const initial = createChatPageContextBootstrap(url)
  assert.equal(initial.read().fresh, true)
  assert.deepEqual(pageContextForChat(initial.read().seed, seed.chatId, null), seed.page)
  release(21)
  await opening
  assert.deepEqual(h.byId[21]?.chatPageContext, seed)
})

test('bootstrap context is document-local, route-validated, removed from the URL, and survives reload/removal', () => {
  const seed = normalizeChatPageContextSeed({ chatId: 'fresh', page: {
    kind: 'browser-tab', tabId: 'tab:7', url: 'https://example.test/private?q=one#two', label: '<Article & "title">',
  } })!
  const url = withChatPageContextSeed('radius://chat/?id=fresh#keep=1', seed)
  assert.equal(new URL(url).searchParams.has('radiusPageContext'), false)
  assert.deepEqual(readChatPageContextSeedFromUrl(url), seed)
  assert.equal(readChatPageContextSeedFromUrl(url.replace('id=fresh', 'id=other')), undefined)
  assert.equal(readChatPageContextSeedFromUrl('radius://chat/?id=fresh#radiusPageContext=%7B'), undefined)
  assert.equal(withChatPageContextSeed('https://example.test/', seed), 'https://example.test/')
  let currentUrl = url
  const history = { state: { other: 'preserved' } as Record<string, unknown>,
    replaceState(state: Record<string, unknown>, _unused: string, nextUrl?: string | URL | null) {
      this.state = state
      if (nextUrl) currentUrl = String(nextUrl)
    } }
  const bootstrap = createChatPageContextBootstrap(url, history)
  assert.equal(currentUrl, 'radius://chat/?id=fresh#keep=1')
  assert.equal(history.state.other, 'preserved')
  assert.equal(bootstrap.read().fresh, true)
  const reload = createChatPageContextBootstrap(currentUrl, history)
  assert.equal(reload.read().fresh, false, 'a restored conversation must not flash the fresh-chat hero')
  assert.deepEqual(reload.read().seed, seed)
  let notifications = 0
  const release = bootstrap.subscribe(() => { notifications += 1 })
  bootstrap.dismiss('tab:7')
  bootstrap.dismiss('tab:7')
  assert.equal(notifications, 1)
  assert.equal(createChatPageContextBootstrap(currentUrl, history).read().dismissedPageContextId, 'tab:7')
  currentUrl = 'radius://chat/?id=other'
  assert.equal(createChatPageContextBootstrap(currentUrl, history).read().seed, undefined)
  assert.equal(createChatPageContextBootstrap('radius://chat/').read().seed, undefined)
  assert.equal(stripChatPageContextSeedFromUrl('https://example.test/#untouched'), 'https://example.test/#untouched')
  release()
})

test('a selection side chat splits right of the sending chat with the id its page minted', async () => {
  const h = fixture()
  h.target.tabs[0]!.url = 'radius://chat/?id=original'
  const open = (chatId: string) => openSelectionSideChat(h.target, chatId, (target, _extras, uniqueId) => (
    openPageChatSplit(target, h.extras, uniqueId, h.conversations, id => h.state().projectsById[id])
  ))
  const tabId = await open('side-chat-1')
  assert.equal(h.calls.length, 1)
  const [url, direction, options] = h.calls[0]!
  assert.equal(parseChatPageUrl(String(url)), 'side-chat-1')
  assert.equal(direction, 'right')
  assert.equal((options as { anchorTabId: number }).anchorTabId, 7)
  assert.equal(h.byId[tabId!]?.activeConversationId, 'side-chat-1')
  assert.equal(h.byId[tabId!]?.chatPageContext?.page.url, 'radius://chat/?id=original')
  assert.equal(h.byId[tabId!]?.projectPath, '/repo/worktree')
  assert.equal(h.state().activeConversationIdByBrowserTabId[7], 'original')

  // An id that already names an open chat is never rebound to a second tab.
  assert.equal(await open('original'), null)
  h.target.tabs.push({ tabId: tabId!, url: String(url), title: 'Chat', favicons: [] })
  assert.equal(await open('side-chat-1'), null)
  assert.equal(h.calls.length, 1)
})

test('a side chat selection is saved as the new chat composer draft before the split is requested', () => {
  const storage = new Map<string, string>()
  const save = (chatId: string, patch: ChatPageStatePatch) => {
    const state = normalizeChatPageState(chatId, patch)
    storage.set(chatId, JSON.stringify(state))
    return state
  }
  const chatId = saveSideChatSelectionDraft('  why does this fail?  ', () => 'side-chat-id', save)
  assert.equal(chatId, 'side-chat-id')
  const quotes = normalizeChatPageState('side-chat-id', JSON.parse(storage.get('side-chat-id')!)).composer.quoteAttachments
  assert.deepEqual(quotes, [{ id: 'selected-text-quote-side-chat-side-chat-id', text: 'why does this fail?' }])
  // The side chat page counts its own quote ids from one; the seeded id must not collide.
  assert.notEqual(createChatSurfaceQuoteAttachment('another')?.id, quotes[0]!.id)
  assert.equal(
    buildChatQuoteContext(quotes),
    '<selected_text_context>\nwhy does this fail?\n</selected_text_context>',
  )

  assert.equal(saveSideChatSelectionDraft('   ', () => 'empty', save), null)
  assert.equal(storage.has('empty'), false)
  assert.equal(saveSideChatSelectionDraft('text', () => 'unsaved', () => null), null)
  // Without page storage the real store declines, so no split is requested.
  assert.equal(saveSideChatSelectionDraft('text', () => 'no-storage'), null)
  assert.equal(loadChatPageState('no-storage'), null)

  const posted: unknown[] = []
  sendChatSurfaceOpenSideChat((channel, payload) => posted.push({ channel, payload }), 'side-chat-id')
  assert.deepEqual(posted, [{ channel: 'chat:open-side-chat', payload: { chatId: 'side-chat-id' } }])
})
