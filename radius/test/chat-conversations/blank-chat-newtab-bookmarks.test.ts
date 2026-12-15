import { readChatPageSource } from '../helpers/chat-page-source.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

const repoRoot = resolve(import.meta.dirname, '../..')

function readRadiusSource(path: string): string {
  return readFileSync(resolve(repoRoot, path), 'utf8')
}

test('blank chat newtabs stay idle until the user submits', () => {
  const bridgeSource = readRadiusSource('src/renderer/features/tabs/hooks/chat-command-bridge.ts')
  const chatPageSource = readChatPageSource('use-chat-submission.ts', 'use-chat-composer.tsx')
  const topBarSource = readRadiusSource('src/renderer/features/shell/components/browser-top-bar.tsx')

  assert.match(
    bridgeSource,
    /if \(!effectiveChatId\) \{[\s\S]*sendChatSnapshot\(null, true, DEFAULT_CHAT_CHROME_TITLE,[\s\S]*startContext\)[\s\S]*return/,
    'blank chat pages should publish an idle snapshot instead of creating a conversation on ready',
  )
  assert.doesNotMatch(
    bridgeSource,
    /ready-newtab-open-chat-current-tab/,
    'blank chat pages must not be promoted to conversation chats just because the page became ready',
  )
  assert.doesNotMatch(
    bridgeSource,
    /void openChatInCurrentTab\(\{[\s\S]*transitionInPlace: true/,
    'ready handling must not navigate the tab in place unless the user actually starts a chat',
  )

  assert.match(
    chatPageSource,
    /if \(!resolvedChatId \|\| firstChatSubmit\.pendingClientMessageId\) \{[\s\S]*firstChatSubmit\.submit\([\s\S]*payload => post\('newtab:start-chat', payload\)/,
    'the blank chat surface should create a conversation only when the user sends',
  )
  assert.match(
    chatPageSource,
    /sendDisabled: isStartSubmitPending \|\| isStartingChat \|\| isWorktreeUnavailable,/,
  )
  assert.doesNotMatch(chatPageSource, /sendDisabled: [^\n]*!resolvedChatId/)

  assert.match(topBarSource, /const bookmarksBarItems = bookmarkBarItems \?\? \[\]/)
  assert.match(topBarSource, /const showBookmarksBar = !isPagePopupChrome && bookmarksBarItems\.length > 0/)
  assert.doesNotMatch(topBarSource, /typeof bookmarkBarItems !== 'undefined'/)
})
