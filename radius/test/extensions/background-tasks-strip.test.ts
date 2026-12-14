import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const transcriptPath = new URL('../../../packages/chat-ui/src/shells/ChatScrollableTranscript.tsx', import.meta.url)
const hostApiPath = new URL('../../src/renderer/features/radius-core-surfaces/host-api-dispatch.ts', import.meta.url)
const internalSurfacePath = new URL('../../src/renderer/internal-pages/chat/chat-host-api.ts', import.meta.url)
const claudeSessionManagerPath = new URL('../../src/main/lib/claude-code/session-manager.ts', import.meta.url)

test('background task liveness comes from the Claude registry, not transcript history', async () => {
  const [transcript, hostApi, internalSurface, claudeSessionManager] = await Promise.all([
    readFile(transcriptPath, 'utf8'),
    readFile(hostApiPath, 'utf8'),
    readFile(internalSurfacePath, 'utf8'),
    readFile(claudeSessionManagerPath, 'utf8'),
  ])

  assert.doesNotMatch(transcript, /collectRunningBackgroundTasks|BackgroundTasksStrip/)
  assert.match(hostApi, /chatBackgroundTasksGet/)
  assert.match(hostApi, /onChatBackgroundTasksChanged/)
  assert.match(internalSurface, /getBackgroundTasks/)
  assert.match(internalSurface, /onBackgroundTasksChanged/)
  assert.match(claudeSessionManager, /provider: 'claude-code'/)
  assert.doesNotMatch(claudeSessionManager, /codex/i)
})
