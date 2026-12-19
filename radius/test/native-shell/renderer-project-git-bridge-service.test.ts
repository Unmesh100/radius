import assert from 'node:assert/strict'
import test from 'node:test'

import type { NativeBrowserShellTabsSourceSnapshot } from '../../src/renderer/features/native-shell/native-browser-shell-tabs-source.ts'
import type { BrowserShellTabExtras } from '../../src/renderer/features/tabs/state/tab-extras-store.ts'
import type { ProjectGitStatusResponse } from '../../src/shared/project-git/contracts.ts'
import {
  RendererProjectGitBridgeService,
  resolveProjectGitBridgePath,
} from '../../src/renderer/features/tabs/runtime/renderer-project-git-bridge-service.ts'

function status(projectPath: string, branch = 'main'): ProjectGitStatusResponse {
  return {
    success: true,
    projectPath,
    isGitRepository: true,
    currentBranch: branch,
    defaultBranch: 'main',
    dirtyFileCount: 0,
    branches: [],
  }
}

test('project-git bridge follows the active authoritative tab and preserves request metadata', async () => {
  const handlers = new Map<string, (payload: unknown) => void>()
  let messageCleanupCount = 0
  const webContents = {
    id: 7,
    isDestroyed: false,
    internalPages: {
      onMessage: (channel: string, handler: (payload: unknown) => void) => {
        handlers.set(channel, handler)
        return () => {
          messageCleanupCount += 1
          if (handlers.get(channel) === handler) handlers.delete(channel)
        }
      },
      refreshInfo: async () => undefined,
      whenReady: async () => undefined,
    },
  }
  let sourceListener: (() => void) | null = null
  let extrasListener: (() => void) | null = null
  let readyListener: ((request: { browserTabId: number }) => void) | null = null
  let sourceReleases = 0
  let extrasReleases = 0
  let readyReleases = 0
  let projectPath = '/repo/current'
  let activeTabId: number | null = 7
  const statusRequests: string[] = []
  const checkoutRequests: Array<{ projectPath: string; branchName: string }> = []
  const createRequests: Array<{ projectPath: string; branchName: string }> = []
  const commitRequests: Array<{
    projectPath: string
    branchName: string
    message: string
    includeUnstaged?: boolean
  }> = []
  const posted: ProjectGitStatusResponse[] = []
  const cached: ProjectGitStatusResponse[] = []

  const service = new RendererProjectGitBridgeService(
    {
      getExtras: () => ({ projectPath } satisfies BrowserShellTabExtras),
      subscribe: (listener) => {
        extrasListener = listener
        return () => { extrasReleases += 1 }
      },
    },
    {
      attachWorktree: async (tabId, path) => {
        assert.equal(tabId, 7)
        projectPath = path
        extrasListener?.()
      },
      cache: (response) => { cached.push(response) },
      checkoutBranch: async (request) => {
        checkoutRequests.push(request)
        if (request.branchName === 'occupied') {
          return { ...status(request.projectPath), success: false, currentBranch: null, defaultBranch: null,
            dirtyFileCount: 0, branches: [], error: 'already checked out', errorType: 'branch-in-other-worktree',
            worktreePath: '/repo/linked' }
        }
        return status(request.projectPath, request.branchName)
      },
      commitAndCheckoutBranch: async (request) => {
        commitRequests.push(request)
        return status(request.projectPath, request.branchName)
      },
      createAndCheckoutBranch: async (request) => {
        createRequests.push(request)
        return status(request.projectPath, request.branchName)
      },
      post: (_target, response) => { posted.push(response) },
      status: async (request) => {
        statusRequests.push(request.projectPath)
        return status(request.projectPath, request.projectPath === '/repo/linked' ? 'occupied' : 'main')
      },
    },
    {
      available: () => true,
      subscribeReady: (listener) => {
        readyListener = listener
        return () => { readyReleases += 1 }
      },
    },
  )
  const source = {
    getSnapshot: () => ({
      activeTabId,
      tabs: activeTabId === null ? [] : [{ tabId: 7, active: true }],
      getWebContentsById: (tabId: number) => tabId === 7 ? webContents : null,
    } as unknown as NativeBrowserShellTabsSourceSnapshot),
    subscribe: (listener: () => void) => {
      sourceListener = listener
      return () => { sourceReleases += 1 }
    },
  }
  const owner = {}
  service.bind(owner, source)
  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.deepEqual(statusRequests, ['/repo/current'])
  assert.equal(handlers.size, 8)

  handlers.get('chat:project-branch-checkout')?.({
    branchName: 'feature/native',
    projectPath: '/repo/spoofed',
    requestId: 42,
  })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(checkoutRequests, [{
    branchName: 'feature/native',
    projectPath: '/repo/current',
  }])
  assert.equal(posted.at(-1)?.requestId, 42)
  assert.equal(posted.at(-1)?.requestKind, 'checkout')

  handlers.get('newtab:project-branch-create-checkout')?.({
    branchName: 'feature/new',
    projectPath: '/repo/current',
    requestId: 43,
  })
  handlers.get('chat:project-branch-commit-checkout')?.({
    branchName: 'feature/commit',
    includeUnstaged: false,
    message: 'Checkpoint',
    projectPath: '/repo/current',
    requestId: 44,
  })
  handlers.get('newtab:project-branches-refresh')?.({ requestId: 45 })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(createRequests, [{
    branchName: 'feature/new',
    projectPath: '/repo/current',
  }])
  assert.deepEqual(commitRequests, [{
    branchName: 'feature/commit',
    includeUnstaged: false,
    message: 'Checkpoint',
    projectPath: '/repo/current',
  }])
  assert.equal(posted.some((response) => response.requestId === 43), true)
  assert.equal(posted.some((response) => response.requestId === 44), true)
  assert.equal(posted.some((response) => response.requestId === 45), true)

  readyListener?.({ browserTabId: 7 })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(statusRequests, [
    '/repo/current',
    '/repo/current',
    '/repo/current',
  ])

  projectPath = '/repo/next'
  extrasListener?.()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(posted.at(-1)?.projectPath, '/repo/next')

  handlers.get('newtab:project-branch-checkout')?.({ branchName: 'occupied', requestId: 46 })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(projectPath, '/repo/linked')
  const checkout = posted.find(response => response.requestId === 46)
  assert.equal(checkout?.projectPath, projectPath)
  assert.equal(checkout?.currentBranch, 'occupied')
  assert.equal(checkout?.success, true)

  activeTabId = null
  sourceListener?.()
  assert.equal(messageCleanupCount, 8)
  assert.equal(service.release({}), false)
  assert.equal(service.release(owner), true)
  assert.equal(sourceReleases, 1)
  assert.equal(extrasReleases, 1)
  assert.equal(readyReleases, 1)
  assert.equal(cached.length, posted.length)
})

test('project-git bridge rejects placeholder and mismatched project paths', () => {
  assert.equal(resolveProjectGitBridgePath(null, '__attached__'), null)
  assert.equal(resolveProjectGitBridgePath('/repo/current', '/repo/spoofed'), '/repo/current')
  assert.equal(resolveProjectGitBridgePath(null, '/repo/requested'), '/repo/requested')
})

test('project-git bridge drops a delayed response after the active surface changes', async () => {
  let resolveStatus: ((response: ProjectGitStatusResponse) => void) | null = null
  let sourceListener: (() => void) | null = null
  let activeTabId: number | null = 1
  const postedTabIds: number[] = []
  const handles = new Map([
    [1, { id: 1, isDestroyed: false }],
    [2, { id: 2, isDestroyed: false }],
  ])
  const service = new RendererProjectGitBridgeService(
    {
      getExtras: (tabId) => ({ projectPath: `/repo/${tabId}` }),
      subscribe: () => () => {},
    },
    {
      attachWorktree: async () => assert.fail('unexpected worktree attachment'),
      cache: () => {},
      checkoutBranch: async (request) => status(request.projectPath),
      commitAndCheckoutBranch: async (request) => status(request.projectPath),
      createAndCheckoutBranch: async (request) => status(request.projectPath),
      post: (webContents) => { postedTabIds.push(webContents.id) },
      status: ({ projectPath }) => projectPath === '/repo/1'
        ? new Promise<ProjectGitStatusResponse>((resolve) => { resolveStatus = resolve })
        : Promise.resolve(status(projectPath)),
    },
    {
      available: () => true,
      subscribeReady: () => () => {},
    },
  )
  const source = {
    getSnapshot: () => ({
      activeTabId,
      tabs: [{ tabId: activeTabId, active: true }],
      getWebContentsById: (tabId: number) => handles.get(tabId) ?? null,
    } as unknown as NativeBrowserShellTabsSourceSnapshot),
    subscribe: (listener: () => void) => {
      sourceListener = listener
      return () => {}
    },
  }

  service.bind({}, source)
  activeTabId = 2
  sourceListener?.()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(postedTabIds, [2])

  assert.ok(resolveStatus)
  resolveStatus(status('/repo/1'))
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(postedTabIds, [2])
})
