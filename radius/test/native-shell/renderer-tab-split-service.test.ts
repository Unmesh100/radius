import { readChatCreationSeed, stripChatCreationSeed } from '../../src/shared/chat/chat-creation-seed.ts'
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  RendererTabSplitService,
  type RendererTabSplitCommit,
  type RendererTabSplitRuntimeBinding,
} from '../../src/renderer/features/tabs/runtime/renderer-tab-split-service.ts'
import type { WebContentsHandle } from '../../src/renderer/features/tabs/runtime/tab-manager.ts'
import type {
  WorkspaceCreateOutcome,
  WorkspaceSnapshot,
  WorkspaceSplitCreateOutcome,
  WorkspaceSplitOutcome,
} from '../../src/renderer/features/tabs/workspace/tab-workspace-model.ts'
import { openTerminalSplitDown } from '../../src/renderer/features/terminal/open-terminal-split-down.ts'
import { parseTerminalPopoutPageUrl } from '../../src/shared/internal-pages/urls.ts'
import { splitInputFocusRequest } from '../../src/renderer/features/tabs/lib/terminal-activation-focus.ts'
import { browserShellTabExtrasFromMetadata } from '../../src/renderer/features/tabs/state/tab-extras-store.ts'
import { nativeMetadataForGroup } from '../../src/renderer/features/tabs/groups/tab-groups.ts'
import { rendererContentFullscreenStore } from '../../src/renderer/features/native-shell/renderer-content-fullscreen-store.ts'
import { RendererBrowserShortcutRegistry } from '../../src/renderer/lib/shortcuts/renderer-browser-shortcut-registry.ts'
import { RendererBrowserShortcutTransport } from '../../src/renderer/lib/shortcuts/renderer-browser-shortcut-transport.ts'
import { getShortcut, type BrowserShortcutSnapshotEntry } from '../../src/shared/shortcuts/contracts.ts'
import type { WebsiteKeybindingEventDetail } from '../../src/renderer/lib/shortcuts/keybindings-state.ts'

function handle(id: number): WebContentsHandle {
  return { id, isDestroyed: false } as unknown as WebContentsHandle
}

test('fresh split panes seed the live native worktree group even when renderer membership and tab extras are stale', async () => {
  for (const entry of ['new-tab', 'url', 'blank'] as const) {
    const before = workspaceSnapshot()
    const after = workspaceSnapshot({ orderedTabIds: [1, 2, 9], activeTabId: 9 })
    const group = { id: 'worktree-group', kind: 'project-chat' as const, projectId: 'project:%2Frepo%2Fworktree',
      workspaceKind: 'worktree' as const, name: 'Worktree', tabIds: [2], createdAt: 1, collapsed: false }
    const native = nativeSnapshot(before, {
      states: [{ id: 1, groupId: 5 }, { id: 2, groupId: -1 }] as BrowserShellElectronWebContentsCurrentWindowSnapshot['states'],
      groups: [{ id: 5, groupId: 5, windowId: 1, collapsed: false, color: 'blue', shared: false,
        metadata: nativeMetadataForGroup(group), title: 'Worktree' }],
    })
    const service = new RendererTabSplitService(() => ({ projectPath: '/wrong/project',
      workspaceId: 'wrong', activeConversationId: 'existing', persistenceRootPath: '/wrong/scratch' }), () => undefined)
    let seeded = false
    service.bind({}, binding(before, {
      tabManager: { list: () => [handle(1), handle(2), handle(9)] },
      readNativeSnapshot: () => native,
      workspaceModel: { ...binding(before).workspaceModel,
        splitWithNewTab: (_anchor, url, options) => {
          const extras = browserShellTabExtrasFromMetadata(options?.metadata)
          assert.equal(extras?.projectPath, '/repo/worktree')
          assert.equal(extras?.persistenceRootPath, '/repo/worktree')
          assert.equal(extras?.workspaceKind, 'worktree')
          assert.equal(extras?.workspaceId, undefined)
          assert.equal(extras?.activeConversationId, undefined)
          assert.equal(new URL(url!).searchParams.get('projectLabel'), entry === 'blank' ? null : 'Worktree')
          assert.equal(readChatCreationSeed(url!)?.project?.workspaceKind, entry === 'blank' ? undefined : 'worktree')
          seeded = true
          return splitCreateOutcome(after, 9)
        } },
      onCommitted: () => assert.equal(seeded, true),
    }))
    const id = entry === 'new-tab' ? await service.splitTabWithNewTab('right')
      : await service.splitTabWithUrl(entry === 'blank' ? 'about:blank' : 'radius://chat/', 'down')
    assert.equal(id, 9)
  }
})

function workspaceSnapshot(overrides: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot {
  return {
    workspaceRevision: 1,
    nativeRevision: 17,
    nativeLayoutRevision: 4,
    orderedTabIds: [1, 2],
    displayTabIds: [1, 2],
    statesById: new Map(),
    activeTabId: 1,
    groups: [],
    sections: [],
    splits: {
      slots: [
        { id: 'slot-1', root: { kind: 'leaf', id: 'cell-1', tabId: 1 } },
        { id: 'slot-2', root: { kind: 'leaf', id: 'cell-2', tabId: 2 } },
      ],
      activeSlotId: 'slot-1',
      focusedCellId: 'cell-1',
    },
    cause: null,
    ...overrides,
  }
}

function splitLayoutSnapshot(overrides: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot {
  return workspaceSnapshot({
    activeTabId: 2,
    splits: {
      slots: [{
        id: 'slot-split',
        root: {
          kind: 'split',
          id: 'split-1',
          axis: 'horizontal',
          children: [
            { kind: 'leaf', id: 'cell-1', tabId: 1 },
            { kind: 'leaf', id: 'cell-2', tabId: 2 },
          ],
          sizes: [0.5, 0.5],
        },
      }],
      activeSlotId: 'slot-split',
      focusedCellId: 'cell-2',
    },
    ...overrides,
  })
}

function splitOutcome(snapshot: WorkspaceSnapshot): WorkspaceSplitOutcome {
  return {
    nativeResult: {} as BrowserShellElectronWebContentsTabTransactionResult,
    snapshot,
  }
}

function splitCreateOutcome(
  snapshot: WorkspaceSnapshot,
  tabId: number,
): WorkspaceSplitCreateOutcome {
  return {
    nativeResult: {} as WorkspaceSplitCreateOutcome['nativeResult'],
    snapshot,
    tabId,
  }
}

function createOutcome(snapshot: WorkspaceSnapshot, tabId: number): WorkspaceCreateOutcome {
  return {
    nativeResult: {} as WorkspaceCreateOutcome['nativeResult'],
    snapshot,
    tabId,
  }
}

function nativeSnapshot(
  snapshot: WorkspaceSnapshot,
  overrides: Partial<BrowserShellElectronWebContentsCurrentWindowSnapshot> = {},
): BrowserShellElectronWebContentsCurrentWindowSnapshot {
  return {
    revision: snapshot.nativeRevision,
    ids: [...snapshot.orderedTabIds],
    membershipComplete: true,
    activeTabId: snapshot.activeTabId,
    handles: [],
    states: [],
    groups: [],
    layout: snapshot.splits,
    layoutRevision: snapshot.nativeLayoutRevision,
    validation: { valid: true, issues: [] },
    ...overrides,
  }
}

function binding(
  snapshot: WorkspaceSnapshot,
  overrides: Partial<RendererTabSplitRuntimeBinding> = {},
): RendererTabSplitRuntimeBinding {
  return {
    tabManager: { list: () => snapshot.orderedTabIds.map(handle) },
    workspaceModel: {
      activateTab: () => null,
      clearAutoLastTabReplacement: () => {},
      createActiveTab: async () => null,
      getLatest: () => snapshot,
      moveSplitTab: () => null,
      setSplitSizes: () => null,
      splitTabs: () => null,
      splitWithNewTab: () => null,
      unsplitTab: () => null,
    },
    closeTab: async () => ({ closed: false }),
    readNativeSnapshot: () => nativeSnapshot(snapshot),
    getTargetCellIdAtClientPoint: () => null,
    prepareFocus: () => ({
      focusMode: 'web-content',
      focusedGuest: false,
      hasContentView: false,
      postedComposerFocus: false,
    }),
    resolveBlankTabUrl: () => 'radius://newtab/',
    onCommitted: () => {},
    onFocusCommitted: () => {},
    ...overrides,
  }
}

for (const kind of ['existing', 'new', 'url'] as const) {
  test(`${kind} split uses the live native revision and focus when the renderer projection lags`, async () => {
    const service = new RendererTabSplitService()
    const before = workspaceSnapshot()
    const live = nativeSnapshot(before, {
      revision: 42, activeTabId: 2,
      layout: { ...before.splits, activeSlotId: 'slot-2', focusedCellId: 'cell-2' },
    })
    const after = splitLayoutSnapshot({ nativeRevision: 43 })
    const calls: number[] = []
    const commits: RendererTabSplitCommit[] = []
    const check = (anchor: number, expected: number | undefined) => {
      assert.equal(expected, 42, 'metadata/observer lag must not reject a fresh split request')
      assert.equal(anchor, 2, 'resolve the focused anchor from the same live snapshot')
      calls.push(anchor)
    }
    service.bind({}, binding(before, {
      readNativeSnapshot: () => live,
      tabManager: { list: () => [handle(1), handle(2), handle(12)] },
      workspaceModel: {
        ...binding(before).workspaceModel,
        splitTabs: (anchor, _targets, options) => {
          check(anchor, options?.expectedRevision)
          return splitOutcome(after)
        },
        splitWithNewTab: (anchor, _url, options) => {
          check(anchor, options?.expectedRevision)
          return splitCreateOutcome(after, 12)
        },
      },
      onCommitted: (commit) => commits.push(commit),
    }))
    if (kind === 'existing') await service.splitTabWithTab(1, 'right')
    else if (kind === 'new') assert.equal(await service.splitTabWithNewTab('right'), 12)
    else assert.equal(await service.splitTabWithUrl('radius://chat/', 'right'), 12)
    assert.deepEqual(calls, [2])
    assert.equal(commits.length, 1)
    assert.equal(commits[0]?.snapshot, after)
    assert.equal(before.nativeRevision, 17, 'never overwrite the renderer with a fabricated revision')
  })
}

test('split creation uses native membership when the optional renderer has no target handle', async () => {
  const before = workspaceSnapshot()
  const service = new RendererTabSplitService()
  let committed = false
  service.bind({}, binding(before, {
    tabManager: { list: () => [handle(1)] },
    workspaceModel: { ...binding(before).workspaceModel, splitTabs: (anchor, ids, options) => {
      assert.equal(anchor, 1)
      assert.deepEqual(ids, [2])
      assert.equal(options?.expectedRevision, before.nativeRevision)
      committed = true
      return splitOutcome(before)
    } },
  }))
  await service.splitTabWithTab(2, 'right')
  assert.equal(committed, true)
})

test('split requests keep explicit revision guards strict against live native state', async () => {
  const before = workspaceSnapshot()
  for (const options of [{ expectedRevision: 17 }, { expectedLayoutRevision: 4 }]) {
    const service = new RendererTabSplitService()
    service.bind({}, binding(before, {
      readNativeSnapshot: () => nativeSnapshot(before, { revision: 42, layoutRevision: 8 }),
      workspaceModel: {
        ...binding(before).workspaceModel,
        splitTabs: () => assert.fail('stale explicit request must not split'),
        splitWithNewTab: () => assert.fail('stale explicit request must not create'),
      },
    }))
    await service.splitTabWithTab(2, 'right', options)
    assert.equal(await service.splitTabWithNewTab('right', options), null)
  }
})

test('split creation never retargets an explicitly closed anchor still present in the renderer', async () => {
  const before = workspaceSnapshot()
  const service = new RendererTabSplitService()
  service.bind({}, binding(before, {
    readNativeSnapshot: () => nativeSnapshot(before, {
      revision: 42, ids: [2], activeTabId: 2,
      layout: { slots: [before.splits.slots[1]!], activeSlotId: 'slot-2', focusedCellId: 'cell-2' },
    }),
    workspaceModel: {
      ...binding(before).workspaceModel,
      splitTabs: () => assert.fail('closed native anchor'),
      splitWithNewTab: () => assert.fail('closed native anchor'),
      createActiveTab: async () => assert.fail('must not fall through to unrelated tab creation'),
    },
  }))
  await service.splitTabWithTab(2, 'right', { anchorTabId: 1 })
  assert.equal(await service.splitTabWithNewTab('right', { anchorTabId: 1 }), null)
  assert.equal(await service.splitTabWithUrl('radius://chat/', 'right', { anchorTabId: 1 }), null)
})

test('split creation refuses invalid or incomplete native snapshots without falling back to cached state', async () => {
  const before = workspaceSnapshot()
  for (const overrides of [{ membershipComplete: false }, { validation: { valid: false, issues: [] } }]) {
    const service = new RendererTabSplitService()
    service.bind({}, binding(before, {
      readNativeSnapshot: () => nativeSnapshot(before, overrides),
      workspaceModel: {
        ...binding(before).workspaceModel,
        splitTabs: () => assert.fail('invalid native snapshot'),
        splitWithNewTab: () => assert.fail('invalid native snapshot'),
        createActiveTab: async () => assert.fail('invalid native snapshot'),
      },
    }))
    await service.splitTabWithTab(2, 'right')
    assert.equal(await service.splitTabWithNewTab('right'), null)
    assert.equal(await service.splitTabWithUrl('radius://chat/', 'right'), null)
  }
})

test('split existing tab resolves the target cell and fences one workspace transaction', async () => {
  const service = new RendererTabSplitService()
  const owner = {}
  const before = workspaceSnapshot()
  const after = splitLayoutSnapshot({ nativeRevision: 18, nativeLayoutRevision: 5 })
  const calls: unknown[][] = []
  const commits: RendererTabSplitCommit[] = []

  service.bind(owner, binding(before, {
    getTargetCellIdAtClientPoint: (point) => {
      calls.push(['hit-test', point])
      return 'cell-1'
    },
    workspaceModel: {
      ...binding(before).workspaceModel,
      splitTabs: (anchorTabId, targetTabIds, options) => {
        calls.push(['split-tabs', anchorTabId, targetTabIds, options])
        return splitOutcome(after)
      },
    },
    onCommitted: (commit) => commits.push(commit),
  }))

  await service.splitTabWithTab(2, 'left', {
    targetClientPoint: { x: 40, y: 80 },
  })

  assert.deepEqual(calls, [
    ['hit-test', { x: 40, y: 80 }],
    ['split-tabs', 1, [2], {
      direction: 'left',
      activeTabId: 2,
      cause: { source: 'radius', label: 'runtime.split-tab-with-tab' },
      expectedRevision: 17,
    }],
  ])
  assert.deepEqual(commits, [{
    kind: 'split-tab-with-tab',
    presentation: 'full',
    snapshot: after,
    tabId: 2,
    syncViewport: false,
  }])
})

test('native split-menu selection uses its explicit source anchor in one fenced transaction', async () => {
  const service = new RendererTabSplitService()
  const owner = {}
  const before = splitLayoutSnapshot({
    orderedTabIds: [1, 2, 3],
    displayTabIds: [1, 2, 3],
    splits: {
      slots: [
        {
          id: 'slot-split',
          root: {
            kind: 'split',
            id: 'split-1',
            axis: 'horizontal',
            children: [
              { kind: 'leaf', id: 'cell-1', tabId: 1 },
              { kind: 'leaf', id: 'cell-2', tabId: 2 },
            ],
            sizes: [0.5, 0.5],
          },
        },
        { id: 'slot-3', root: { kind: 'leaf', id: 'cell-3', tabId: 3 } },
      ],
      activeSlotId: 'slot-split',
      focusedCellId: 'cell-2',
    },
  })
  const after = splitLayoutSnapshot({
    nativeRevision: 18,
    nativeLayoutRevision: 5,
    orderedTabIds: [1, 2, 3],
    displayTabIds: [1, 2, 3],
  })
  const calls: unknown[][] = []

  service.bind(owner, binding(before, {
    getTargetCellIdAtClientPoint: () => {
      calls.push(['unexpected-hit-test'])
      return 'cell-2'
    },
    workspaceModel: {
      ...binding(before).workspaceModel,
      splitTabs: (anchorTabId, targetTabIds, options) => {
        calls.push(['split-tabs', anchorTabId, targetTabIds, options])
        return splitOutcome(after)
      },
    },
  }))

  await service.splitTabWithTab(3, 'right', {
    anchorTabId: 1,
    expectedLayoutRevision: 4,
    expectedRevision: 17,
  })

  assert.deepEqual(calls, [[
    'split-tabs',
    1,
    [3],
    {
      direction: 'right',
      activeTabId: 3,
      cause: { source: 'radius', label: 'runtime.split-tab-with-tab' },
      expectedRevision: 17,
    },
  ]])
})

test('same-split drop creates one blank partner without rewriting committed split state', async () => {
  const service = new RendererTabSplitService()
  const owner = {}
  const before = splitLayoutSnapshot()
  const after = splitLayoutSnapshot({
    nativeRevision: 18,
    nativeLayoutRevision: 5,
    orderedTabIds: [1, 2, 3],
    displayTabIds: [1, 2, 3],
  })
  const calls: unknown[][] = []
  const commits: RendererTabSplitCommit[] = []

  service.bind(owner, binding(before, {
    getTargetCellIdAtClientPoint: () => 'cell-1',
    resolveBlankTabUrl: (purpose) => {
      calls.push(['resolve-url', purpose])
      return 'radius://newtab/?seed=native'
    },
    workspaceModel: {
      ...binding(before).workspaceModel,
      clearAutoLastTabReplacement: () => calls.push(['clear-auto-replacement']),
      splitWithNewTab: (anchorTabId, url, options) => {
        calls.push(['split-with-new-tab', anchorTabId, url, options])
        return splitCreateOutcome(after, 3)
      },
    },
    onCommitted: (commit) => commits.push(commit),
  }))

  await service.splitTabWithTab(2, 'right', {
    createNewTabForSameSplitDrop: true,
    targetClientPoint: { x: 10, y: 10 },
  })

  assert.deepEqual(calls, [
    ['resolve-url', 'drag-partner'],
    ['clear-auto-replacement'],
    ['split-with-new-tab', 1, 'radius://newtab/?seed=native', {
      direction: 'right',
      activeTab: 'created',
      cause: { source: 'radius', label: 'runtime.split-tab-with-tab.blank-partner' },
      expectedRevision: 17,
    }],
  ])
  assert.equal(commits[0]?.kind, 'split-tab-with-blank-partner')
  assert.equal(commits[0]?.tabId, 3)
})

test('ordinary self-target on an unsplit tab keeps the source active and places the blank opposite it', async () => {
  const service = new RendererTabSplitService()
  const owner = {}
  const before = workspaceSnapshot({
    orderedTabIds: [1],
    displayTabIds: [1],
    splits: {
      slots: [{ id: 'slot-1', root: { kind: 'leaf', id: 'cell-1', tabId: 1 } }],
      activeSlotId: 'slot-1',
      focusedCellId: 'cell-1',
    },
  })
  const calls: unknown[][] = []

  service.bind(owner, binding(before, {
    workspaceModel: {
      ...binding(before).workspaceModel,
      splitWithNewTab: (anchorTabId, url, options) => {
        calls.push([anchorTabId, url, options])
        return splitCreateOutcome(splitLayoutSnapshot(), 3)
      },
    },
  }))

  await service.splitTabWithTab(1, 'left')

  assert.deepEqual(calls, [[1, 'radius://newtab/', {
    direction: 'right',
    activeTab: 'anchor',
    cause: { source: 'radius', label: 'runtime.split-tab-with-tab.blank-anchor' },
    expectedRevision: 17,
  }]])
})

test('new-tab split falls back to one revision-fenced active create when no anchor exists', async () => {
  const service = new RendererTabSplitService()
  const owner = {}
  const before = workspaceSnapshot({
    nativeRevision: 0,
    nativeLayoutRevision: 0,
    orderedTabIds: [],
    displayTabIds: [],
    activeTabId: null,
    splits: { slots: [], activeSlotId: null, focusedCellId: null },
  })
  const after = workspaceSnapshot({ orderedTabIds: [9], displayTabIds: [9], activeTabId: 9 })
  const calls: unknown[][] = []
  const commits: RendererTabSplitCommit[] = []

  service.bind(owner, binding(before, {
    tabManager: { list: () => [] },
    resolveBlankTabUrl: (purpose) => {
      calls.push(['resolve-url', purpose])
      return 'radius://newtab/'
    },
    workspaceModel: {
      ...binding(before).workspaceModel,
      clearAutoLastTabReplacement: () => calls.push(['clear-auto-replacement']),
      createActiveTab: async (url, options) => {
        assert.ok(readChatCreationSeed(url!))
        calls.push(['create-active', stripChatCreationSeed(url!), options])
        return createOutcome(after, 9)
      },
    },
    onCommitted: (commit) => commits.push(commit),
  }))

  assert.equal(await service.splitTabWithNewTab('right'), 9)
  assert.deepEqual(calls, [
    ['resolve-url', 'new-tab'],
    ['clear-auto-replacement'],
    ['create-active', 'radius://newtab/', {
      cause: { source: 'radius', label: 'runtime.split-tab-with-new-tab.no-anchor' },
      expectedRevision: 0,
    }],
  ])
  assert.equal(commits[0]?.kind, 'split-tab-with-new-tab')
  assert.equal(commits[0]?.tabId, 9)
  assert.equal(stripChatCreationSeed(commits[0]!.targetUrl!), 'radius://newtab/')
})

test('new chat splits preserve a cold destination and hand focus to the committed pane on both axes', async () => {
  for (const direction of ['left', 'right', 'down'] as const) {
    for (const entry of ['new-tab', 'url'] as const) {
      const service = new RendererTabSplitService()
      const before = workspaceSnapshot()
      const after = splitLayoutSnapshot({ nativeRevision: 18, nativeLayoutRevision: 5 })
      const handles = [handle(1), { ...handle(2), url: 'about:blank' }]
      const requests: unknown[] = []
      const mutations: unknown[] = []
      service.bind({}, binding(before, {
        tabManager: { list: () => handles },
        resolveBlankTabUrl: () => 'radius://chat/',
        workspaceModel: {
          ...binding(before).workspaceModel,
          splitWithNewTab: (anchor, url, options) => {
            mutations.push({ anchor, url, options })
            return splitCreateOutcome(after, 2)
          },
        },
        onCommitted: commit => {
          const request = splitInputFocusRequest(commit, handles[1], after.activeTabId)!
          assert.ok(readChatCreationSeed(request.targetUrl!))
          requests.push({ ...request, targetUrl: stripChatCreationSeed(request.targetUrl!) })
        },
      }))
      assert.equal(await (entry === 'new-tab'
        ? service.splitTabWithNewTab(direction)
        : service.splitTabWithUrl('radius://chat/', direction)), 2)
      assert.equal(mutations.length, 1)
      assert.deepEqual(requests, [{ reason: 'active-tab-create', targetTabId: 2,
        targetCellId: 'cell-2', targetUrl: 'radius://chat/' }])
    }
  }
})

test('URL-backed split seeds project metadata in the native transaction and publishes before focus', async () => {
  const service = new RendererTabSplitService()
  const before = workspaceSnapshot()
  const after = splitLayoutSnapshot({ nativeRevision: 18, nativeLayoutRevision: 5 })
  const order: string[] = []
  const tabExtras = { projectPath: '/repos/feature', projectLabel: 'Feature', profileId: 'profile',
    persistenceRootPath: '/repos/feature', workspaceKind: 'worktree' as const,
    workspaceId: 'worktree', sourceProjectPath: '/repos/main' }
  service.bind({}, binding(before, {
    tabManager: { list: () => [handle(1), handle(2), handle(12)] },
    workspaceModel: {
      ...binding(before).workspaceModel,
      splitWithNewTab: (anchor, url, options) => {
        assert.equal(anchor, 1)
        assert.equal(new URL(url!).searchParams.get('projectLabel'), 'Feature')
        assert.equal(new URL(url!).searchParams.get('projectAttached'), '1')
        const { startChatRuntime, ...workspace } = browserShellTabExtrasFromMetadata(options?.metadata)!
        assert.ok(startChatRuntime?.model)
        assert.deepEqual(workspace, tabExtras)
        order.push('native')
        return splitCreateOutcome(after, 12)
      },
    },
    onCommitted: () => order.push('focus'),
  }))
  assert.equal(await service.splitTabWithUrl('radius://chat/', 'right', {
    anchorTabId: 1, tabExtras, onTabCreated: tabId => { assert.equal(tabId, 12); order.push('project') },
  }), 12)
  assert.deepEqual(order, ['native', 'project', 'focus'])
})

test('rejected project split creation never publishes a project binding or focus', async () => {
  for (const closed of [false, true]) {
    const service = new RendererTabSplitService()
    const before = workspaceSnapshot()
    service.bind({}, binding(before, {
      tabManager: { list: () => closed ? [] : [handle(1)] },
      workspaceModel: { ...binding(before).workspaceModel, splitWithNewTab: () => null },
      onCommitted: () => assert.fail('must not focus'),
    }))
    assert.equal(await service.splitTabWithUrl('radius://chat/', 'right', {
      anchorTabId: 1, tabExtras: { projectPath: '/repos/feature' },
      onTabCreated: () => assert.fail('must not bind a project'),
    }), null)
  }
})

test('URL-backed split creation owns terminal identity and transfers ownership after commit', async () => {
  const service = new RendererTabSplitService()
  const owner = {}
  const before = workspaceSnapshot()
  const after = splitLayoutSnapshot({
    nativeRevision: 18,
    nativeLayoutRevision: 5,
    orderedTabIds: [1, 2, 12],
    displayTabIds: [1, 2, 12],
  })
  const calls: unknown[][] = []
  const created = handle(12) as WebContentsHandle & { loadURL: (url: string) => Promise<void> }
  created.loadURL = async (url) => {
    calls.push(['load-url', url])
  }
  const terminalUrl =
    'radius://terminal/?scopeId=scope-1&conversationId=chat-1&terminalInstanceId=terminal-1&transferTerminalTabs=1'

  service.bind(owner, binding(before, {
    tabManager: { list: () => [handle(1), handle(2), created] },
    workspaceModel: {
      ...binding(before).workspaceModel,
      clearAutoLastTabReplacement: () => calls.push(['clear-auto-replacement']),
      splitWithNewTab: (anchorTabId, url, options) => {
        calls.push(['split-with-url', anchorTabId, url, options])
        return splitCreateOutcome(after, 12)
      },
    },
    onCommitted: (commit) => calls.push(['committed', commit.kind, commit.tabId]),
  }))

  assert.equal(await service.splitTabWithUrl(terminalUrl, 'right', { anchorTabId: 1 }), 12)
  assert.deepEqual(calls.map((call) => call[0]), [
    'clear-auto-replacement',
    'split-with-url',
    'load-url',
    'committed',
  ])
  assert.equal(calls[1]?.[1], 1)
  assert.equal((calls[1]?.[3] as { expectedRevision?: number }).expectedRevision, 17)
  assert.match(String(calls[1]?.[2]), /terminalInstanceId=/)
  assert.match(String(calls[2]?.[1]), /ownerBrowserTabId=12/)
})

test('title-header sideways/down actions preserve direction through the native split transaction', async () => {
  for (const direction of ['right', 'down'] as const) {
    const service = new RendererTabSplitService()
    const before = splitLayoutSnapshot()
    const after = splitLayoutSnapshot({ nativeRevision: 18, nativeLayoutRevision: 5 })
    const calls: unknown[][] = []
    service.bind({}, binding(before, {
      tabManager: { list: () => [handle(1), handle(2), handle(3)] },
      workspaceModel: {
        ...binding(before).workspaceModel,
        splitWithNewTab: (anchorTabId, url, options) => {
          calls.push([anchorTabId, url, options])
          return splitCreateOutcome(after, 3)
        },
      },
    }))
    assert.equal(await service.splitTabWithUrl('about:blank', direction, { anchorTabId: 1 }), 3)
    assert.deepEqual(calls, [[1, 'about:blank', {
      direction, activeTab: 'created', expectedRevision: 17,
      cause: { source: 'radius', label: 'runtime.split-tab-with-url' },
    }]])
  }
})

test('URL-backed split rejects a stale explicit anchor instead of retargeting', async () => {
  const service = new RendererTabSplitService()
  const owner = {}
  const before = workspaceSnapshot()
  const calls: string[] = []

  service.bind(owner, binding(before, {
    tabManager: { list: () => [handle(1), handle(2)] },
    workspaceModel: {
      ...binding(before).workspaceModel,
      clearAutoLastTabReplacement: () => calls.push('clear-auto-replacement'),
      createActiveTab: async () => {
        calls.push('create-active')
        return null
      },
      splitWithNewTab: () => {
        calls.push('split-with-new-tab')
        return null
      },
    },
  }))

  assert.equal(
    await service.splitTabWithUrl('radius://diffs/?projectPath=%2Ftmp%2Fradius', 'right', {
      anchorTabId: 999,
    }),
    null,
  )
  assert.deepEqual(calls, [])
})

test('terminal shortcut reaches one native split create below the active pane and activates the created terminal', async () => {
  const service = new RendererTabSplitService()
  const before = splitLayoutSnapshot()
  const after = splitLayoutSnapshot({ nativeRevision: 18, nativeLayoutRevision: 5 })
  const calls: unknown[][] = []
  const commits: RendererTabSplitCommit[] = []
  service.bind({}, binding(before, {
    tabManager: { list: () => [handle(1), handle(2), handle(3)] },
    workspaceModel: {
      ...binding(before).workspaceModel,
      createActiveTab: async () => { throw new Error('No standalone new tab') },
      splitWithNewTab: (anchorTabId, url, options) => {
        calls.push([anchorTabId, url, options])
        return splitCreateOutcome(after, 3)
      },
    },
    onCommitted: commit => commits.push(commit),
  }))
  assert.equal(await openTerminalSplitDown({ activeTabId: 2,
    tabs: [{ tabId: 1 }, { tabId: 2 }],
    tabGroups: [],
    splitTabWithUrl: service.splitTabWithUrl,
  }, {}, () => 'shortcut-terminal'), 3)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.[0], 2)
  const terminal = parseTerminalPopoutPageUrl(String(calls[0]?.[1]))
  assert.ok(terminal)
  assert.equal(terminal.scopeId, 'shortcut:shortcut-terminal')
  assert.equal(terminal.allowHomeDirectory, true)
  assert.deepEqual(calls[0]?.[2], { direction: 'down', activeTab: 'created', expectedRevision: 17,
    cause: { source: 'radius', label: 'runtime.split-tab-with-url' } })
  assert.deepEqual(commits.map(commit => [commit.kind, commit.tabId]), [['split-tab-with-url', 3]])
  assert.equal(commits[0]?.targetUrl, calls[0]?.[1],
    'cold terminal creation preserves its destination for the native focus handoff')
})

test('URL-backed split refuses missing or destroyed explicit anchor handles without creating a standalone tab', async () => {
  for (const handles of [[handle(2)], [{ ...handle(1), isDestroyed: true }, handle(2)]]) {
    const service = new RendererTabSplitService()
    const before = workspaceSnapshot()
    const calls: string[] = []
    service.bind({}, binding(before, {
      tabManager: { list: () => handles },
      workspaceModel: { ...binding(before).workspaceModel,
        clearAutoLastTabReplacement: () => calls.push('clear'),
        createActiveTab: async () => { calls.push('create'); return null },
        splitWithNewTab: () => { calls.push('split'); return null },
      },
    }))
    assert.equal(await service.splitTabWithUrl('radius://terminal/', 'down', { anchorTabId: 1 }), null)
    assert.deepEqual(calls, [])
  }
})

test('separate and move commands require a live multi-leaf slot and use its current revision', async () => {
  const service = new RendererTabSplitService()
  const owner = {}
  const before = splitLayoutSnapshot()
  const separated = workspaceSnapshot({ nativeRevision: 18, nativeLayoutRevision: 5 })
  const moved = splitLayoutSnapshot({ nativeRevision: 19, nativeLayoutRevision: 6 })
  const calls: unknown[][] = []
  const commits: RendererTabSplitCommit[] = []

  service.bind(owner, binding(before, {
    workspaceModel: {
      ...binding(before).workspaceModel,
      unsplitTab: (tabId, options) => {
        calls.push(['unsplit', tabId, options])
        return splitOutcome(separated)
      },
      moveSplitTab: (tabId, direction, options) => {
        calls.push(['move', tabId, direction, options])
        return splitOutcome(moved)
      },
    },
    onCommitted: (commit) => commits.push(commit),
  }))

  await service.separateTabFromSplit(2)
  await service.moveSplitTab(2, 'left')

  assert.deepEqual(calls, [
    ['unsplit', 2, {
      closeEmptyWindow: false,
      cause: { source: 'radius', label: 'runtime.separate-tab-from-split' },
      expectedRevision: 17,
    }],
    ['move', 2, 'left', {
      cause: {
        source: 'radius',
        label: 'runtime.move-split-tab',
      },
      expectedRevision: 17,
    }],
  ])
  assert.deepEqual(commits.map(({ kind, syncViewport }) => ({ kind, syncViewport })), [
    { kind: 'separate-tab-from-split', syncViewport: false },
    { kind: 'move-split-tab', syncViewport: true },
  ])
})

test('whole-split separation removes every pane but one in a single command', async () => {
  const threePaneSplit = (tabIds: readonly number[]) => splitLayoutSnapshot({
    orderedTabIds: [1, 2, 3],
    displayTabIds: [1, 2, 3],
    splits: {
      slots: [{
        id: 'slot-split',
        root: {
          kind: 'split',
          id: 'split-1',
          axis: 'horizontal',
          children: tabIds.map((tabId) => ({ kind: 'leaf', id: `cell-${tabId}`, tabId })),
          sizes: tabIds.map(() => 1 / tabIds.length),
        },
      }],
      activeSlotId: 'slot-split',
      focusedCellId: 'cell-2',
    },
  })
  const run = async (before: WorkspaceSnapshot, tabId: number, wholeSplit: boolean) => {
    const service = new RendererTabSplitService()
    const calls: unknown[] = []
    service.bind({}, binding(before, {
      workspaceModel: {
        ...binding(before).workspaceModel,
        unsplitTab: (id, options) => {
          calls.push([id, options?.unsplitTabIds ?? null, options?.cause?.label])
          return splitOutcome(workspaceSnapshot({ nativeRevision: 18, nativeLayoutRevision: 5 }))
        },
      },
    }))
    await service.separateTabFromSplit(tabId, { wholeSplit })
    return calls
  }

  assert.deepEqual(await run(threePaneSplit([1, 2, 3]), 2, true), [
    [2, [3, 2], 'runtime.unsplit-tabs'],
  ], 'panes leave from the end so the tab order survives')
  assert.deepEqual(await run(threePaneSplit([1, 2, 3]), 1, true), [
    [1, [3, 2], 'runtime.unsplit-tabs'],
  ])
  assert.deepEqual(await run(splitLayoutSnapshot(), 1, true), [
    [1, [2], 'runtime.unsplit-tabs'],
  ], 'a two-pane split needs only the one removal')
  assert.deepEqual(await run(threePaneSplit([1, 2, 3]), 2, false), [
    [2, null, 'runtime.separate-tab-from-split'],
  ], 'separating one tab leaves the other panes split')
  assert.deepEqual(await run(workspaceSnapshot(), 2, true), [])
})

test('move does not publish when Electron does not advance layout revision', async () => {
  const service = new RendererTabSplitService()
  const owner = {}
  const before = splitLayoutSnapshot()
  const commits: RendererTabSplitCommit[] = []

  service.bind(owner, binding(before, {
    workspaceModel: {
      ...binding(before).workspaceModel,
      moveSplitTab: () => splitOutcome(before),
    },
    onCommitted: (commit) => commits.push(commit),
  }))

  await service.moveSplitTab(2, 'right')
  assert.deepEqual(commits, [])
})

test('close-cell and resize resolve committed layout semantics outside React', async () => {
  const service = new RendererTabSplitService()
  const owner = {}
  const before = splitLayoutSnapshot()
  const resized = splitLayoutSnapshot({ nativeRevision: 18, nativeLayoutRevision: 5 })
  const calls: unknown[][] = []
  const commits: RendererTabSplitCommit[] = []

  service.bind(owner, binding(before, {
    closeTab: async (tabId, expectedRevision) => {
      calls.push(['close', tabId, expectedRevision])
      return { closed: true }
    },
    workspaceModel: {
      ...binding(before).workspaceModel,
      setSplitSizes: (splitId, sizes, options) => {
        calls.push(['resize', splitId, sizes, options])
        return splitOutcome(resized)
      },
    },
    onCommitted: (commit) => commits.push(commit),
  }))

  await service.closeSplitCell('cell-2')
  service.setSplitSizes('split-1', [0.4, 0.6])

  assert.deepEqual(calls, [
    ['close', 2, 4],
    ['resize', 'split-1', [0.4, 0.6], {
      anchorTabId: 2,
      expectedRevision: 17,
    }],
  ])
  assert.deepEqual(commits, [{
    kind: 'resize-split',
    presentation: 'layout-only',
    snapshot: resized,
    tabId: null,
    syncViewport: false,
  }])
})

test('close-cell fences on the fresh native layout revision after identity validation', async () => {
  const service = new RendererTabSplitService()
  const owner = {}
  const before = splitLayoutSnapshot()
  const calls: unknown[][] = []

  service.bind(owner, binding(before, {
    closeTab: async (tabId, expectedLayoutRevision) => {
      calls.push(['close', tabId, expectedLayoutRevision])
      return { closed: true }
    },
    readNativeSnapshot: () => {
      calls.push(['read'])
      return nativeSnapshot(before, { revision: 42, layoutRevision: 26 })
    },
  }))

  assert.equal(await service.closeSplitCell('cell-2'), true)
  assert.deepEqual(calls, [
    ['read'],
    ['close', 2, 26],
  ])
})

test('close-cell refuses to close when the native cell identity changed before dispatch', async () => {
  const service = new RendererTabSplitService()
  const owner = {}
  const before = splitLayoutSnapshot()
  const remappedLayout = splitLayoutSnapshot({
    nativeRevision: 19,
    splits: {
      ...before.splits,
      slots: [{
        id: 'slot-split',
        root: {
          kind: 'split',
          id: 'split-1',
          axis: 'horizontal',
          children: [
            { kind: 'leaf', id: 'cell-1', tabId: 1 },
            { kind: 'leaf', id: 'cell-2', tabId: 3 },
          ],
          sizes: [0.5, 0.5],
        },
      }],
    },
  })
  const calls: unknown[][] = []
  service.bind(owner, binding(before, {
    closeTab: async (tabId, expectedLayoutRevision) => {
      calls.push(['close', tabId, expectedLayoutRevision])
      return { closed: false }
    },
    readNativeSnapshot: () => {
      calls.push(['read'])
      return nativeSnapshot(remappedLayout, { revision: 19, ids: [1, 3] })
    },
  }))

  assert.equal(await service.closeSplitCell('cell-2'), false)
  assert.deepEqual(calls, [['read']])
})

test('page-forwarded pane shortcuts recheck fullscreen at execution time and resume after exit', async () => {
  const service = new RendererTabSplitService()
  const before = splitLayoutSnapshot()
  const fullscreenOwner = {}
  const activated: number[] = []
  const prepared: number[] = []
  service.bind({}, binding(before, {
    prepareFocus: context => { prepared.push(context.tabId); return binding(before).prepareFocus(context) },
    workspaceModel: { ...binding(before).workspaceModel,
      activateTab: tabId => { activated.push(tabId); return null } },
  }))
  const registry = new RendererBrowserShortcutRegistry()
  registry.register('tabs.focus-previous-pane', {}, () => { void service.focusAdjacentSplitPane('previous') })
  let page!: (event: WebsiteKeybindingEventDetail) => void
  const queued: Array<() => void> = []
  const transport = new RendererBrowserShortcutTransport(registry, {
    addWebsiteKeybindingListener: callback => { page = callback; return () => {} },
    onBrowserShortcut: () => () => {}, dispatchUnhandled: () => assert.fail('unhandled'),
    now: () => 100, schedule: callback => { queued.push(callback) },
    confirmWebsiteConflict: () => false, runBrowserShortcut: async () => {}, setKeybindingConflictPolicy: async () => {},
  }, { ensureSubscription: () => {}, findWebsiteEntry: () => ({
    ...getShortcut('tabs.focus-previous-pane')!, conflictPolicy: 'radius-first',
  } as BrowserShortcutSnapshotEntry) })
  transport.start()
  try {
    page({ accelerator: 'Control+Alt+Left', defaultPrevented: false })
    rendererContentFullscreenStore.update(fullscreenOwner, true)
    queued.splice(0).forEach(callback => callback())
    page({ accelerator: 'Control+Alt+Left', defaultPrevented: true })
    queued.splice(0).forEach(callback => callback())
    await service.focusAdjacentSplitPane('previous') // Menu/legacy paths share the same guard.
    assert.deepEqual(prepared, [], 'Do not even focus a guest hidden by fullscreen')
    assert.deepEqual(activated, [], 'Neither already-fullscreen nor queued-before-fullscreen keys may switch panes')
    rendererContentFullscreenStore.update(fullscreenOwner, false)
    page({ accelerator: 'Control+Alt+Left', defaultPrevented: false })
    queued.splice(0).forEach(callback => callback())
    assert.deepEqual(prepared, [1])
    assert.deepEqual(activated, [1])
  } finally {
    transport.dispose()
    rendererContentFullscreenStore.release(fullscreenOwner)
  }
})

test('adjacent pane focus follows native layout order and reads each synchronous activation', async () => {
  const service = new RendererTabSplitService()
  let current = splitLayoutSnapshot({ activeTabId: 1, orderedTabIds: [3, 2, 1, 9] })
  const first = current.splits.slots[0]!
  assert.equal(first.root.kind, 'split')
  if (first.root.kind !== 'split') return
  current = { ...current, splits: { ...current.splits, focusedCellId: 'cell-1', slots: [
    { ...first, root: { ...first.root, children: [first.root.children[0]!, {
      kind: 'split', id: 'vertical', axis: 'vertical', children: [
        first.root.children[1]!, { kind: 'leaf', id: 'cell-3', tabId: 3 },
      ],
    }] } },
    { id: 'unrelated', root: { kind: 'leaf', id: 'cell-9', tabId: 9 } },
  ] } }
  const activated: number[] = []
  const committed: number[] = []
  service.bind({}, binding(current, {
    workspaceModel: { ...binding(current).workspaceModel,
      getLatest: () => current,
      activateTab: (tabId, options) => {
        assert.equal(options?.expectedRevision, current.nativeRevision)
        assert.equal(options?.focusedCellId, `cell-${tabId}`)
        activated.push(tabId)
        current = { ...current, activeTabId: tabId, nativeRevision: current.nativeRevision + 1,
          splits: { ...current.splits, focusedCellId: `cell-${tabId}` } }
        return { snapshot: current, nativeResult: { success: true, activeTabId: tabId,
          acceptedRevision: current.nativeRevision } as BrowserShellElectronWebContentsActivateTabResult }
      },
    },
    onFocusCommitted: commit => committed.push(commit.tabId),
  }))
  // No React render and no await between key presses.
  await Promise.all(['previous', 'next', 'next', 'next', 'previous', 'previous', 'previous']
    .map(direction => service.focusAdjacentSplitPane(direction as 'previous' | 'next')))
  assert.deepEqual(activated, [2, 3, 2, 1])
  assert.deepEqual(committed, activated)
  // Pane 1 spans the full height. Only panes 2 and 3 share a horizontal edge.
  for (const direction of ['up', 'down', 'next', 'up', 'down', 'down', 'up'] as const) {
    await service.focusAdjacentSplitPane(direction)
  }
  assert.deepEqual(activated.slice(4), [2, 3, 2])
  assert.deepEqual(committed, activated)
  assert.equal(current.splits.activeSlotId, 'slot-split')
})

test('adjacent pane focus safely ignores single tabs, stale slots, missing handles and released owners', async () => {
  for (const state of [workspaceSnapshot(), splitLayoutSnapshot({ activeTabId: null }),
    splitLayoutSnapshot({ activeTabId: 99 }),
    { ...splitLayoutSnapshot(), splits: { ...splitLayoutSnapshot().splits, activeSlotId: 'gone' } },
  ]) {
    const service = new RendererTabSplitService()
    service.bind({}, binding(state, {
      prepareFocus: () => assert.fail('no focus outside an active split'),
      onFocusCommitted: () => assert.fail('no commit'),
    }))
    await service.focusAdjacentSplitPane('previous')
    await service.focusAdjacentSplitPane('next')
  }
  const service = new RendererTabSplitService()
  const state = splitLayoutSnapshot()
  const release = service.bind({}, binding(state, {
    tabManager: { list: () => [handle(2)] },
    workspaceModel: { ...binding(state).workspaceModel,
      activateTab: () => assert.fail('missing handle must not activate') },
    onFocusCommitted: () => assert.fail('missing handle must not commit'),
  }))
  await service.focusAdjacentSplitPane('previous')
  release()
  await service.focusAdjacentSplitPane('previous')
})

test('adjacent pane focus does not publish focus when native activation rejects the command', async () => {
  const service = new RendererTabSplitService()
  const state = splitLayoutSnapshot()
  let attempts = 0
  service.bind({}, binding(state, {
    workspaceModel: { ...binding(state).workspaceModel, activateTab: tabId => {
      assert.equal(tabId, 1)
      attempts++
      return null
    } },
    onFocusCommitted: () => assert.fail('rejected activation must not publish'),
  }))
  await service.focusAdjacentSplitPane('previous')
  assert.equal(attempts, 1)
  assert.equal(state.activeTabId, 2)
})

test('focus prepares the guest before one revision-fenced native activation', async () => {
  const service = new RendererTabSplitService()
  const owner = {}
  const before = splitLayoutSnapshot({ activeTabId: 1 })
  const after = splitLayoutSnapshot({ nativeRevision: 18, nativeLayoutRevision: 5 })
  const targetHandle = handle(2)
  const calls: unknown[][] = []

  service.bind(owner, binding(before, {
    tabManager: { list: () => [handle(1), targetHandle] },
    prepareFocus: (context) => {
      calls.push(['prepare', context.cellId, context.tabId, context.targetHandle?.id])
      return {
        focusMode: 'chat-composer',
        focusedGuest: true,
        hasContentView: true,
        postedComposerFocus: true,
      }
    },
    workspaceModel: {
      ...binding(before).workspaceModel,
      activateTab: (tabId, options) => {
        calls.push(['activate', tabId, options])
        return {
          nativeResult: {
            success: true,
            activeTabId: tabId,
            acceptedRevision: 18,
            acceptedLayoutRevision: 5,
          } as BrowserShellElectronWebContentsActivateTabResult,
          snapshot: after,
        }
      },
    },
    onFocusCommitted: (commit) => {
      calls.push(['committed', commit.cellId, commit.tabId, commit.targetHandle.id])
    },
  }))

  await service.focusSplitCell('cell-2')

  assert.deepEqual(calls, [
    ['prepare', 'cell-2', 2, 2],
    ['activate', 2, {
      focusedCellId: 'cell-2',
      cause: { source: 'radius', label: 'runtime.focus-split-cell' },
      expectedRevision: 17,
    }],
    ['committed', 'cell-2', 2, 2],
  ])
})

test('focus keeps pre-commit guest focus but skips Electron when the pane is already active', async () => {
  const service = new RendererTabSplitService()
  const owner = {}
  const before = splitLayoutSnapshot()
  const calls: string[] = []

  service.bind(owner, binding(before, {
    prepareFocus: () => {
      calls.push('prepare')
      return {
        focusMode: 'web-content',
        focusedGuest: true,
        hasContentView: true,
        postedComposerFocus: false,
      }
    },
    workspaceModel: {
      ...binding(before).workspaceModel,
      activateTab: () => {
        calls.push('activate')
        return null
      },
    },
    onFocusCommitted: () => calls.push('committed'),
  }))

  await service.focusSplitCell('cell-2')
  assert.deepEqual(calls, ['prepare'])
})


test('both split commands capture the anchor runtime in native metadata before activation', async () => {
  const runtime = { provider: 'codex-bridge', model: 'codex-bridge/gpt-5.5', intelligenceLevel: 'xhigh',
    speed: 'fast', agentExecutionMode: 'project', permissionMode: 'ask', chatMode: 'agent' } as const
  for (const method of ['new-tab', 'page-context'] as const) {
    const before = workspaceSnapshot()
    let captured = false
    const service = new RendererTabSplitService(() => undefined, () => undefined, tabId => {
      assert.equal(tabId, 1); return runtime
    })
    service.bind({}, binding(before, {
      tabManager: { list: () => [handle(1), handle(2), handle(9)] },
      workspaceModel: { ...binding(before).workspaceModel, splitWithNewTab: (_anchor, url, options) => {
        assert.deepEqual(browserShellTabExtrasFromMetadata(options?.metadata)?.startChatRuntime, runtime)
        assert.equal(readChatCreationSeed(url!)?.runtimeInherited, true)
        captured = true
        return splitCreateOutcome(workspaceSnapshot({ activeTabId: 9 }), 9)
      } },
      onCommitted: () => assert.equal(captured, true),
    }))
    assert.equal(await (method === 'new-tab' ? service.splitTabWithNewTab('right')
      : service.splitTabWithUrl('radius://chat/', 'down')), 9)
  }
})


test('split close preserves a beforeunload cancellation without removing the pane', async () => {
  const service = new RendererTabSplitService()
  const snapshot = splitLayoutSnapshot()
  const cancelled = { closed: false, reason: 'beforeunload-cancelled' }
  const commits: RendererTabSplitCommit[] = []
  service.bind({}, binding(snapshot, {
    closeTab: async () => cancelled,
    onCommitted: (commit) => commits.push(commit),
  }))
  assert.deepEqual(await service.requestCloseSplitCell('cell-2'), cancelled)
  assert.equal(await service.closeSplitCell('cell-2'), false)
  assert.deepEqual(commits, [])
})
