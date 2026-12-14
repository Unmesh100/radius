import assert from 'node:assert/strict'
import { nativeTabMoveStructure } from '../../src/main/browser-runtime/tab-move-fence'
import test from 'node:test'
import { BrowserWindowSession } from '../../src/main/browser-runtime/window-session'
import { MainAppKitAdapter } from '../../src/main/browser-runtime/main-appkit-adapter'
import { projectAppKitWindow } from '../../src/shared/browser-runtime/appkit-projection'
import { sanitizeNativeBrowserShellState } from '../../src/shared/native-shell/sanitize'
import { buildRadiusCoreExtensionSurfaceUrl } from '../../src/shared/radius-core-surfaces'
import {
  getChatPageConversationFaviconDataUri,
  getChatPageDoneFaviconDataUri,
} from '../../src/shared/tabs/page-favicon'
import type { BrowserWindowCommand, BrowserWindowModel } from '../../src/shared/browser-runtime/window-session'
import type { NativeBrowserShellCommandResult, NativeBrowserShellIntent, NativeBrowserShellState } from '../../src/shared/native-shell/contracts'
import type { TabContextMenuShowResponse } from '../../src/shared/tabs/tab-context-menu'

import { getChatAppFavicon } from '../../src/shared/tabs/chat-app-favicon'

const presentation = { shellId: 'main', profileName: 'Test', accentColor: '#4285f4', dark: false, privateWindow: false }

test('fresh renderer envelopes retain equal owned rows without aliasing caller input', () => {
  const f = setup()
  f.adapter.present({ ...structuredClone(f.states.at(-1)!), shellId: 'renderer', revision: 100 })
  f.adapter.refresh(true)
  const first = f.adapter.presentedTabs
  const envelope = { ...structuredClone(f.states.at(-1)!), shellId: 'renderer', revision: 101 }
  delete envelope.tabs[0].faviconStatus
  const publications = f.states.length
  f.adapter.present(envelope)
  assert.equal(f.states.length, publications, 'Equal wire values must not cause another bridge write')
  f.adapter.refresh(true)
  const retained = f.adapter.presentedTabs
  assert.equal(retained.length, first.length)
  for (let i = 0; i < first.length; i++) assert.equal(retained[i], first[i])
  envelope.tabs[0].favicons.push('data:image/png;base64,foreign')
  f.adapter.refresh(true)
  assert.ok(!f.adapter.presentedTabs[0].favicons.includes('data:image/png;base64,foreign'))
  f.adapter.dispose(); f.session.dispose()
})

test('main projection provides product icons and native cached website pixels without a renderer', () => {
  const f = setup()
  f.change({ ids: [11, 22, 33], states: [
    { id: 11, url: 'radius://chat/' }, { id: 22, url: 'radius://terminal/?scopeId=test' },
    { id: 33, url: 'https://one.test/' },
  ] })
  const model = f.session.getSnapshot().model
  const images = new Map([[33, 'data:image/png;base64,AA==']])
  const state = projectAppKitWindow(model, { ...presentation, favicons: images }, 1)
  assert(state.tabs.every(tab => tab.favicons[0]?.startsWith('data:image/')))
  assert.notEqual(state.tabs[0].favicons[0], state.tabs[1].favicons[0])
  assert.equal(state.tabs[2].favicons[0], images.get(33))
  assert.equal('favicons' in state, false)
  f.adapter.dispose(); f.session.dispose()
})

test('AppKit clears the unresolved agent icon when the renderer clears the unread indicator', () => {
  const f = setup()
  const chatUrl = 'radius://chat/?id=first'
  f.change({ states: [{ id: 11, url: buildRadiusCoreExtensionSurfaceUrl('chat', { query: { id: 'first' } })! }] })
  const model = f.session.getSnapshot().model
  const native = projectAppKitWindow(model, presentation, 1)
  const rendererChat = { ...native.tabs[0], url: chatUrl }
  const darkPresentation = { ...presentation, dark: true }
  const unread = projectAppKitWindow(model, darkPresentation, 2, {
    ...native,
    tabs: [{ ...rendererChat, faviconStatus: 'done', favicons: [getChatPageDoneFaviconDataUri()] }],
  })
  assert.deepEqual(unread.tabs[0].favicons, [getChatPageDoneFaviconDataUri(null, 'dark')])

  const readChat = { ...rendererChat, favicons: [getChatPageConversationFaviconDataUri()] }
  const read = projectAppKitWindow(model, darkPresentation, 3, { ...native, tabs: [readChat] })
  assert.deepEqual(read.tabs[0].favicons, [getChatPageConversationFaviconDataUri('dark')])
  assert.equal(read.tabs[0].faviconStatus, undefined)

  const stale = projectAppKitWindow(model, darkPresentation, 4, {
    ...native, tabs: [{ ...readChat, url: 'radius://chat/?id=previous' }],
  })
  assert.deepEqual(stale.tabs[0].favicons, [getChatPageConversationFaviconDataUri('dark')])
  f.adapter.dispose(); f.session.dispose()
})

test('AppKit paints the seeded agent favicon on the first frame of a new chat', () => {
  const f = setup()
  f.change({ states: [{ id: 11, url: 'radius://chat/', metadata: { radius: { tabExtras: {
    startChatRuntime: { provider: 'claude-code', model: 'claude-sonnet-4-5', intelligenceLevel: 'medium', speed: 'standard', agentExecutionMode: 'project' },
  } } } }] })
  const native = projectAppKitWindow(f.session.getSnapshot().model, presentation, 1)
  assert.deepEqual(native.tabs[0].favicons, [getChatAppFavicon('claude', false)])
  f.adapter.dispose(); f.session.dispose()
})

test('AppKit preserves the active conversation’s app artwork through working, attention and read states', () => {
  const f = setup()
  const url = 'radius://chat/?id=first'
  f.change({ states: [{ id: 11, url }] })
  const model = f.session.getSnapshot().model
  const native = projectAppKitWindow(model, presentation, 1)
  const tab = native.tabs[0]
  for (const faviconStatus of ['streaming', 'done', undefined] as const) {
    const icon = getChatAppFavicon('claude', faviconStatus === 'done')!
    const supplemental = { ...native, tabs: [{ ...tab, faviconStatus, favicons: [icon] }] }
    const state = projectAppKitWindow(model, presentation, 2, supplemental)
    assert.deepEqual(state.tabs[0].favicons, [icon])
    assert.equal(state.tabs[0].faviconStatus, faviconStatus)
    const previous = { ...supplemental.tabs[0], url: 'radius://chat/?id=previous' }
    const stale = projectAppKitWindow(model, presentation, 3, { ...native, tabs: [previous] })
    assert.equal(stale.tabs[0].faviconStatus, undefined)
    assert.deepEqual(stale.tabs[0].favicons, [getChatPageConversationFaviconDataUri()])
  }
  f.adapter.dispose(); f.session.dispose()
})

test('project folder menu is main-owned and does not replay its native worktree command', () => {
  const f = setup()
  f.change({ states: [{ id: 11, groupId: 7 }], groups: [{ id: 7, title: 'Project', collapsed: false,
    metadataJson: JSON.stringify({ radius: { group: { id: 'project', kind: 'project-chat', projectId: 'project:%2Frepo' } } }) }] })
  f.menuResult({ action: 'create-worktree', handledInNative: true })
  const state = f.states.at(-1)!
  const intent = { protocolVersion: state.protocolVersion, shellId: state.shellId, commandId: 'project-menu',
    sourceRevision: state.revision, sourceNativeRevision: state.nativeRevision,
    sourceNativeLayoutRevision: state.nativeLayoutRevision, action: 'open-section-context-menu' as const,
    sectionId: state.tabSections[0].id, collapsed: false, point: { x: 20, y: 30 },
    anchorRect: { x: 0, y: 0, width: 100, height: 40 } }
  f.dispatch(intent)
  assert.deepEqual(f.menus, [{ appearance: 'light', sectionId: 'project:%2Frepo',
    presentationTarget: 'native-shell-section', nativeAnchorPoint: intent.point,
    items: [{ kind: 'action', action: 'create-worktree', label: 'New Worktree',
      identifier: 'radius.context-menu.action.create-worktree', enabled: true }] }])
  assert.equal(f.replies.at(-1)?.status, 'accepted')
  assert.deepEqual(f.commands, [])
  assert.deepEqual(f.forwarded, [])
  f.dispatch({ ...intent, commandId: 'foreign-menu', sectionId: 'project:%2Fforeign' })
  assert.equal(f.replies.at(-1)?.status, 'failed')
  assert.equal(f.menus.length, 1)
  f.adapter.dispose(); f.session.dispose()
})

test('project sections and native worktree intents do not trust supplemental folder identities', async () => {
  const f = setup({ status: 'completed', value: { workspaceId: 'created', setupStarted: false } })
  f.change({ states: [{ id: 11, groupId: 7, metadata: { radius: { tabExtras: { projectPath: '/checkout',
    projectLabel: 'Feature', workspaceKind: 'worktree', sourceProjectPath: '/source' } } } }],
    groups: [{ id: 7, title: 'Feature', collapsed: false, metadataJson: JSON.stringify({ radius: { group: {
      id: 'workspace', kind: 'project-chat', projectId: 'project:%2Fcheckout', workspaceKind: 'worktree' } } }) }] })
  const native = f.states.at(-1)!
  assert.equal(native.tabSections[0].rootPath, '/source')
  f.adapter.present({ ...native, shellId: 'renderer', revision: 100, tabSections: [
    { ...native.tabSections[0], rootPath: '/foreign', groupIds: ['foreign'], collapsed: true },
  ] })
  const state = f.states.at(-1)!
  assert.deepEqual(state.tabSections[0], { id: 'project:%2Fsource', rootPath: '/source', title: 'source',
    groupIds: ['workspace'], collapsed: true })
  f.dispatch({ protocolVersion: state.protocolVersion, shellId: state.shellId, commandId: 'worktree',
    sourceRevision: state.revision, sourceNativeRevision: state.nativeRevision,
    sourceNativeLayoutRevision: state.nativeLayoutRevision, action: 'new-worktree-in-section', sectionId: state.tabSections[0].id })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.commands, [{ type: 'capability', capability: 'worktree-creation', command: 'create',
    argument: { rootPath: '/source', afterGroupIds: ['workspace'], promptForName: false } }])
  assert.equal(f.forwarded.length, 0)
  assert.equal(f.replies.at(-1)?.status, 'accepted')
  f.adapter.dispose(); f.session.dispose()
})

test('main-owned naming progress wins over stale optional presentation without altering native metadata', () => {
  const f = setup()
  f.change({ groups: [{ id: 7, title: 'Group 1', collapsed: false,
    metadataJson: JSON.stringify({ radius: { group: { id: 'new', kind: 'user' } } }) }] })
  const model = f.session.getSnapshot().model
  const progress = new Map([['new', { loading: true, generation: 2 }]])
  const state = projectAppKitWindow(model, { ...presentation, groupNameProgress: progress }, 1, f.states.at(-1)!)
  assert.equal(state.tabGroups[0].nameLoading, true)
  assert.equal(state.tabGroups[0].nameGeneration, 2)
  assert.equal('groupNameProgress' in state, false)
  assert.equal(model.revision, 1)
  f.adapter.dispose(); f.session.dispose()
})
test('AppKit title projection uses native override metadata before and after an adapter attaches', () => {
  const f = setup()
  f.change({ states: [{ id: 11, title: 'Page', url: 'https://one.test', metadata: { radius: { tab: { titleOverride: 'Saved name' } } } }] })
  const state = f.states.at(-1)!
  assert.equal(state.tabs[0].title, 'Saved name')
  const model = f.session.getSnapshot().model
  assert.equal(projectAppKitWindow(model, presentation, 1, { ...state, tabs: [{ ...state.tabs[0], title: 'Stale renderer' }] }).tabs[0].title, 'Saved name')
  f.change({ states: [{ id: 11, title: 'Navigated page', url: 'https://two.test', metadata: {} }] })
  assert.equal(f.states.at(-1)!.tabs[0].title, 'Navigated page')
  f.adapter.dispose(); f.session.dispose()
})

test('AppKit publishes chat and terminal titles from the renderer for the current tab URL', () => {
  const f = setup()
  const chat = { id: 11, url: 'radius://chat/?id=first', title: 'New Chat' }
  const terminal = { id: 22, url: buildRadiusCoreExtensionSurfaceUrl('terminal')!, title: 'Terminal' }
  const website = { id: 33, url: 'https://one.test/', title: 'Website' }
  f.change({ ids: [11, 22, 33], states: [chat, terminal, website] })
  const native = f.states.at(-1)!
  assert.deepEqual(native.tabs.map(tab => tab.title), ['New Chat', 'Terminal', 'Website'])

  const renderer = {
    ...native,
    shellId: 'renderer',
    tabs: [
      { ...native.tabs[0], title: 'Named conversation' },
      { ...native.tabs[1], url: 'radius://terminal/', title: 'Build log' },
      { ...native.tabs[2], title: 'Stale website' },
    ],
  }
  assert.equal(f.adapter.present(renderer), true)
  assert.deepEqual(f.states.at(-1)!.tabs.map(tab => tab.title), ['Named conversation', 'Build log', 'Website'])

  f.change({ states: [
    { ...chat, url: 'radius://chat/?id=second' },
    { ...terminal, metadata: { radius: { tab: { titleOverride: 'Saved terminal' } } } },
    website,
  ] })
  assert.deepEqual(f.states.at(-1)!.tabs.map(tab => tab.title), ['New Chat', 'Saved terminal', 'Website'])
  f.adapter.dispose(); f.session.dispose()
})

function setup(result: unknown = { closed: false }, clearCapability = false) {
  let model: BrowserWindowModel = { revision: 1, layoutRevision: 1, ids: [11, 22], activeTabId: 11,
    states: [{ id: 11, title: 'One', url: 'https://one.test', loading: true }, { id: 22, title: 'Two' }], groups: [],
    layout: { slots: [{ id: 'slot', root: { kind: 'leaf', id: 'cell', tabId: 11 } }], activeSlotId: 'slot', focusedCellId: 'cell' } }
  let changed = () => {}, onIntent: (intent: NativeBrowserShellIntent) => void = () => {}
  let shows = 0, hides = 0
  const states: NativeBrowserShellState[] = [], commands: BrowserWindowCommand[] = []
  const replies: NativeBrowserShellCommandResult[] = [], forwarded: NativeBrowserShellIntent[] = []
  const menus: unknown[] = []
  let menuResult: TabContextMenuShowResponse = { action: 'reload-tab' }
  const session = new BrowserWindowSession({ read: () => model,
    capabilities: [{ descriptor: { id: 'omnibox', title: 'Navigation', commands: [{ id: 'new-tab', title: 'New tab' }, { id: 'focus-address', title: 'Address' }, { id: 'search-tabs', title: 'Search tabs' }] },
      load: async () => ({ execute: async (command, argument) => {
        commands.push({ type: 'capability', capability: 'omnibox', command, ...(argument === undefined ? {} : { argument }) }); return result
      }, dispose() {} }) }, { descriptor: { id: 'splits', title: 'Split panes', commands: ['show', 'split', 'open', 'open-picker', 'move', 'separate'].map(id => ({ id, title: id })) },
      load: async () => ({ execute: async (command, argument) => {
        commands.push({ type: 'capability', capability: 'splits', command, argument }); return result
      }, dispose() {} }) }, { descriptor: { id: 'tear-out', title: 'Drag', commands: [{ id: 'intent', title: 'Drag' }] },
      load: async () => ({ execute: async (command, argument) => {
        commands.push({ type: 'capability', capability: 'tear-out', command, argument }); return result
      }, dispose() {} }) }, { descriptor: { id: 'tab-moves', title: 'Move', commands: [{ id: 'move', title: 'Move' }, { id: 'move-group', title: 'Move group' }] },
      load: async () => ({ execute: async (command, argument) => {
        commands.push({ type: 'capability', capability: 'tab-moves', command, argument }); return result
      }, dispose() {} }) }, { descriptor: { id: 'tab-creation', title: 'Tab creation', commands: [{ id: 'open', title: 'Open' }] },
      load: async () => ({ execute: async (command, argument) => {
        commands.push({ type: 'capability', capability: 'tab-creation', command, argument }); return result
      }, dispose() {} }) }, { descriptor: { id: 'group-creation', title: 'Grouped tabs', commands: [{ id: 'open', title: 'Open' }] },
      load: async () => ({ execute: async (command, argument) => {
        commands.push({ type: 'capability', capability: 'group-creation', command, argument }); return result
      }, dispose() {} }) }, { descriptor: { id: 'worktree-creation', title: 'Worktrees', commands: [{ id: 'create', title: 'Create' }] },
      load: async () => ({ execute: async (command, argument) => {
        commands.push({ type: 'capability', capability: 'worktree-creation', command, argument }); return result
      }, dispose() {} }) }, { descriptor: { id: 'tab-metadata', title: 'Tab annotations', commands: [{ id: 'set-title', title: 'Title' }] },
      load: async () => ({ execute: async (command, argument) => {
        commands.push({ type: 'capability', capability: 'tab-metadata', command, argument }); return result
      }, dispose() {} }) }, ...(clearCapability ? [{ descriptor: { id: 'tabs', title: 'Tabs', commands: [{ id: 'clear', title: 'Clear' }] },
      load: async () => ({ execute: async (command, argument) => {
        commands.push({ type: 'capability', capability: 'tabs', command, argument }); return result
      }, dispose() {} }) }] : [])],
    observe: change => { changed = change; return () => {} },
    execute: async command => { commands.push(command); return result },
  })
  session.start()
  const adapter = new MainAppKitAdapter(session, {
    show: (state, dispatch) => { shows++; states.push(state); onIntent = dispatch; return true },
    update: state => { states.push(state); return true },
    hide: () => { hides++; return true },
    acknowledge: result => { replies.push(result); return true }, forward: intent => { forwarded.push(intent) },
    showTabMenu: request => { menus.push(request); return menuResult },
  }, () => presentation)
  adapter.start()
  return { session, adapter, states, commands, replies, forwarded, menus, shows: () => shows, hides: () => hides,
    resize(phase: 'begin' | 'update' | 'commit' | 'cancel', sequence: number, sizes: number[],
      overrides: Partial<Extract<NativeBrowserShellIntent, { action: 'resize-split' }>> = {}) {
      const state = states.at(-1)!
      onIntent({ protocolVersion: state.protocolVersion, shellId: state.shellId,
        commandId: 'resize-' + replies.length + '-' + phase + '-' + sequence,
        sourceRevision: state.revision, sourceNativeRevision: state.nativeRevision,
        sourceNativeLayoutRevision: state.nativeLayoutRevision, action: 'resize-split',
        sessionId: 'resize-session', splitId: 'split', beforeIndex: 0, phase, sequence, sizes, ...overrides })
    },
    menuResult(value: TabContextMenuShowResponse) { menuResult = value },
    structure: () => nativeTabMoveStructure(model),
    dispatch: (intent: NativeBrowserShellIntent) => onIntent(intent),
    change(patch: Partial<BrowserWindowModel>) { model = { ...model, ...patch }; changed() },
    intent(action: 'reorder-group' | 'reorder-tab' | 'activate-tab' | 'focus-split-cell' | 'tab-tear-out' | 'new-tab' | 'open-tab-search' | 'open-split-menu' | 'split-menu-command' | 'clear-tabs' | 'close-tab' | 'close-split-cell' | 'reload-active-tab' | 'focus-address' | 'open-extensions' | 'tab-command' | 'open-tab-context-menu' | 'open-group-context-menu' | 'group-command',
      commandId: string = action, tabCommand = 'duplicate', groupId = 'native-7') {
      const state = states.at(-1)!
      const intent = { protocolVersion: state.protocolVersion, shellId: state.shellId, commandId,
        sourceRevision: state.revision, sourceNativeRevision: state.nativeRevision,
        sourceNativeLayoutRevision: state.nativeLayoutRevision, action,
        ...(action === 'group-command' ? {} : { tabId: 11 }), command: tabCommand, groupId, cellId: 'cell',
        ...(action === 'reorder-tab' ? { tabIds: [11], targetTabId: 22, targetGroupId: null, targetGroupTabIndex: null,
          targetPinned: false, targetPinnedIndex: null, targetPosition: 'after', index: 1 } : {}),
        ...(action === 'reorder-group' ? { index: 1, targetPinned: false, targetSectionIndex: 0 } : {}),
        point: { x: 20, y: 30 }, anchorRect: { x: 0, y: 0, width: 100, height: 40 } } as NativeBrowserShellIntent
      onIntent(intent)
      return intent
    },
  }
}

test('main AppKit selection preserves the native tab/cell identity instead of reconstructing split focus', async () => {
  const f = setup({ success: true, revision: 9, layoutRevision: 4 })
  f.intent('activate-tab', 'row')
  f.intent('focus-split-cell', 'pane')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.commands, [
    { type: 'select', target: { kind: 'tab', tabId: 11 } },
    { type: 'select', target: { kind: 'tab', tabId: 11, cellId: 'cell' } },
  ])
  assert.deepEqual(f.forwarded, [])
  assert(f.replies.every(reply => reply.status === 'accepted'))
  assert(f.replies.every(reply => reply.acceptedRevision === 9 && reply.acceptedLayoutRevision === 4),
    'drag restoration must wait for the completed native selection, not an intermediate highlighted state')
  f.adapter.dispose(); f.session.dispose()
})

test('native sidebar drops are committed by main and acknowledge the native receipt, never a renderer tail', async () => {
  const f = setup({ acceptedRevision: 9, acceptedLayoutRevision: 4 })
  f.intent('reorder-tab', 'first-drop')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.commands, [{ type: 'capability', capability: 'tab-moves', command: 'move', argument: {
    tabIds: [11], index: 1, expectedRevision: 1, anchorTabId: 22, anchorPosition: 'after', targetGroup: null,
    targetPinned: false, targetPinnedIndex: null, expectedStructure: f.structure(),
  } }])
  assert.deepEqual(f.forwarded, [])
  assert.equal(f.replies.at(-1)?.status, 'accepted')
  assert.equal(f.replies.at(-1)?.acceptedRevision, 9)
  f.adapter.detach(); f.intent('reorder-tab', 'after-detach')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.commands.length, 2); assert.deepEqual(f.forwarded, [])
  f.adapter.dispose(); f.session.dispose()
})

test('native group drops bypass the renderer before attachment and after detach', async () => {
  const f = setup({ acceptedRevision: 9, acceptedLayoutRevision: 4 })
  for (const commandId of ['first-group-drop', 'detached-group-drop']) {
    f.adapter.detach()
    f.intent('reorder-group', commandId)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.replies.at(-1)?.status, 'accepted')
    assert.equal(f.replies.at(-1)?.acceptedRevision, 9)
    assert.deepEqual(f.commands.at(-1), { type: 'capability', capability: 'tab-moves', command: 'move-group', argument: {
      groupId: 'native-7', index: 1, expectedRevision: 1, options: { pinned: false, normalGroupOrderIndex: 0 }, expectedStructure: f.structure(),
    } })
  }
  assert.deepEqual(f.forwarded, [])
  f.adapter.dispose(); f.session.dispose()
})

test('ordinary native rename commands use main metadata without a renderer', async () => {
  const f = setup({ tabId: 11, accepted: true, title: 'Saved' })
  for (const commandId of ['rename', 'rename-after-detach']) {
    f.adapter.detach()
    const state = f.states.at(-1)!
    f.dispatch({ protocolVersion: state.protocolVersion, shellId: state.shellId, commandId,
      sourceRevision: state.revision, sourceNativeRevision: state.nativeRevision,
      sourceNativeLayoutRevision: state.nativeLayoutRevision, action: 'tab-command', tabId: 11,
      command: 'rename-tab', value: 'Saved' })
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(f.commands.at(-1), { type: 'capability', capability: 'tab-metadata', command: 'set-title',
      argument: { tabId: 11, title: 'Saved' } })
    assert.equal(f.replies.at(-1)?.status, 'accepted')
  }
  assert.deepEqual(f.forwarded, [])
  f.adapter.dispose(); f.session.dispose()
})

test('native drag retains the exact published placement token across property updates and bounds old history', async () => {
  const f = setup({ acceptedRevision: 3, acceptedLayoutRevision: 1 })
  const original = f.intent('reorder-tab', 'initial'), fence = f.structure()
  await new Promise(resolve => setImmediate(resolve))
  f.commands.length = 0
  f.change({ revision: 2, states: [{ id: 11, title: 'Loaded', loading: false }, Object.assign({ id: 22 }, { frozen: true })] })
  await new Promise(resolve => setImmediate(resolve))
  f.dispatch({ ...original, commandId: 'held-drag' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.commands.length, 1)
  const command = f.commands[0]
  assert.equal(command.type, 'capability')
  if (command.type !== 'capability') assert.fail()
  assert.equal((command.argument as { expectedStructure: string }).expectedStructure, fence)
  assert.equal((command.argument as { expectedRevision: number }).expectedRevision, 1)
  for (let revision = 3; revision < 133; revision++) {
    f.change({ revision })
    await new Promise(resolve => setImmediate(resolve))
  }
  f.dispatch({ ...original, commandId: 'expired-drag' })
  assert.equal(f.commands.length, 1)
  assert.equal(f.replies.at(-1)?.status, 'rejected')
  assert.match(f.replies.at(-1)?.message ?? '', /placement state/)
  f.adapter.dispose(); f.session.dispose()
})

test('layout-only publications cannot substitute a new token for an older native drag', async () => {
  const f = setup()
  const original = f.intent('reorder-tab', 'initial'), fence = f.structure()
  await new Promise(resolve => setImmediate(resolve))
  f.change({ layoutRevision: 2 })
  await new Promise(resolve => setImmediate(resolve))
  assert.notEqual(f.structure(), fence)
  f.dispatch({ ...original, commandId: 'held-layout' })
  await new Promise(resolve => setImmediate(resolve))
  const command = f.commands.at(-1)
  assert.equal(command?.type, 'capability')
  if (command?.type !== 'capability') assert.fail()
  assert.equal((command.argument as { expectedStructure: string }).expectedStructure, fence)
  f.adapter.dispose(); f.session.dispose()
})

test('native drag routes to the window-owned capability without a renderer', async () => {
  const f = setup()
  const intent = f.intent('tab-tear-out')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.commands, [{ type: 'capability', capability: 'tear-out', command: 'intent', argument: intent }])
  assert.deepEqual(f.forwarded, [])
  assert.equal(f.replies.at(-1)?.status, 'accepted')
  f.adapter.dispose(); f.session.dispose()
})

test('headless project group menu enables naming without enabling managed topology changes', () => {
  const f = setup()
  f.change({ states: [{ id: 11, groupId: 7 }, { id: 22 }], groups: [{ id: 7, title: 'Project', collapsed: false,
    metadataJson: JSON.stringify({ radius: { group: { id: 'project-group', managed: true, kind: 'project-chat', projectId: 'project:%2Frepo' } } }) }] })
  f.menuResult({ action: null })
  f.intent('open-group-context-menu', 'project-menu', '', 'project-group')
  const menu = f.menus[0] as { items: Array<{ action: string; enabled: boolean }> }
  assert.equal(menu.items.find(item => item.action === 'rename-group')?.enabled, true)
  for (const action of ['pin-group', 'ungroup-group', 'delete-group']) assert.equal(menu.items.find(item => item.action === action)?.enabled, false)
  f.adapter.dispose(); f.session.dispose()
})

test('native Search Tabs opens the main palette without a renderer', async () => {
  const f = setup()
  f.intent('open-tab-search')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.commands, [{ type: 'capability', capability: 'omnibox', command: 'search-tabs' }])
  assert.deepEqual(f.forwarded, [])
  assert.equal(f.replies.at(-1)?.status, 'accepted')
  f.adapter.dispose(); f.session.dispose()
})

for (const attached of [false, true]) test(`native split picker and commands remain main-owned with renderer attached=${attached}`, async () => {
  const f = setup()
  if (attached) f.adapter.present({ ...f.states.at(-1)!, shellId: 'renderer' })
  f.intent('open-split-menu')
  f.intent('split-menu-command', 'move', 'move-tab-left')
  f.intent('split-menu-command', 'separate', 'separate-tab-from-split')
  f.intent('split-menu-command', 'open', 'add-down-split')
  await new Promise(resolve => setImmediate(resolve))
  const fence = { tabId: 11, cellId: 'cell', expectedRevision: 1, expectedLayoutRevision: 1 }
  assert.deepEqual(f.commands, [
    { type: 'capability', capability: 'splits', command: 'show', argument: { tabId: 11, cellId: 'cell', expectedLayoutRevision: 1,
      anchorRect: { x: 0, y: 0, width: 100, height: 40 }, coordinateSpace: 'view' } },
    { type: 'capability', capability: 'splits', command: 'move', argument: { ...fence, direction: 'left' } },
    { type: 'capability', capability: 'splits', command: 'separate', argument: fence },
    { type: 'capability', capability: 'splits', command: 'open-picker', argument: { ...fence, direction: 'down' } },
  ])
  assert.deepEqual(f.forwarded, [])
  assert(f.replies.every(reply => reply.status === 'accepted'))
  f.adapter.dispose(); f.session.dispose()
})

test('native placed creation is dispatched by main without an attached renderer', async () => {
  const f = setup({ tabId: 33, acceptedRevision: 3, acceptedLayoutRevision: 2 })
  f.change({ groups: [{ id: 7, title: 'Group', collapsed: false }] })
  f.intent('tab-command', 'right', 'new-tab-right')
  f.intent('group-command', 'group', 'new-tab-in-group')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.commands, [
    { type: 'capability', capability: 'tab-creation', command: 'open', argument: { afterTabId: 11 } },
    { type: 'capability', capability: 'group-creation', command: 'open', argument: { groupId: 'native-7', expectedRevision: 1 } },
  ])
  assert.deepEqual(f.forwarded, [])
  assert(f.replies.every(reply => reply.status === 'accepted'))
  f.adapter.dispose(); f.session.dispose()
})

function splitFixture(result: unknown = { revision: 3, layoutRevision: 3 }) {
  const f = setup(result)
  f.change({ revision: 2, layoutRevision: 2, layout: { activeSlotId: 'slot', focusedCellId: 'left',
    slots: [{ id: 'slot', root: { kind: 'split', id: 'split', axis: 'horizontal', sizes: [0.5, 0.5],
      children: [{ kind: 'leaf', id: 'left', tabId: 11 }, { kind: 'leaf', id: 'right', tabId: 22 }] } }] } })
  return f
}

test('headless native projection exposes pane split controls independently of renderer readiness', () => {
  const f = splitFixture()
  assert(f.states.at(-1)!.splitPaneToolbars.every(pane => pane.splitActionVisible && pane.splitActionEnabled))
  const supplemental = structuredClone(f.states.at(-1)!)
  supplemental.shellId = 'renderer'
  for (const pane of supplemental.splitPaneToolbars) { pane.splitActionVisible = false; pane.splitActionEnabled = false }
  f.adapter.present(supplemental)
  assert(f.states.at(-1)!.splitPaneToolbars.every(pane => pane.splitActionVisible && pane.splitActionEnabled))
  f.adapter.dispose(); f.session.dispose()
})

for (const attachment of ['absent', 'attached', 'detach-mid-gesture']) {
  test(`AppKit resize commits one semantic native command with UI ${attachment}`, async () => {
    const f = splitFixture()
    if (attachment !== 'absent') f.adapter.present({ ...f.states.at(-1)!, shellId: 'renderer' })
    f.resize('begin', 0, [0.5, 0.5])
    f.resize('update', 1, [0.65, 0.35])
    assert.equal(f.commands.length, 0, 'transient geometry belongs to AppKit')
    if (attachment === 'detach-mid-gesture') f.adapter.detach('renderer')
    f.resize('commit', 2, [0.65, 0.35])
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(f.commands, [{ type: 'transaction', plan: {
      operations: [{ type: 'setSplitSizes', anchorWcId: 11, splitId: 'split', sizes: [0.65, 0.35], expectedLayoutRevision: 2 }] } }])
    assert.deepEqual(f.forwarded, [])
    assert.equal(f.replies.at(-1)?.acceptedRevision, 3)
    assert.equal(f.replies.at(-1)?.acceptedLayoutRevision, 3)
    f.resize('commit', 2, [0.65, 0.35], { commandId: 'duplicate-commit' })
    assert.equal(f.commands.length, 1)
    assert.equal(f.replies.at(-1)?.status, 'rejected')
    f.adapter.dispose(); f.session.dispose()
  })
}

test('resize rejects stale, cancelled, malformed and superseded gestures without a native mutation', () => {
  const cases: Array<(f: ReturnType<typeof splitFixture>) => void> = [
    f => f.resize('commit', 1, [0.6, 0.4]),
    f => { f.resize('begin', 0, [0.5, 0.5]); f.resize('cancel', 1, [0.5, 0.5]); f.resize('commit', 2, [0.6, 0.4]) },
    f => f.resize('begin', 0, [0.4, 0.6]),
    f => { f.resize('begin', 0, [0.5, 0.5]); f.resize('commit', 1, [0.7, 0.4]) },
    f => { f.resize('begin', 0, [0.5, 0.5]); f.resize('commit', 1, [0, 1]) },
    f => f.resize('begin', 0, [0.5, 0.5], { sourceNativeRevision: 3 }),
    f => { f.resize('begin', 0, [0.5, 0.5]); f.change({ layoutRevision: 3 }); f.resize('commit', 1, [0.6, 0.4]) },
    f => { f.resize('begin', 0, [0.5, 0.5]); f.resize('begin', 0, [0.5, 0.5], { sessionId: 'replacement' }); f.resize('commit', 1, [0.6, 0.4]) },
    f => f.resize('begin', 0, [0.5, 0.5], { beforeIndex: 0.5 }),
    f => f.resize('begin', 0, [0.5, 0.5], { splitId: 'missing' }),
    f => { f.resize('begin', 0, [0.5, 0.5]); f.resize('commit', 0, [0.6, 0.4]) },
  ]
  for (const run of cases) {
    const f = splitFixture()
    run(f)
    assert.deepEqual(f.commands, [])
    assert.deepEqual(f.forwarded, [])
    assert.equal(f.replies.at(-1)?.status, 'rejected')
    f.adapter.dispose(); f.session.dispose()
  }
})

for (const timing of ['before-delivery', 'mid-gesture'] as const) {
  test(`AppKit resize survives unrelated model publication ${timing} without retargeting its layout`, async () => {
    const f = splitFixture({ revision: 4, layoutRevision: 3 })
    if (timing === 'before-delivery') f.change({ revision: 3 })
    f.resize('begin', 0, [0.5, 0.5], { sourceNativeRevision: 2 })
    if (timing === 'mid-gesture') f.change({ revision: 3 })
    f.resize('update', 1, [0.6, 0.4], { sourceNativeRevision: timing === 'mid-gesture' ? 3 : 2 })
    f.resize('commit', 2, [0.6, 0.4], { sourceNativeRevision: timing === 'mid-gesture' ? 3 : 2 })
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(f.commands, [{ type: 'transaction', plan: { operations: [{
      type: 'setSplitSizes', anchorWcId: 11, splitId: 'split', sizes: [0.6, 0.4], expectedLayoutRevision: 2,
    }] } }])
    assert.equal(f.replies.at(-1)?.status, 'accepted')
    assert.equal(f.replies.at(-1)?.acceptedRevision, 4)
    assert.equal(f.replies.at(-1)?.acceptedLayoutRevision, 3)
    f.adapter.dispose(); f.session.dispose()
  })
}

test('resize rejection identifies the captured and current revision fences', () => {
  const f = splitFixture()
  f.resize('begin', 0, [0.5, 0.5], { sourceNativeRevision: 1, sourceNativeLayoutRevision: 1 })
  assert.deepEqual(f.commands, [])
  assert.equal(f.replies.at(-1)?.status, 'rejected')
  assert.match(f.replies.at(-1)?.message ?? '', /begin; model 1\/2; layout 1\/2/)
  f.adapter.dispose(); f.session.dispose()
})

for (const blocked of [false, true]) test(`AppKit Clear Tabs uses main policy without a React host (blocked=${blocked})`, async () => {
  const f = setup({ blockedTabIds: blocked ? [22] : [] }, true)
  f.intent('clear-tabs')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.commands, [{ type: 'capability', capability: 'tabs', command: 'clear', argument: { expectedRevision: 1 } }])
  assert.deepEqual(f.forwarded, [])
  assert.equal(f.replies[0].status, blocked ? 'rejected' : 'accepted')
  f.adapter.dispose(); f.session.dispose()
})

test('AppKit split close sends the shown cell/tab pair instead of an unguarded tab close', async () => {
  const f = setup({ blockedTabIds: [11] })
  f.intent('close-split-cell')
  await Promise.resolve(); await Promise.resolve()
  assert.deepEqual(f.commands, [{ type: 'close-cell', cellId: 'cell', tabId: 11 }])
  assert.deepEqual(f.forwarded, [])
  assert.equal(f.replies[0].status, 'rejected')
  f.adapter.dispose(); f.session.dispose()
})

test('headless group menu dispatches a semantic native group close without a renderer member list', async () => {
  const f = setup({ blockedTabIds: [], groupRemoved: true })
  f.change({ revision: 2, groups: [{ id: 7, title: 'Research', collapsed: false }],
    states: [{ id: 11, groupId: 7 }, { id: 22 }] })
  f.menuResult({ action: 'close-other-tabs' })
  f.intent('open-group-context-menu', 'other')
  f.menuResult({ action: 'close-tabs-to-right' })
  f.intent('open-group-context-menu', 'right')
  f.menuResult({ action: 'delete-group' })
  f.intent('open-group-context-menu', 'delete')
  await Promise.resolve(); await Promise.resolve()
  assert.deepEqual(f.commands, [{ type: 'close-outside-group', groupId: 7 }, { type: 'close-right-of-group', groupId: 7 }, { type: 'close-group', groupId: 7 }])
  assert.deepEqual(f.forwarded, [])
  assert.deepEqual(f.replies.map(reply => reply.status), ['accepted', 'accepted', 'accepted'])
  f.adapter.dispose(); f.session.dispose()
})

for (const blocked of [false, true]) test(`native-routed group deletion stays on main before/after UI attachment (blocked=${blocked})`, async () => {
  const f = setup({ blockedTabIds: blocked ? [22] : [], groupRemoved: !blocked })
  f.change({ revision: 2, groups: [{ id: 7, collapsed: false }], states: [{ id: 11, groupId: 7 }, { id: 22, groupId: 7 }] })
  // Swift routes Delete Group as a group-command, not as the menu's reply.
  f.menuResult({ action: 'delete-group', handledInNative: true })
  f.intent('open-group-context-menu', 'menu')
  f.intent('group-command', 'before', 'close-group')
  f.adapter.present({ ...f.states.at(-1)!, shellId: 'renderer' })
  f.intent('group-command', 'after', 'close-group')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.commands, [{ type: 'close-group', groupId: 7 }, { type: 'close-group', groupId: 7 }])
  assert.deepEqual(f.forwarded, [])
  assert.deepEqual(f.replies.map(reply => reply.status), ['accepted', blocked ? 'rejected' : 'accepted', blocked ? 'rejected' : 'accepted'])
  f.adapter.dispose(); f.session.dispose()
})

for (const blocked of [false, true]) test(`derived AppKit close stays on main before/after UI attachment (blocked=${blocked})`, async () => {
  const f = setup({ blockedTabIds: blocked ? [22] : [] })
  f.intent('tab-command', 'before', 'close-others')
  f.adapter.present({ ...f.states.at(-1)!, shellId: 'renderer' })
  f.intent('tab-command', 'attached', 'close-to-right')
  f.adapter.detach('renderer')
  f.intent('tab-command', 'detached', 'close-others')
  await Promise.resolve(); await Promise.resolve()
  assert.deepEqual(f.commands, [{ type: 'close-other', tabId: 11 }, { type: 'close-right', tabId: 11 }, { type: 'close-other', tabId: 11 }])
  assert.deepEqual(f.forwarded, [])
  assert.deepEqual(f.replies.map(reply => reply.status), Array(3).fill(blocked ? 'rejected' : 'accepted'))
  f.adapter.dispose(); f.session.dispose()
})

test('native group collapse does not depend on an absent, attached or disconnected React adapter', async () => {
  const f = setup()
  f.change({ revision: 2, groups: [{ id: 7, title: 'Research', collapsed: false }],
    states: [{ id: 11, groupId: 7 }, { id: 22 }] })
  f.intent('group-command', 'before', 'toggle-collapsed')
  f.intent('group-command', 'before', 'toggle-collapsed')
  f.adapter.present({ ...f.states.at(-1)!, shellId: 'renderer', tabGroups: [
    { id: 'research', name: 'Optional name', tabIds: [11], collapsed: true, pinned: false, managed: false },
  ] })
  assert.equal(f.states.at(-1)?.tabGroups[0].id, 'native-7', 'React cannot invent a durable group alias')
  f.intent('group-command', 'attached', 'toggle-collapsed', 'native-7')
  f.adapter.detach('renderer')
  f.intent('group-command', 'detached', 'toggle-collapsed')
  await Promise.resolve(); await Promise.resolve()
  assert.deepEqual(f.commands, Array.from({ length: 3 }, () => ({ type: 'toggle-group-collapsed', groupId: 7 })))
  assert.deepEqual(f.forwarded, [])
  assert.deepEqual(f.replies.map(reply => reply.status), ['accepted', 'accepted', 'accepted'])
})

test('group pin presentation comes from native metadata before, during and after React attachment', () => {
  const f = setup()
  f.change({ revision: 2, groups: [{ id: 7, title: 'Protected', collapsed: false,
    metadataJson: JSON.stringify({ radius: { group: { id: 'protected', pinned: true } } }) }] })
  assert.equal(f.states.at(-1)?.tabGroups[0].pinned, true)
  f.adapter.present({ ...f.states.at(-1)!, shellId: 'renderer', tabGroups: [
    { id: 'protected', name: 'Stale', tabIds: [], collapsed: false, pinned: false, managed: true },
  ] })
  assert.equal(f.states.at(-1)?.tabGroups[0].pinned, true)
  f.change({ revision: 3, groups: [{ id: 7, title: 'Unpinned', collapsed: false,
    metadataJson: JSON.stringify({ radius: { group: { id: 'protected', pinned: false } } }) }] })
  assert.equal(f.states.at(-1)?.tabGroups[0].pinned, false)
  f.adapter.detach('renderer')
  assert.equal(f.states.at(-1)?.tabGroups[0].pinned, false)
  f.adapter.dispose(); f.session.dispose()
})

test('empty persistent groups keep native identity across UI attachment without duplicate placeholders', async () => {
  const f = setup()
  f.change({ revision: 2, groups: [{ id: 7, title: 'Empty project', collapsed: false,
    metadataJson: JSON.stringify({ radius: { group: { id: 'project-chat:/example' } } }) }] })
  assert.equal(f.states.at(-1)?.tabGroups[0].id, 'project-chat:/example')
  f.adapter.present({ ...f.states.at(-1)!, shellId: 'renderer', tabGroups: [
    { id: 'project-chat:/example', name: 'Stale', tabIds: [], collapsed: true, pinned: true, managed: true },
  ] })
  assert.equal(f.states.at(-1)?.tabGroups.length, 1)
  assert.equal(f.states.at(-1)?.tabGroups[0].name, 'Empty project')
  assert.equal(f.states.at(-1)?.tabGroups[0].collapsed, false)
  f.intent('group-command', 'empty', 'toggle-collapsed', 'project-chat:/example')
  await Promise.resolve(); await Promise.resolve()
  assert.deepEqual(f.commands, [{ type: 'toggle-group-collapsed', groupId: 7 }])
  assert.deepEqual(f.forwarded, [])
})

test('missing and ambiguous group identities reject without forwarding or manufacturing native groups', () => {
  const f = setup()
  f.adapter.present({ ...f.states[0], shellId: 'renderer', tabGroups: [
    { id: 'missing', name: 'Missing', tabIds: [], collapsed: false, pinned: false, managed: true },
  ] })
  f.intent('group-command', 'missing', 'toggle-collapsed', 'missing')
  f.change({ revision: 2, groups: [7, 8].map(id => ({ id, title: 'Alias', collapsed: false,
    metadataJson: JSON.stringify({ electronPersistentTabGroup: { id: 'duplicate-alias' } }) })) })
  f.intent('group-command', 'ambiguous', 'toggle-collapsed', 'duplicate-alias')
  assert.deepEqual(f.commands, [])
  assert.deepEqual(f.forwarded, [])
  assert.deepEqual(f.replies.map(reply => reply.status), ['rejected', 'rejected'])
})

test('malformed metadata uses native identity and removed groups cannot be collapsed', async () => {
  const f = setup()
  f.change({ revision: 2, groups: [{ id: 7, collapsed: false, metadataJson: 'invalid json' }] })
  f.intent('group-command', 'valid', 'toggle-collapsed')
  await Promise.resolve(); await Promise.resolve()
  f.change({ revision: 3, groups: [] })
  f.intent('group-command', 'removed', 'toggle-collapsed')
  assert.deepEqual(f.commands, [{ type: 'toggle-group-collapsed', groupId: 7 }])
  assert.equal(f.replies.at(-1)?.status, 'rejected')
})

test('main AppKit projects native state before any UI document attaches', () => {
  const f = setup()
  assert.equal(f.shows(), 1)
  assert.deepEqual(f.states[0].tabs.map(tab => tab.tabId), [11, 22])
  f.change({ revision: 2, ids: [22, 11], activeTabId: 22 })
  assert.deepEqual(f.states.at(-1)?.tabs.map(tab => tab.tabId), [22, 11])
  assert.equal(f.states.at(-1)?.activeTabId, 22)
})

test('a stale renderer enriches presentation without replacing native order, selection or layout', () => {
  const f = setup()
  const stale = structuredClone(f.states[0])
  stale.shellId = 'renderer'; stale.tabs.reverse(); stale.activeTabId = 22
  stale.splitLayout = { slots: [], activeSlotId: null, focusedCellId: null }
  stale.tabs[0].agentControlId = 'agent-control'
  stale.downloadsPresentation.visible = true
  assert.equal(f.adapter.present(stale), true)
  const state = f.states.at(-1)!
  assert.equal(state.shellId, 'main')
  assert.equal(state.activeTabId, 11)
  assert.deepEqual(state.tabs.map(tab => tab.tabId), [11, 22])
  assert.equal(state.tabs[1].agentControlId, 'agent-control')
  assert.equal(state.splitLayout.slots.length, 1)
  assert.equal(state.downloadsPresentation.visible, true)
})

test('detaching a renderer leaves native chrome, observation and commands alive', async () => {
  const f = setup()
  f.adapter.present({ ...f.states[0], shellId: 'renderer' })
  assert.equal(f.adapter.detach('old-renderer'), false)
  f.adapter.detach('renderer')
  assert.equal(f.hides(), 0)
  f.intent('new-tab')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.commands, [{ type: 'capability', capability: 'omnibox', command: 'new-tab' }])
  assert.equal(f.replies.at(-1)?.status, 'accepted')
  f.adapter.dispose()
  assert.equal(f.hides(), 1)
  assert.equal(f.session.getSnapshot().model.ids.length, 2)
})

test('native Stop, cancellable close and deduplicated commands do not require a renderer', async () => {
  const f = setup()
  f.intent('reload-active-tab'); f.intent('reload-active-tab')
  f.intent('close-tab')
  await Promise.resolve(); await Promise.resolve()
  assert.deepEqual(f.commands, [{ type: 'reload-or-stop', tabId: 11 }, { type: 'close', tabId: 11 }])
  assert.equal(f.replies.at(-1)?.status, 'rejected')
})

test('optional capabilities are correlated to their renderer and rejected on detach', () => {
  const f = setup()
  f.adapter.present({ ...f.states[0], shellId: 'renderer' })
  const intent = f.intent('open-extensions')
  assert.equal(f.forwarded[0].shellId, 'renderer')
  assert.equal(f.commands.length, 0)
  f.adapter.detach()
  assert.equal(f.replies.at(-1)?.shellId, 'main')
  assert.equal(f.replies.at(-1)?.commandId, intent.commandId)
  assert.equal(f.replies.at(-1)?.status, 'rejected')
})

test('native duplication runs before UI attachment and after detach, deduplicating intents', async () => {
  const f = setup()
  f.intent('tab-command', 'before-attach')
  f.intent('tab-command', 'before-attach')
  await Promise.resolve(); await Promise.resolve()
  assert.deepEqual(f.commands, [{ type: 'duplicate', tabId: 11 }])
  assert.equal(f.replies.at(-1)?.status, 'accepted')
  f.adapter.present({ ...f.states[0], shellId: 'renderer' })
  f.adapter.detach('renderer')
  f.intent('tab-command', 'after-detach')
  await Promise.resolve(); await Promise.resolve()
  assert.deepEqual(f.commands, [{ type: 'duplicate', tabId: 11 }, { type: 'duplicate', tabId: 11 }])
  assert.deepEqual(f.forwarded, [])
})

test('projection does not import a renderer module or mutate native input', () => {
  const f = setup()
  const snapshot = f.session.getSnapshot()
  const before = JSON.stringify(snapshot)
  const projection = projectAppKitWindow(snapshot.model, presentation, 12)
  assert.equal(projection.revision, 12)
  assert.equal(JSON.stringify(snapshot), before)
})

test('a basic native tab menu is available before React and uses window commands', async () => {
  const f = setup()
  f.intent('open-tab-context-menu')
  await Promise.resolve(); await Promise.resolve()
  assert.equal(f.menus.length, 1)
  assert.deepEqual(f.commands, [{ type: 'reload', tabId: 11 }])
  assert.deepEqual(f.forwarded, [])
  assert.equal(f.replies.at(-1)?.status, 'accepted')
})

test('native tab-command pin, mute and close are handled by the window session', async () => {
  const f = setup()
  for (const command of ['pin', 'unpin', 'mute', 'unmute', 'close']) f.intent('tab-command', command, command)
  await Promise.resolve(); await Promise.resolve()
  assert.deepEqual(f.commands, [
    { type: 'set-pinned', tabId: 11, value: true }, { type: 'set-pinned', tabId: 11, value: false },
    { type: 'set-muted', tabId: 11, value: true }, { type: 'set-muted', tabId: 11, value: false },
    { type: 'close', tabId: 11 },
  ])
  assert.deepEqual(f.forwarded, [])
})

test('cancelled menus and native-routed results do not execute a second command', async () => {
  const f = setup()
  f.menuResult({ action: null })
  f.intent('open-tab-context-menu', 'cancel')
  f.menuResult({ action: 'duplicate-tab', handledInNative: true })
  f.intent('open-tab-context-menu', 'native-route')
  assert.deepEqual(f.commands, [])
  assert.deepEqual(f.replies.map(reply => reply.status), ['accepted', 'accepted'])
  f.intent('tab-command', 'separate-native-command')
  await Promise.resolve(); await Promise.resolve()
  assert.deepEqual(f.commands, [{ type: 'duplicate', tabId: 11 }])
})

test('optional application menus remain available and basic menus survive their detach', async () => {
  const f = setup()
  f.adapter.present({ ...f.states[0], shellId: 'renderer' })
  f.intent('open-tab-context-menu', 'rich')
  assert.equal(f.forwarded.length, 1)
  assert.equal(f.menus.length, 0)
  f.adapter.detach('renderer')
  f.intent('open-tab-context-menu', 'headless-again')
  await Promise.resolve(); await Promise.resolve()
  assert.equal(f.menus.length, 1)
  assert.deepEqual(f.commands, [{ type: 'reload', tabId: 11 }])
})

test('main window style cannot be replaced by stale UI presentation', () => {
  const f = setup(), model = f.session.getSnapshot().model
  const stale = { ...f.states[0], pagePopup: false, nativeSplitControlEnabled: true }
  const compact = projectAppKitWindow(model, { ...presentation, pagePopup: true }, 2, stale)
  assert.equal(compact.pagePopup, true)
  assert.equal(compact.nativeSplitControlEnabled, false)
  assert.equal(compact.addressBarPresentation.url, 'https://one.test')
  assert.equal(sanitizeNativeBrowserShellState(compact).pagePopup, true)
  assert.equal(sanitizeNativeBrowserShellState({ ...compact, pagePopup: 'true' } as unknown as NativeBrowserShellState).pagePopup, false)
  assert.equal(projectAppKitWindow(model, presentation, 3, { ...stale, pagePopup: true }).pagePopup, false)
})
