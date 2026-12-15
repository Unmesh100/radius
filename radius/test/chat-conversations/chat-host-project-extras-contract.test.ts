import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import {
  chatRestoreMetadataFromNativeMetadata,
  tabMetadataWithChatRestore,
} from '../../src/shared/tabs/chat-restore-metadata.ts'
import { buildAttachedWorkspaceNewtabUrl } from '../../src/shared/tabs/workspace-tab-descriptor.ts'

const repoRoot = resolve(import.meta.dirname, '../..')

function readRadiusSource(path: string): string {
  return readFileSync(resolve(repoRoot, path), 'utf8')
}

function sourceBetween(source: string, start: string, end: string): string {
  const startIndex = source.indexOf(start)
  assert.notEqual(startIndex, -1, `missing source marker: ${start}`)
  const endIndex = source.indexOf(end, startIndex)
  assert.notEqual(endIndex, -1, `missing source marker: ${end}`)
  return source.slice(startIndex, endIndex)
}

test('active tab context writes project workspace extras atomically', () => {
  const hostSource = readRadiusSource(
    'src/renderer/features/chat/host/renderer-chat-conversation-service.ts',
  )
  const syncFieldsEqualSource = sourceBetween(
    hostSource,
    'function tabExtrasSyncFieldsEqual',
    'function browserTabsEqual',
  )
  const setActiveTabContextSource = sourceBetween(
    hostSource,
    'readonly setActiveBrowserTabContext',
    'readonly syncBrowserTabs',
  )

  assert.match(syncFieldsEqualSource, /workspaceKind/)
  assert.match(syncFieldsEqualSource, /workspaceId/)
  assert.match(syncFieldsEqualSource, /sourceProjectPath/)
  assert.match(syncFieldsEqualSource, /persistenceRootPath/)

  assert.match(setActiveTabContextSource, /request\.projectPath === undefined/)
  assert.match(setActiveTabContextSource, /projectWorkspaceTabExtras\(project\)/)
  assert.match(setActiveTabContextSource, /\.\.\.extrasPatch/)
})

test('project tab grouping is attach-time, not a continuous extras reconciliation loop', () => {
  const tabsContextSource = readRadiusSource('src/renderer/features/tabs/context/tabs-context.tsx')
  const runtimeSource = readRadiusSource('src/renderer/features/tabs/hooks/use-contentview-runtime.ts')
  const newtabSource = readRadiusSource('src/renderer/internal-pages/newtab/NewTab.tsx')
  const newtabCommandHandlersSource = readRadiusSource('src/renderer/features/tabs/internal-pages/newtab-command-handlers.ts')
  const projectCommandSource = readRadiusSource(
    'src/renderer/features/tabs/runtime/renderer-project-command-service.ts',
  )
  const workspaceModelSource = readRadiusSource(
    'src/renderer/features/tabs/workspace/tab-workspace-model.ts',
  )
  const createGroupWithTabSource = sourceBetween(
    runtimeSource,
    'const createGroupWithTab = React.useCallback',
    'const renameTabGroup = React.useCallback',
  )

  assert.doesNotMatch(tabsContextSource, /deriveProjectChatTabGroupInputs/)
  assert.doesNotMatch(tabsContextSource, /reconcileManagedProjectTabGroups/)
  assert.match(tabsContextSource, /attachProjectToBrowserTabAndGroup/)
  assert.doesNotMatch(tabsContextSource, /organizeTabIntoProjectGroup/)
  assert.match(projectCommandSource, /readonly attachWorkspaceTab/)
  assert.match(workspaceModelSource, /commitProjectAttachment\(input:/)
  assert.match(workspaceModelSource, /managed:\s*false/)
  assert.match(createGroupWithTabSource, /model\.createGroup\(tabId, options\)/)
  assert.doesNotMatch(createGroupWithTabSource, /getWebContentsNamespace\(\)\.groupTabs/)
  assert.match(newtabSource, /sendNewtabAttachProject\(post\)/)
  assert.match(newtabSource, /sendNewtabSelectRecentProject\(post/)
  assert.match(newtabSource, /sendNewtabRemoveProject\(post\)/)
  assert.match(newtabCommandHandlersSource, /onAttachProject/)
  assert.match(newtabCommandHandlersSource, /onSelectRecentProject/)
  assert.match(newtabCommandHandlersSource, /onRemoveProject/)
  assert.doesNotMatch(newtabSource, /attachProjectToBrowserTab\(/)
  assert.doesNotMatch(newtabSource, /detachProjectFromBrowserTab\(/)
})

test('worktree creation opens through the workspace-tab orchestration path', () => {
  const projectCommandSource = readRadiusSource('src/renderer/features/tabs/runtime/renderer-project-command-service.ts')
  const projectWorkspaceSource = readRadiusSource('src/renderer/features/tabs/runtime/project-workspace-service.ts')
  const newtabAttachProjectSource = readRadiusSource('src/renderer/features/tabs/runtime/renderer-newtab-attachment-service.ts')
  const chatPageSource = readRadiusSource('src/renderer/internal-pages/chat/use-chat-project.tsx')
  const openWorkspaceTabSource = sourceBetween(
    projectCommandSource,
    'readonly openWorkspaceTab:',
    'private readonly handleWorktreeDeleted',
  )
  const chatPageProjectAttachSource = sourceBetween(
    chatPageSource,
    'const handleAttachProject = React.useCallback',
    'const toggleBranchMenu = React.useCallback',
  )

  assert.match(openWorkspaceTabSource, /openMainWindowWorkspace\(workspaceRecordToTabDescriptor\(workspace\)/)
  assert.match(openWorkspaceTabSource, /active: options\?\.activate \?\? !this\.getState\(\)\.preserveActiveStreamingChat/)
  assert.match(openWorkspaceTabSource, /createBackgroundTab\(buildAttachedWorkspaceNewtabUrl\(workspace\)/)
  assert.match(openWorkspaceTabSource, /this\.attachment\.attach\(\{/)
  assert.match(openWorkspaceTabSource, /await context\.setActiveTab\(tabId\)/)
  assert.match(projectCommandSource, /preserveActiveStreamingChat/)
  assert.match(projectCommandSource, /@renderer\/features\/tabs\/lib\/workspace-tab-descriptor/)
  assert.doesNotMatch(projectCommandSource, /function workspaceLabelForTabDescriptor/)
  const url = new URL(buildAttachedWorkspaceNewtabUrl({ rootPath: '/checkouts/private', label: 'New project' }))
  assert.equal(url.searchParams.get('projectAttached'), '1')
  assert.equal(url.searchParams.get('projectLabel'), 'New project')
  assert.ok(!decodeURIComponent(url.href).includes('/checkouts/private'))

  assert.match(projectWorkspaceSource, /openedWorkspacePromise \?\?= this\.getContext\(\)\.openWorkspaceTab\(workspace/)
  assert.doesNotMatch(projectWorkspaceSource, /runtime\.createTab/)
  assert.doesNotMatch(projectWorkspaceSource, /recentProjectsStore/)
  assert.doesNotMatch(newtabAttachProjectSource, /recentProjectsStore/)
  assert.match(chatPageProjectAttachSource, /sendChatSurfaceAttachProject\(post\)/)
  assert.match(chatPageProjectAttachSource, /sendChatSurfaceSelectRecentProject\(post/)
  assert.match(chatPageProjectAttachSource, /sendChatSurfaceRemoveProject\(post\)/)
  assert.doesNotMatch(chatPageProjectAttachSource, /recentProjectsStore\.recordProjectOpen/)
})

test('chat tab restore metadata carries workspace identity', () => {
  const restoreSource = readRadiusSource('src/renderer/features/chat/tab-restore/use-chat-tab-restore.ts')
  const tabGroupsSource = readRadiusSource('src/renderer/features/tabs/groups/tab-groups.ts')
  const tabSessionSource = readRadiusSource('src/shared/tabs/tab-session.ts')

  const chat = {
    conversationId: 'chat', workspaceKind: 'worktree' as const,
    workspaceId: 'w', sourceProjectPath: '/source', projectPath: '/checkout',
  }
  const original = { radius: { unrelated: true } }
  const saved = tabMetadataWithChatRestore(original, chat)
  assert.deepEqual(chatRestoreMetadataFromNativeMetadata(saved), chat)
  assert.deepEqual(tabMetadataWithChatRestore(saved, null), original)
  assert.deepEqual(original, { radius: { unrelated: true } })
  assert.match(tabSessionSource, /metadata\?: unknown/)
  assert.doesNotMatch(tabSessionSource, /chat\?: BrowserShellPersistedTabChatRestoreMetadata/)
  assert.doesNotMatch(tabSessionSource, /function normalizeTabChatRestoreMetadata/)
  assert.match(tabGroupsSource, /chatRestoreMetadataFromNativeMetadata/)
  assert.match(restoreSource, /const workspaceKind = extras\?\.workspaceKind/)
  assert.match(restoreSource, /const workspaceId = extras\?\.workspaceId/)
  assert.match(restoreSource, /const sourceProjectPath = extras\?\.sourceProjectPath/)
  assert.equal(chatRestoreMetadataFromNativeMetadata({ radius: { chat: { ...chat, conversationId: ' ' } } }), undefined)
})

test('chat context identity carries workspace metadata for URL-only restores', () => {
  const contextServiceSource = readRadiusSource('src/renderer/features/chat/host/renderer-chat-context-service.ts')
  const sharedChatContractSource = readRadiusSource('src/shared/chat/contracts.ts')
  const bridgeSource = readRadiusSource('src/renderer/features/tabs/hooks/chat-command-bridge.ts')
  const hostIdentityTypeSource = sourceBetween(
    contextServiceSource,
    'export interface BrowserShellChatIdentity',
    'export interface BrowserShellChatContext',
  )
  const resolveContextSource = sourceBetween(
    contextServiceSource,
    'readonly resolveChatContext =',
    'export const rendererChatContextService',
  )
  const buildProjectSnapshotSource = sourceBetween(
    bridgeSource,
    'function buildProjectSnapshot',
    'function emptyGitSnapshot',
  )

  assert.match(sharedChatContractSource, /workspaceKind\?: BrowserShellWorkspaceKind \| null/)
  assert.match(sharedChatContractSource, /workspaceId\?: string \| null/)
  assert.match(sharedChatContractSource, /sourceProjectPath\?: string \| null/)
  assert.match(hostIdentityTypeSource, /workspaceKind\?: BrowserShellWorkspaceKind \| null/)
  assert.match(hostIdentityTypeSource, /workspaceId\?: string \| null/)
  assert.match(hostIdentityTypeSource, /sourceProjectPath\?: string \| null/)
  assert.match(resolveContextSource, /workspaceKind: project\?\.kind \?\? extras\?\.workspaceKind/)
  assert.match(resolveContextSource, /workspaceId: project\?\.workspaceId \?\? extras\?\.workspaceId/)
  assert.match(resolveContextSource, /sourceProjectPath: project\?\.sourceProjectPath \?\? extras\?\.sourceProjectPath/)
  assert.match(buildProjectSnapshotSource, /workspaceKind: identity\?\.workspaceKind \?\? extras\?\.workspaceKind \?\? null/)
  assert.match(buildProjectSnapshotSource, /workspaceId: identity\?\.workspaceId \?\? extras\?\.workspaceId \?\? null/)
  assert.match(buildProjectSnapshotSource, /sourceProjectPath: identity\?\.sourceProjectPath \?\? extras\?\.sourceProjectPath \?\? null/)
})

test('destroyed tabs clear stale chat host project extras outside React', () => {
  const tabsContextSource = readRadiusSource('src/renderer/features/tabs/context/tabs-context.tsx')
  const activeTabHostSyncSource = readRadiusSource(
    'src/renderer/features/tabs/runtime/renderer-chat-browser-state-service.ts',
  )
  const addTabSource = sourceBetween(
    tabsContextSource,
    'const addTab = React.useCallback',
    'const addTabToGroupRight = React.useCallback',
  )
  const contextValueSource = sourceBetween(
    tabsContextSource,
    'const tabsContextValue = useMemo<TabsContextProps>',
    'const tabsFrameActionRef = React.useRef',
  )

  assert.match(addTabSource, /return runtime\.addTab\(url\)/)
  assert.match(addTabSource, /return runtime\.addTabToRight\(tabId\)/)
  assert.doesNotMatch(addTabSource, /removeBrowserTab/)
  assert.match(contextValueSource, /addTab,\s*\n\s*addTabToRight,/)
  assert.doesNotMatch(contextValueSource, /addTab:\s*runtime\.addTab/)
  assert.doesNotMatch(contextValueSource, /addTabToRight:\s*runtime\.addTabToRight/)
  assert.match(activeTabHostSyncSource, /registerTabDestroyedCleanup/)
  assert.match(activeTabHostSyncSource, /chat-host:remove-browser-tab/)
})
