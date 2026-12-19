import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import type * as WorkOSAuth from '../../src/main/lib/workos-auth'
import type { WorkOSAuthIpcHandlers } from '../../src/main/lib/workos-auth/ipc-handlers'
import { WORKOS_AUTH_CHANGED_EVENT, type BrowserShellWorkOSAuthSession } from '../../src/shared/workos-auth/contracts'

const require = createRequire(import.meta.url)
const { transformSync } = createRequire(require.resolve('tsx/package.json'))('esbuild')

const SIGNED_IN: BrowserShellWorkOSAuthSession = {
  authenticated: true,
  user: { id: 'user_01TESTRECOVERY000000000000' } as NonNullable<BrowserShellWorkOSAuthSession['user']>,
  expiresAt: 4_102_444_800_000,
  sessionId: 'session_recovered',
  pendingEmailVerification: null,
}

function createRecoveryHarness() {
  const source = readFileSync(new URL('../../src/main/lib/workos-auth/index.ts', import.meta.url), 'utf8')
  const { code } = transformSync(source, { loader: 'ts', format: 'cjs' })
  const module = { exports: {} as typeof WorkOSAuth }
  const state = { unreadable: true, restarts: 0, changed: 0 }
  const rendererEvents: BrowserShellWorkOSAuthSession[] = []
  let handlers: WorkOSAuthIpcHandlers | undefined
  let recovered: (() => void) | undefined
  const window = {
    id: 1,
    isDestroyed: () => false,
    isMinimized: () => false,
    isVisible: () => true,
    isFocused: () => true,
    focus: () => {},
    webContents: {
      isDestroyed: () => false,
      getURL: () => 'about:blank',
      send: (name: string, session: BrowserShellWorkOSAuthSession) => {
        assert.equal(name, WORKOS_AUTH_CHANGED_EVENT)
        rendererEvents.push(session)
      },
    },
  }
  const dependencies: Record<string, unknown> = {
    electron: {
      app: { isPackaged: true },
      BrowserWindow: { getAllWindows: () => [window], getFocusedWindow: () => window },
      shell: {},
    },
    '@shared/workos-auth/contracts': { WORKOS_AUTH_CHANGED_EVENT },
    './auth': {
      getSession: async () => state.unreadable
        ? { authenticated: false, user: null, expiresAt: null, sessionId: null, savedSignInUnreadable: true }
        : SIGNED_IN,
      isWorkOSAuthConfigured: () => true,
      isWorkOSAuthSavedSignInUnreadable: () => state.unreadable,
      setWorkOSAuthStoreReadRecoveredListener: (listener: () => void) => { recovered = listener },
    },
    './debug': {
      getWorkOSAuthDebugContext: () => ({}),
      runWithWorkOSAuthDebugContext: (_context: unknown, run: () => unknown) => run(),
      workOSAuthDebug: () => {},
    },
    './ipc-handlers': {
      registerWorkOSAuthIpcHandlers: (registered: WorkOSAuthIpcHandlers) => { handlers = registered },
    },
    './scoped-vm-session': { resolveActiveScopedVmClaims: () => null },
  }
  runInNewContext(code, {
    module, exports: module.exports, process: { env: {}, platform: 'darwin' }, URL,
    require: (name: string) => name in dependencies ? dependencies[name] : require(name),
  })
  module.exports.registerWorkOSAuthIpcHandlers({
    onChanged: () => { state.changed += 1 },
    restartApp: () => { state.restarts += 1 },
  })
  assert.ok(handlers, 'IPC handlers were registered')
  assert.ok(recovered, 'the store recovery listener was registered')
  return { handlers, recovered, rendererEvents, state }
}

test('the restart request is honored only while the saved sign-in is unreadable', () => {
  const { handlers, state } = createRecoveryHarness()

  assert.equal(handlers.restartToRecover(), true)
  assert.equal(state.restarts, 1)

  // Once the session is readable there is nothing a restart would recover,
  // so a page asking for one gets a refusal instead of a quit.
  state.unreadable = false
  assert.equal(handlers.restartToRecover(), false)
  assert.equal(state.restarts, 1)
})

test('a saved sign-in that becomes readable again is announced to every window', async () => {
  const { handlers, recovered, rendererEvents, state } = createRecoveryHarness()

  // What the sign-in screen saw first: not signed out, just unreadable.
  assert.equal((await handlers.getSession()).savedSignInUnreadable, true)
  assert.deepEqual(rendererEvents, [])

  state.unreadable = false
  recovered()
  await new Promise(setImmediate)

  assert.equal(rendererEvents.length, 1)
  assert.equal(rendererEvents[0].authenticated, true)
  assert.equal(rendererEvents[0].sessionId, 'session_recovered')
  assert.equal(rendererEvents[0].savedSignInUnreadable, undefined)
  assert.equal(state.changed, 1, 'main-side consumers refresh too')
})
