import { readChatPageSource } from '../helpers/chat-page-source.ts'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import type { ChatMessage } from '@inspector/contracts'
import { buildUserMessageEntryRecords } from '../../src/renderer/features/chat/components/chat-surface.helpers'

const repoRoot = join(import.meta.dirname, '../../..')

test('Radius connects both streaming actions and the configured Enter preference to the composer', async () => {
  const [typesSource, inputSource, queuedPanelSource, pageAttachmentSource] = await Promise.all([
    readFile(join(repoRoot, 'packages/chat-ui/src/composer/composerTypes.ts'), 'utf8'),
    readFile(join(repoRoot, 'packages/chat-ui/src/composer/ChatInput.tsx'), 'utf8'),
    readFile(join(repoRoot, 'packages/chat-ui/src/composer/QueuedMessagesPanel.tsx'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/renderer/features/chat/input/browser-shell-page-attachment.tsx'), 'utf8'),
  ])

  assert.match(typesSource, /export type ChatInputQueueFeature/)
  assert.match(typesSource, /export type ChatInputPromptHistoryFeature/)
  assert.doesNotMatch(typesSource, /imageCount\?: number/)
  assert.match(typesSource, /countsForSubmit\?: boolean/)
  assert.match(inputSource, /function attachmentCountsForSubmit\(item: ChatInputAttachmentItem\)/)
  assert.match(inputSource, /return item\.countsForSubmit !== false/)
  assert.match(inputSource, /const hasSubmitAttachments = attachmentItems\.some\(attachmentCountsForSubmit\)/)
  assert.match(inputSource, /const canSend = value\.trim\(\)\.length > 0 \|\| hasSubmitAttachments/)
  assert.match(pageAttachmentSource, /countsForSubmit: false/)
  assert.match(typesSource, /onQueueWithContent\?: \(content: ChatInputEditorContent\) => void/)
  assert.match(typesSource, /onSteerWithContent\?: \(content: ChatInputEditorContent\) => void/)
  assert.match(inputSource, /QueuedMessagesPanel/)
  assert.doesNotMatch(inputSource, /message\.imageCount/)
  assert.match(queuedPanelSource, /data-chat-queued-message/)
  assert.match(queuedPanelSource, /mx-auto w-\[calc\(100%-24px\)\] max-w-\[752px\]/)
  assert.match(queuedPanelSource, /className="relative shrink-0 pr-0\.5"/)
  assert.match(queuedPanelSource, /const \[openMenuId, setOpenMenuId\]/)
  assert.match(queuedPanelSource, /data-chat-queued-message-menu-content/)
  assert.match(queuedPanelSource, /data-chat-queued-message-edit/)
  assert.match(queuedPanelSource, /const lastQueuedMessageId = messages\[messages\.length - 1\]\?\.id/)
  assert.match(queuedPanelSource, /disabled=\{!queueFeature\?\.onEdit \|\| message\.id !== lastQueuedMessageId\}/)
  assert.match(queuedPanelSource, /if \(message\.id !== lastQueuedMessageId\) return/)
  assert.match(queuedPanelSource, /queueFeature\?\.onEdit\?\.\(message\.id\)/)
  // ChatInput.test.tsx drives the keys for both preferences and platforms.
  // Check the page supplies the user setting and connects both actions.
  const composer = readChatPageSource('use-chat-composer.tsx')
  assert.match(composer, /enterDuringTurn: newtabGlobalSnapshot\.enterDuringTurn/)
  assert.match(composer, /onQueueWithContent:[\s\S]*?void queueContent\(content\)/)
  assert.match(composer, /onSteerWithContent:[\s\S]*?void steerContent\(content\)/)
  assert.match(queuedPanelSource, /Edit message/)
  assert.match(queuedPanelSource, /queueFeature\?\.onTurnOffQueueing\?\.\(\)/)
})

test('the confirmed queue steer stays anchored to its stamped turn when a later turn starts', () => {
  const initial: ChatMessage = {
    id: 'u', role: 'user', parts: [{ type: 'text', text: 'Initial' }],
    metadata: { activeTurnIndex: 4 },
  }
  const later: ChatMessage = {
    id: 'v', role: 'user', parts: [{ type: 'text', text: 'Later' }],
    metadata: { activeTurnIndex: 6 },
  }
  const steer: ChatMessage = {
    id: 's', role: 'user', parts: [{ type: 'text', text: 'Adjust' }],
    metadata: { delivery: 'steer', turnId: 'turn-4', clientMessageId: 'queue-steer-s' },
  }
  const runs = [4, 6].map(turnIndex => ({
    key: String(turnIndex), runId: String(turnIndex), turnId: 'turn-' + turnIndex, turnIndex, items: [],
  }))
  const records = buildUserMessageEntryRecords([initial, later, steer, { ...steer, id: 'echo' }], [], runs)
  assert.deepEqual(records.map(({ entry }) => [entry.turnIndex, entry.text, entry.delivery]), [
    [4, 'Initial', undefined], [6, 'Later', undefined], [4, 'Adjust', 'steer'],
  ])
})

test('Radius composer prepares queued payloads once and drains them after the active turn', async () => {
  const [helpersSource, bridgeSource, streamingServiceSource, internalPageSource] = await Promise.all([
    readFile(join(repoRoot, 'radius/src/renderer/features/chat/components/chat-surface.helpers.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/renderer/features/tabs/hooks/chat-command-bridge.ts'), 'utf8'),
    readFile(join(repoRoot, 'packages/chat-core/src/StreamingSessionService.ts'), 'utf8'),
    readChatPageSource(
      'chat-editor-content.ts', 'use-chat-composer-state.ts', 'use-chat-session.ts',
      'use-chat-history.ts', 'use-chat-submission.ts', 'use-chat-queue.ts',
      'use-chat-composer.tsx',
    ),
  ])

  assert.match(helpersSource, /export function canSteerActiveAgentRuns/)
  assert.match(helpersSource, /const ACTIVE_TOOL_STATUSES = new Set<ToolItem\['status'\]>/)
  assert.match(helpersSource, /return !latestTurnRuns\.some\(\(run\) => run\.items\.some\(isFinalAssistantItem\)\)/)
  assert.match(internalPageSource, /function editorHtmlFromContent/)
  assert.match(internalPageSource, /function joinEditorHtmlFragments/)
  assert.match(internalPageSource, /materializeImageAttachmentsForSend\(attachments\.attachments\)/)
  assert.match(internalPageSource, /pageReferencesFromTabAttachments\(tabAttachments\)/)
  assert.match(internalPageSource, /const restoredHtml = joinEditorHtmlFragments\(/)
  assert.match(internalPageSource, /restoreAttachments\(queued\.imageAttachments\)/)
  assert.match(internalPageSource, /setContent\?\.\(restoredHtml \|\| nextDraft/)
  assert.match(internalPageSource, /queue: queueFeature/)
  assert.match(internalPageSource, /const drainingQueuedMessageRef = React\.useRef<string \| null>\(null\)/)
  assert.match(internalPageSource, /drainingQueuedMessageRef\.current = null[\s\S]*setQueuedMessages\(queuedMessagesFromPersisted/)
  const historySource = await readFile(join(repoRoot, 'radius/src/renderer/internal-pages/chat/historical-agent-runs.ts'), 'utf8')
  assert.match(historySource, /if \(message\.metadata\?\.delivery === 'steer'\) \{[\s\S]*?return\s*\}\s*const stampedIndex = message\.metadata\?\.activeTurnIndex/)
  assert.match(internalPageSource, /const canSteerActiveTurn = isStreaming && canSteerActiveAgentRuns\(surfaceAgentRuns, snapshot\?\.session\?\.activeTurnId \?\? null\)/)
  assert.match(internalPageSource, /const submitContent = React\.useCallback\(async \([\s\S]*\): Promise<boolean> =>/)
  assert.match(internalPageSource, /if \(isStreaming && !canSteerActiveTurn\) \{[\s\S]*await queueContent\(content\)[\s\S]*return/)
  assert.match(internalPageSource, /const restoreQueuedMessageAfterFailedDrain = React\.useCallback\(\(message: QueuedComposerMessage\) => \{[\s\S]*current\.some\(\(queuedMessage\) => queuedMessage\.id === message\.id\)[\s\S]*return \[message, \.\.\.current\]/)
  assert.match(internalPageSource, /void submitContent\([\s\S]*\.then\(\(sent\) => \{[\s\S]*if \(sent\) return[\s\S]*restoreQueuedMessageAfterFailedDrain\(next\)/)
  assert.match(internalPageSource, /quoteAttachments: next\.quoteAttachments,[\s\S]*includeComposerAttachments: false/)
  assert.match(internalPageSource, /prepareChatMessage\(\s+queued\.inputText, queued\.imageAttachments, queued\.quoteAttachments/)
  assert.match(internalPageSource, /\.catch\(\(\) => \{[\s\S]*restoreQueuedMessageAfterFailedDrain\(next\)/)
  assert.match(internalPageSource, /if \(isStreaming && !canSteerActiveTurn\) \{[\s\S]*return\s*\}[\s\S]*setQueuedMessages\(\(current\) => current\.filter/)
  // Optimistic steer bubble: steerContent enqueues a pending message flagged as
  // a steer anchored to the active run, so the bubble shows immediately instead
  // of flashing in after the host round-trip.
  assert.match(internalPageSource, /setPendingUserMessages\(\(current\) => \[[\s\S]*delivery: 'steer'/)
  assert.match(internalPageSource, /const isStreaming = isStartingChat \|\| surfaceTurns\.isStreaming \|\| snapshot\?\.session\?\.isStreaming === true/)
  assert.match(bridgeSource, /markActiveTurnStopped\(scopeId, sessionId\)[\s\S]*BrowserShellStreamingSessionService\.stop\(scopeId, sessionId\)/)
  assert.match(bridgeSource, /window\.browserShell\.chatTurnSteer\(/)
  assert.match(streamingServiceSource, /case 'append-message': \{[\s\S]*appendChunk\.message\.role === 'user'[\s\S]*assistantMessage = null/)
})
