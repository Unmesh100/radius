import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isAgentTabStartPageUrl,
  isAllowedAgentTabTargetUrl,
  normalizeAgentTabOpenUrl,
} from '../../src/main/features/browser-harness/agent-tabs/agent-tab-target-policy.ts'

test('agent tab target policy allows web pages and blank start pages only', () => {
  for (const url of [
    'https://example.com/page',
    'http://localhost:3000/',
    'radius://chat/',
    'radius://newtab/',
    'radius://newtab/?projectAttached=1',
    'about:blank',
  ]) {
    assert.equal(isAllowedAgentTabTargetUrl(url), true, url)
  }
  for (const url of [
    'file:///etc/passwd',
    'chrome://password-manager/passwords',
    'chrome://history',
    'chrome-extension://abcdefghijklmnopabcdefghijklmnop/pages/terminal/index.html',
    'radius://files/',
    'radius://terminal/',
    'radius://project-settings/',
    'radius://chat/?id=conversation-1',
    'radius://newtab/?id=conversation-1',
    'chrome://newtab/?id=conversation-1',
    'chrome-extension://ipfpagldkkhnhogkiickbhfhealnoimd/pages/chat/index.html?id=conversation-1',
    'data:text/html,hi',
    'javascript:alert(1)',
    'blob:https://example.com/id',
    'view-source:https://example.com/',
    '',
  ]) {
    assert.equal(isAllowedAgentTabTargetUrl(url), false, url)
  }
})

test('agent tab start page detection distinguishes blank/newtab from web pages', () => {
  assert.equal(isAgentTabStartPageUrl('radius://chat/'), true)
  assert.equal(isAgentTabStartPageUrl('radius://newtab/?projectAttached=1'), true)
  assert.equal(isAgentTabStartPageUrl('about:blank'), true)
  assert.equal(isAgentTabStartPageUrl('https://example.com/'), false)
  assert.equal(isAgentTabStartPageUrl('radius://chat/?id=conversation-1'), false)
})

test('agent tab open URL normalization only accepts web or start pages and resolves aliases', () => {
  assert.equal(normalizeAgentTabOpenUrl('  https://example.com/a?b=1  '), 'https://example.com/a?b=1')
  assert.equal(normalizeAgentTabOpenUrl('radius://newtab/'), 'radius://chat/')
  assert.equal(normalizeAgentTabOpenUrl('radius://newtab/?projectAttached=1'), 'radius://chat/?projectAttached=1')
  for (const url of [
    'file:///etc/passwd',
    'chrome://settings/passwords',
    'radius://files/',
    'radius://chat/?id=conversation-1',
    'radius://newtab/?id=conversation-1',
    'javascript:alert(1)',
    'not a url',
  ]) {
    assert.throws(() => normalizeAgentTabOpenUrl(url), /only open http\(s\) URLs or the start page|valid http\(s\) URL/, url)
  }
})
