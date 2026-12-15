import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const servicePath = new URL('../../src/main/lib/chat/chat-turn-service.ts', import.meta.url)

// Viewport projections are reduced in Electron's main process. The IPC path
// already streams one SQLite row at a time and yields between bounded batches
// so a 45 MB turn cannot monopolize the main thread. The turn-completion path
// must honor the same budget: it holds the full in-memory event array and the
// largest observed turn takes about half a second to reduce synchronously.

test('turn completion does not reduce the whole event array synchronously on main', async () => {
  const source = await readFile(servicePath, 'utf8')
  const completionBlock = source.slice(
    source.indexOf('persistChatTurnCompletedHistory(active.request, events, endPayload)'),
    source.indexOf('this.finishTurnTelemetry(active, status, endPayload.message, completedAt)'),
  )
  assert.ok(completionBlock.length > 0, 'located the turn-completion block')
  assert.doesNotMatch(
    completionBlock,
    /projectChatTurnForViewport\(/,
    'the completion path uses the synchronous whole-array projector inside one setImmediate; it must apply bounded batches with yields (ChatTurnViewportProjector.applyBatch) like the IPC path',
  )
})

test('replacement-cancelled turns precompute their final viewport projection', async () => {
  const source = await readFile(servicePath, 'utf8')
  const replacementBlock = source.slice(
    source.indexOf('private cancelActiveTurnForReplacement('),
    source.indexOf('private appendCanonicalEventInputs('),
  )
  assert.ok(replacementBlock.length > 0, 'located the replacement-cancellation block')
  assert.match(
    replacementBlock,
    /this\.hydration\.precomputeViewportProjection\(/,
    'replacement cancellation must prepare the collapsed Worked geometry instead of waiting for a later viewport request',
  )
})
