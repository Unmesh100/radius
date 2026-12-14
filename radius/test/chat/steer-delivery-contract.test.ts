import { readChatPageSource } from '../helpers/chat-page-source.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const repoRoot = join(import.meta.dirname, '../../..')

/**
 * Steer delivery contract: a user message submitted against a running turn is
 * either accepted into that turn by the harness or re-delivered as the next
 * turn — never silently dropped. The contract is layered:
 *
 *  1. Harnesses (turn.steer) resolve only on real acceptance and throw
 *     otherwise — no fake success, no apology notices, no silent returns.
 *  2. ChatTurnService collapses every not-delivered shape (no steer hook,
 *     thrown steer, missing runtime) into one honest `steer-not-delivered`
 *     result, and only emits the "Steered conversation" marker after the
 *     harness accepted the message.
 *  3. Renderer policy points recover: the composer queues the message for the
 *     next turn, the command bridge re-sends it, and the transport only
 *     appends the steer bubble once the backend accepted delivery.
 *
 * Every hop below must stay wired or some provider regresses to dropping
 * user input (Codex end-of-turn races, Cursor no-steer, Claude Code lost
 * sessions all hit this path).
 */

test('turn.steer contract is documented and enforced at the extension layer', async () => {
  const [typesSource, workerSource] = await Promise.all([
    readFile(join(repoRoot, 'radius/src/main/lib/agent-runtime/extensions/types.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/main/lib/agent-runtime/extensions/agent-harness-worker.ts'), 'utf8'),
  ])

  // The contract lives on the extension surface so future harness authors
  // implement steer honestly.
  assert.match(typesSource, /resolve only once the harness has actually[\s*]+accepted[\s*]+the[\s*]+message/)
  assert.match(typesSource, /throw when it cannot/)
  assert.match(typesSource, /steer\?\(input: RuntimeAgentTurnSteerInput\)/)

  // External-process harnesses: a plugin without a steer hook must reject the
  // RPC (resolving would report the message as delivered and lose it).
  assert.match(workerSource, /if \(!extension\.turn\.steer\) \{\s*throw new Error\('Harness does not support steering the active turn\.'\)/)
})

test('every bundled harness steers honestly instead of dropping the message', async () => {
  const [codexSource, cursorSource, claudeSource, codexExtensionSource] = await Promise.all([
    readFile(join(repoRoot, 'radius/src/main/lib/codex/codex-bridge-runner.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/main/lib/cursor/cursor-agent-runner.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/main/lib/claude-code/session-manager.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/main/extensions/agent-harnesses/codex/index.ts'), 'utf8'),
  ])

  // Codex: no server-side queue — turn/steer only lands on the in-flight
  // turn, so a missed steer must reject (and the extension must await it so
  // the rejection reaches the service).
  assert.match(codexSource, /throw new Error\('No active Codex turn to steer\.'\)/)
  assert.match(codexSource, /throw new Error\(`Codex app-server rejected the steer: \$\{detail\}`\)/)
  assert.match(codexExtensionSource, /await steerCodexBridgeRun\(input\.requestId, input\.message, input\.images\)/)

  // Cursor: no steer API at all — must throw, not swallow the text behind a
  // "send a follow-up" notice.
  assert.match(cursorSource, /throw new Error\('Cursor Agent does not support steering an active run\.'\)/)
  assert.doesNotMatch(cursorSource, /Send a follow-up message after this run finishes/)

  // Claude Code: a steer with no live session must throw, not `return`.
  assert.match(claudeSource, /throw new Error\('No active Claude Code session to steer\.'\)/)
})

test('chat turn service collapses all steer failures into one honest result', async () => {
  const serviceSource = await readFile(
    join(repoRoot, 'radius/src/main/lib/chat/chat-turn-service.ts'),
    'utf8',
  )

  // One dispatch point decides steer delivery for every provider; a missing
  // steer hook and a thrown steer produce the same not-delivered shape.
  assert.match(serviceSource, /private async dispatchSteerToHarness\(/)
  assert.match(serviceSource, /does not support steering an active turn/)
  assert.match(serviceSource, /steer-not-delivered: \$\{failure\}/)

  // The "Steered conversation" marker only appears once the harness accepted
  // the message — a rejected steer must not leave a stray marker.
  const dispatchIndex = serviceSource.indexOf('await this.dispatchSteerToHarness(active,')
  const notDeliveredIndex = serviceSource.indexOf("error: `steer-not-delivered: ${failure}`", dispatchIndex)
  const markerIndex = serviceSource.indexOf("message: 'Steered conversation'", dispatchIndex)
  assert.ok(dispatchIndex > 0)
  assert.ok(notDeliveredIndex > dispatchIndex, 'failure result follows dispatch')
  assert.ok(markerIndex > notDeliveredIndex, 'marker is emitted only after the not-delivered exit')

  // Send-while-active routes through steer, but a steer that lost the
  // end-of-turn race falls through to a fresh turn so the send still lands.
  assert.match(serviceSource, /await this\.steerActiveTurnFromStartRequest\(existingActive, request\)/)
  assert.match(serviceSource, /steerResponse\.ok \|\| this\.activeByTurnId\.has\(existingActive\.turnId\)/)
  assert.match(serviceSource, /chat-turn-service:start-turn-steer-fallback/)
})

test('renderer policy points re-deliver a refused steer instead of dropping it', async () => {
  const [surfaceSource, bridgeSource] = await Promise.all([
    readChatPageSource('use-chat-queue.ts', 'host-queue-feature.ts', 'use-chat-submission.ts'),
    readFile(join(repoRoot, 'radius/src/renderer/features/tabs/hooks/chat-command-bridge.ts'), 'utf8'),
  ])

  // Composer: failed steer → queue, so the message drains as the next turn.
  assert.match(surfaceSource, /if \(isStreaming && !canSteerActiveTurn\) \{[\s\S]*?await queueContent\(content\)/)

  // The bridge is the sole steer delivery path. Persist a bubble only after acceptance.
  const dispatch = bridgeSource.indexOf('await window.browserShell.chatTurnSteer({')
  const rejected = bridgeSource.indexOf('if (!response?.ok)', dispatch)
  const inject = bridgeSource.indexOf('BrowserShellStreamingSessionService.injectUserMessage(', dispatch)
  assert.ok(dispatch > 0 && rejected > dispatch && inject > rejected)

  // Command bridge: an undeliverable steer returns to the host queue instead
  // of immediately re-entering startTurn and attempting the same steer again.
  assert.match(bridgeSource, /const fallBackToQueue = \(reason: string\): CommandOutcome => \{/)
  assert.match(bridgeSource, /fallBackToQueue\('no active turn to steer'\)/)
  assert.match(bridgeSource, /fallBackToQueue\(response\?\.error \?\? 'steer rejected'\)/)
  assert.match(bridgeSource, /enqueuePageChatMessage\(session\.context, \{/)
})

test('renderer retains explicit context and failed attachment steers in the queue', async () => {
  const [pageSource, bridgeSource] = await Promise.all([
    readChatPageSource('use-chat-queue.ts', 'host-queue-feature.ts', 'use-chat-submission.ts'),
    readFile(join(repoRoot, 'radius/src/renderer/features/tabs/hooks/chat-command-bridge.ts'), 'utf8'),
  ])

  assert.doesNotMatch(pageSource, /\(!trimmed && quoteAttachments\.length === 0\) \|\| !resolvedChatId/)
  assert.match(pageSource, /chatSteerBlockReason\(\{[\s\S]*?attachments: liveAttachments,[\s\S]*?enqueueContent\(content, mentionContexts, liveAttachments\)/)
  assert.match(pageSource, /type: 'queue-steer',[\s\S]*?queuedMessageId: id/)
  assert.match(bridgeSource, /const blockReason = chatSteerBlockReason\(queued\.prepared\.body\)/)
  assert.match(bridgeSource, /browserShellQueuedMessagesStore\.requeueFront\(\{ \.\.\.fallbackQueuedMessage,/)
  assert.match(bridgeSource, /browserShellQueuedMessagesStore\.beginSteerReservation\([\s\S]*?browserShellQueuedMessagesStore\.remove\([\s\S]*?return handleSteerCommand\(/)
  assert.match(bridgeSource, /const settleQueueSteerReservation = \(\): void => \{[\s\S]*?browserShellQueuedMessagesStore\.endSteerReservation\([\s\S]*?browserShellQueuedMessagesStore\.requestDrain\(/)
})
