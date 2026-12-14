import { toChatPageCommand } from '../../src/renderer/features/tabs/hooks/chat-page-command.ts'
import { readChatPageSource } from '../helpers/chat-page-source.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

// Runtime card behavior is covered by chat-ui's PermissionApproval tests.
// The internal chat page owns the permission card for every chat surface.
const radiusRoot = resolve(import.meta.dirname, '../..')
function readSource(path: string): string { return readFileSync(path, 'utf8') }

test('chat page anchors every permission type in the composer and keys it by request', () => {
  const source = readChatPageSource('main.tsx', 'use-chat-composer.tsx')
  assert.match(source, /permissionBanner: null/)
  assert.match(source, /questionContent[=:][\s\S]{0,500}pendingPermissionSurface\.pendingPermissionItem\?\.permissionRequest\s*\n\s*\? <PermissionApprovalCard key=\{pendingPermissionSurface\.pendingPermissionItem\.permissionRequest\.permissionId\}/)
})

test('an active chat page with a pending question or plan action requests native guest focus', () => {
  const contractSource = readSource(
    resolve(radiusRoot, 'src/shared/internal-pages/contracts/chat.ts'),
  )
  const pageSource = readChatPageSource('use-chat-history.ts', 'use-chat-recovery.ts')
  const bridgeSource = readSource(
    resolve(radiusRoot, 'src/renderer/features/tabs/hooks/chat-command-bridge.ts'),
  )
  const runtimeSource = readSource(
    resolve(radiusRoot, 'src/renderer/features/tabs/hooks/use-contentview-runtime.ts'),
  )

  assert.match(contractSource, /type: 'focus-chat-action'/)
  assert.match(pageSource, /hostVisibilityState\?\.active !== true/)
  assert.match(pageSource, /type: 'focus-chat-action'/)
  assert.match(pageSource, /actionKind: 'question'/)
  assert.match(pageSource, /actionKind: 'plan'/)
  for (const actionKind of ['question', 'plan']) {
    const command = { type: 'focus-chat-action', browserTabId: 7, actionKind, actionId: 'id' }
    assert.deepEqual(toChatPageCommand(command), command)
    assert.equal(toChatPageCommand({ ...command, browserTabId: '7' }), null)
    assert.equal(toChatPageCommand({ ...command, actionId: '  ' }), null)
  }
  assert.match(bridgeSource, /bridgeTabId !== command\.browserTabId/)
  assert.match(bridgeSource, /focusContentViewGuestForTab\(command\.browserTabId\)/)
  assert.match(bridgeSource, /\[50, 150\]/)
  assert.match(
    runtimeSource,
    /focusContentViewGuestForTab\(\s*activeContentViewRegistry\.getActive\(\),\s*snapshot\.activeTabId,\s*tabId,\s*snapshot\.getWebContentsById\(tabId\),/s,
  )
})
