import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { resolvePromptHistoryNavigation } from '../../../packages/chat-ui/src/composer/promptHistoryNavigation.ts'

const repoRoot = join(__dirname, '../../..')

test('prompt history walks newest to oldest and then back to the scratch draft', () => {
  const newest = resolvePromptHistoryNavigation('ArrowUp', 3, null)
  assert.deepEqual(newest, { kind: 'entry', cursor: 2 })

  const older = resolvePromptHistoryNavigation('ArrowUp', 3, newest.cursor)
  assert.deepEqual(older, { kind: 'entry', cursor: 1 })

  const newer = resolvePromptHistoryNavigation('ArrowDown', 3, older.cursor)
  assert.deepEqual(newer, { kind: 'entry', cursor: 2 })

  assert.deepEqual(
    resolvePromptHistoryNavigation('ArrowDown', 3, newer.cursor),
    { kind: 'scratch', cursor: null },
  )
})

test('prompt history clamps at the oldest entry and ignores ArrowDown before navigation starts', () => {
  assert.deepEqual(
    resolvePromptHistoryNavigation('ArrowUp', 2, 0),
    { kind: 'entry', cursor: 0 },
  )
  assert.deepEqual(
    resolvePromptHistoryNavigation('ArrowDown', 2, null),
    { kind: 'none', cursor: null },
  )
  assert.deepEqual(
    resolvePromptHistoryNavigation('ArrowUp', 0, null),
    { kind: 'none', cursor: null },
  )
})

test('the shared composer prioritizes queued edits and both surfaces provide scoped history', () => {
  const inputSource = readFileSync(
    join(repoRoot, 'packages/chat-ui/src/composer/ChatInput.tsx'),
    'utf8',
  )
  const coreSource = readFileSync(
    join(repoRoot, 'radius/src/renderer/features/chat/components/chat-surface.tsx'),
    'utf8',
  )
  const pageSurfaceSource = ['use-chat-composer.tsx', 'host-queue-feature.ts', 'use-chat-queue.ts']
    .map(file => readFileSync(join(repoRoot, 'radius/src/renderer/internal-pages/chat', file), 'utf8'))
    .join('\n')

  const queuedEditIndex = inputSource.indexOf('const lastQueuedMessage =')
  const historyNavigationIndex = inputSource.indexOf('const navigation = resolvePromptHistoryNavigation(')
  assert.ok(queuedEditIndex > 0)
  assert.ok(historyNavigationIndex > queuedEditIndex)
  assert.match(inputSource, /const queuedMessageEditActiveRef = React\.useRef\(false\)/)
  assert.match(inputSource, /editor\.view\.endOfTextblock\(key === 'ArrowUp' \? 'up' : 'down'\)/)
  assert.match(inputSource, /if \(!isPromptHistoryCaretBoundary\(editorRef\.current, event\.key\)\) return false/)
  assert.match(inputSource, /if \(queuedMessageEditActiveRef\.current\) \{[\s\S]*return true/)
  assert.match(inputSource, /if \(!event\.repeat\) beginQueuedMessageEdit\(lastQueuedMessage\.id\)/)

  assert.match(coreSource, /promptHistory=\{controller\.promptHistory\}/)
  assert.match(pageSurfaceSource, /scopeKey: `chat-page:\$\{resolvedChatId \?\? 'new-chat'\}`/)
  assert.match(pageSurfaceSource, /const queued = hostQueuedMessages\?\.\[hostQueuedMessages\.length - 1\]/)
  assert.match(pageSurfaceSource, /const queued = queuedMessages\[queuedMessages\.length - 1\]/)
  assert.match(pageSurfaceSource, /const nextDraft = \[queued\.inputText, draft\]/)
  assert.match(pageSurfaceSource, /focusPageEditor\(editor, 'end'\)/)
})
