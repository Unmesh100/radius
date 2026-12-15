import { readChatPageSource } from '../helpers/chat-page-source.ts'
import assert from 'node:assert/strict'
import test from 'node:test'


// Regression: the internal chat page used to hand the transcript
// `isStreaming={visible ? isStreaming : false}`. With the transcript kept
// mounted while the native tab is hidden, that flip turned the live turn's
// Working block into a collapsed Worked disclosure and re-parented the
// in-progress final text; switching back flipped it again, so the drawer
// re-animated open and rows re-entered on every tab return.
test('chat page passes the real streaming state to the transcript regardless of tab visibility', async () => {
  const pageSource = readChatPageSource('use-chat-history.ts', 'use-chat-transcript.tsx')
  assert.doesNotMatch(
    pageSource,
    /isInternalChatPageVisible\s*\?\s*isStreaming\s*:\s*false/,
    'transcript isStreaming must not be forced off for hidden tabs',
  )
  assert.match(pageSource, /const transcriptIsStreaming = isStreaming\b/)
  assert.match(pageSource, /isStreaming=\{transcriptIsStreaming\}/)

  const awaitingIndex = pageSource.indexOf('isAwaitingAgentEvent={')
  assert.ok(awaitingIndex >= 0)
  const awaitingExpression = pageSource.slice(awaitingIndex, pageSource.indexOf('}', awaitingIndex + 200) + 1)
  assert.doesNotMatch(
    awaitingExpression,
    /isInternalChatPageVisible/,
    'awaiting-agent-event indicator must not toggle with tab visibility',
  )
})
