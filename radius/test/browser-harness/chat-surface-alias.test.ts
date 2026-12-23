import assert from 'node:assert/strict'
import test from 'node:test'

import { isChatSurfaceUrl } from '../../src/main/features/browser-harness/session/chat-surface-url.ts'
import { classifyBrowserRunCommand } from '../../src/main/features/browser-harness/user-runtime/security/command-guard.ts'
import { buildRadiusCoreChatPageUrl } from '../../src/shared/chat/chat-url.ts'

test('chat surface detection resolves radius and chrome newtab aliases with conversation ids', () => {
  for (const url of [
    'radius://chat/?id=conversation-1',
    'radius://newtab/?id=conversation-1',
    'radius://newtab/?projectAttached=1&id=conversation-1',
    'chrome://newtab/?id=conversation-1',
    'chrome://newtab/?projectAttached=1&id=conversation-1',
    '  radius://newtab/?id=conversation-1  ',
    buildRadiusCoreChatPageUrl('conversation-1'),
  ]) {
    assert.equal(isChatSurfaceUrl(url), true, url)
  }
  for (const url of [
    'radius://chat/',
    'radius://newtab/',
    'radius://newtab/?projectAttached=1',
    'chrome://newtab/',
    'https://example.com/?id=conversation-1',
    '',
    undefined,
  ]) {
    assert.equal(isChatSurfaceUrl(url), false, String(url))
  }
})

test('command guard rejects chat aliases as navigation targets and action origins', () => {
  for (const url of [
    'radius://newtab/?id=conversation-1',
    'chrome://newtab/?id=conversation-1',
  ]) {
    assert.equal(classifyBrowserRunCommand({ kind: 'targetUrl', action: 'tab.goto', url }).allowed, false, url)
    assert.equal(classifyBrowserRunCommand({ kind: 'currentTab', action: 'click', currentUrl: url }).allowed, false, url)
  }
})
