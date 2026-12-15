import { harness } from '../chat-input/image-limit-page-fixture.ts'
import { readChatPageSource } from '../helpers/chat-page-source.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const repoRoot = join(import.meta.dirname, '../../..')

// Internal chat pages enqueue on the host bridge. The host can keep
// draining a conversation while its page is unmounted. Older hosts without
// a queue projection still use the page-local fallback.
test('one store, one drain loop, for every conversation and surface', async () => {
  const storeSource = await readFile(
    join(repoRoot, 'radius/src/renderer/features/chat/host/browser-shell-queued-messages-store.ts'),
    'utf8',
  )

  // Keyed per conversation; entries carry the identities a headless send needs
  // and the prepared message.
  assert.match(storeSource, /return `\$\{scopeId\}:\$\{conversationId\}`/)
  assert.match(storeSource, /scopeId: string\s*\n\s*sessionId: string\s*\n\s*conversationId: string/)
  assert.match(storeSource, /prepared: PreparedChatSend/)
  assert.match(storeSource, /chatContext: BrowserShellChatContextPayload/)
  assert.match(storeSource, /quoteAttachments: BrowserShellChatQuoteAttachment\[\]/)

  assert.match(storeSource, /private maybeDrain\(key: string\): void/)
  assert.match(storeSource, /beginDrain\(scopeId: string, conversationId: string\): boolean/)
  assert.match(storeSource, /private readonly steerReservations = new Set<string>\(\)/)
  assert.match(storeSource, /beginSteerReservation\(scopeId: string, conversationId: string\): boolean/)
  assert.match(storeSource, /if \(this\.steerReservations\.has\(key\)\) return/)
  const steerReservationSource = storeSource.slice(
    storeSource.indexOf('beginSteerReservation('),
    storeSource.indexOf('endSteerReservation('),
  )
  assert.doesNotMatch(steerReservationSource, /this\.draining/)

  // Wakes on streaming-session state changes, drains fresh enqueues onto an
  // idle session immediately, and sends through the session service directly.
  assert.match(storeSource, /BrowserShellStreamingSessionService\.subscribe\(scopeId, sessionId/)
  assert.match(storeSource, /BrowserShellStreamingSessionService\.sendMessage\(/)
  assert.match(storeSource, /bodyWithChatContext\(entry\.prepared\.body, entry\.chatContext\)/)
  assert.match(storeSource, /this\.ensureSessionWatcher\(queued\)\s*[\s\S]*?this\.maybeDrain\(key\)/)
})

test('backgrounded chat-page tabs keep a live command bridge with own-tab resolution', async () => {
  const [adapterSource, registrySource, bridgeSource] = await Promise.all([
    readFile(join(repoRoot, 'radius/src/renderer/features/tabs/runtime/renderer-chat-internal-page-runtime-service.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/renderer/features/tabs/runtime/renderer-chat-internal-page-bridge-service.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/renderer/features/tabs/hooks/chat-command-bridge.ts'), 'utf8'),
  ])

  // Queue commands ride chat:command. The bridge used to exist only for the
  // ACTIVE tab's webContents, so every command a backgrounded chat page posted
  // was silently dropped. Bridges must exist for every chat-hosting tab.
  assert.match(registrySource, /!isChatPageUrl\(webContentsUrl\) && !isChatPageUrl\(tab\.url\)/)
  assert.match(registrySource, /this\.runtime\.install\(/)
  // The auxiliary (native sidechat) surface binding was removed together with
  // renderer-native-sidechat-surface-service in 41fe041ac7. Each installed
  // bridge still resolves its own tab and its own surface binding.
  assert.match(registrySource, /this\.runtime\.install\(\s*desiredEntry\.webContents,\s*\(\) => this\.tabForEntry\(entry\),/)
  assert.match(registrySource, /\{ getSurfaceBinding: \(\) => entry\.surfaceBinding \}/)
  assert.match(adapterSource, /this\.dependencies\.bridge\.update/)
  assert.doesNotMatch(adapterSource, /new Map<number/)

  // Each bridge resolves ITS OWN tab, never the window's active tab.
  assert.match(bridgeSource, /getTab: \(\) => BrowserTab \| null/)
  assert.doesNotMatch(bridgeSource, /getActiveTab/)
})

test('chat page preserves quote attachments when queueing and editing a message', async () => {
  const surfaceSource = await readFile(
    join(repoRoot, 'radius/src/renderer/internal-pages/chat/use-chat-queue.ts'),
    'utf8',
  )

  assert.match(surfaceSource, /quoteAttachments: \[\.\.\.quoteAttachments\]/)
  assert.match(surfaceSource, /setQuoteAttachments\(\(current\) => \[\.\.\.current, \.\.\.queued\.quoteAttachments\]\)/)
  assert.doesNotMatch(surfaceSource, /browserShellQueuedMessagesStore\.beginDrain/)
})

test('chat pages queue through the bridge and render chips from the snapshot projection', async () => {
  const [bridgeSource, pageSource, contractsSource, handlingSource, storeSource] = await Promise.all([
    readFile(join(repoRoot, 'radius/src/renderer/features/tabs/hooks/chat-command-bridge.ts'), 'utf8'),
    readChatPageSource('use-chat-page-bridge.ts', 'use-chat-queue.ts', 'host-queue-feature.ts'),
    readFile(join(repoRoot, 'radius/src/shared/internal-pages/contracts/chat.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/shared/internal-pages/chat-command-handling.ts'), 'utf8'),
    readFile(
      join(repoRoot, 'radius/src/renderer/features/chat/host/browser-shell-queued-messages-store.ts'),
      'utf8',
    ),
  ])

  // Protocol: queue commands + host projection on the composer snapshot.
  assert.match(contractsSource, /type: 'queue'\s*\n\s*chatId: string/)
  assert.match(contractsSource, /type: 'queue-steer'; chatId: string; queuedMessageId: string/)
  assert.match(contractsSource, /type: 'queue-remove'; chatId: string; queuedMessageId: string/)
  assert.match(contractsSource, /type: 'queue-clear'; chatId: string/)
  assert.match(contractsSource, /queuedMessages\?: ChatPageQueuedMessageSnapshot\[\]/)
  assert.match(contractsSource, /imageAttachments: ChatAttachment\[\]/)
  assert.match(contractsSource, /quoteAttachments: BrowserShellChatQuoteAttachment\[\]/)
  assert.match(contractsSource, /type: 'queue'[\s\S]*?quoteAttachments\?: BrowserShellChatQuoteAttachment\[\]/)
  assert.match(handlingSource, /queue: true,\s*\n\s*'queue-steer': true,\s*\n\s*'queue-remove': true,\s*\n\s*'queue-clear': true,/)

  // Queue commands land in the host store with the
  // session context snapshot; the snapshot projects the queue back, and store
  // changes trigger a snapshot resend.
  assert.match(bridgeSource, /enqueuePageChatMessage\(session\.context, \{/)
  assert.match(bridgeSource, /quoteAttachments: command\.quoteAttachments/)
  assert.match(bridgeSource, /imageAttachments: queuedEditImageAttachments\(entry\)/)
  assert.match(
    bridgeSource,
    /function queuedEditImageAttachments\(entry: QueuedConversationMessage\): ChatAttachment\[\][\s\S]*?stripTransientAttachmentData\(attachments\)/,
  )
  assert.match(bridgeSource, /quoteAttachments: entry\.quoteAttachments/)
  assert.match(storeSource, /export function enqueuePageChatMessage/)
  assert.match(storeSource, /chatContext: context/)
  assert.match(bridgeSource, /queuedMessages: browserShellQueuedMessagesStore\s*\.getQueue\(context\.identity\.scopeId, selected\.conversation\.id\)/)
  assert.match(bridgeSource, /browserShellQueuedMessagesStore\.subscribe\(\(\) => \{\s*scheduleActiveTabSnapshotRefresh\(\)/)

  // Page: host-owned mode posts commands and renders projection chips. The
  // legacy local queue remains only as a defensive fallback for a missing
  // projection (page and host ship together, so no migration path exists).
  assert.match(pageSource, /const hostOwnsQueue = Array\.isArray\(hostQueuedMessages\)/)
  assert.match(pageSource, /type: 'queue',\s*\n\s*chatId: resolvedChatId/)
  assert.match(pageSource, /type: 'queue-steer',\s*\n\s*chatId: resolvedChatId/)
  assert.match(pageSource, /type: 'queue-remove', chatId: resolvedChatId, queuedMessageId: id/)
  assert.match(pageSource, /type: 'queue-clear', chatId: resolvedChatId/)
  assert.match(pageSource, /if \(hostOwnsQueue\) return/)
  assert.match(pageSource, /createHostQueueFeature\(\{[\s\S]*?restoreQueuedMessage,/)
  assert.match(pageSource, /type: 'queue-remove'.*\n\s+restoreQueuedMessage\(queued\)/)
  assert.match(pageSource, /attachments\.restoreAttachments\(queued\.imageAttachments\)/)
  assert.match(pageSource, /quoteAttachments: queued\.quoteAttachments/)
  assert.match(pageSource, /setQuoteAttachments\(\(current\) => \[\.\.\.current, \.\.\.queued\.quoteAttachments\]\)/)
  assert.match(bridgeSource, /chatSteerAttachments\(queued\.prepared\.body\)/)
  assert.match(bridgeSource, /browserShellQueuedMessagesStore\.requeueFront\(\{ \.\.\.fallbackQueuedMessage,/)

  // Queue-steer owns the queue's single-flight reservation until the harness
  // acknowledges delivery. If the active turn settles during that window,
  // the watcher cannot drain the following entry ahead of rejection recovery.
  const queueSteerIndex = bridgeSource.indexOf('const handleQueueSteerCommand =')
  const reservationIndex = bridgeSource.indexOf('browserShellQueuedMessagesStore.beginSteerReservation(', queueSteerIndex)
  const removalIndex = bridgeSource.indexOf('browserShellQueuedMessagesStore.remove(', reservationIndex)
  const steerIndex = bridgeSource.indexOf('return handleSteerCommand({', removalIndex)
  assert.ok(queueSteerIndex > 0)
  assert.ok(reservationIndex > queueSteerIndex, 'queue drain is reserved before queue-steer mutates the queue')
  assert.ok(removalIndex > reservationIndex, 'selected entry is removed only after the drain reservation')
  assert.ok(steerIndex > removalIndex, 'steer starts after the queue is safely reserved')
  const queueSteerSource = bridgeSource.slice(queueSteerIndex, bridgeSource.indexOf('const commandHandlers:', queueSteerIndex))
  assert.match(
    queueSteerSource,
    /return handleSteerCommand\(\{[\s\S]*?quoteAttachments: queued\.quoteAttachments,/,
  )
  assert.match(
    pageSource,
    /type: 'steer',\s*\n\s*chatId: resolvedChatId,[\s\S]*?quoteAttachments: queued\.quoteAttachments,/,
  )
  assert.match(bridgeSource, /const settleQueueSteerReservation = \(\): void => \{[\s\S]*?\.endSteerReservation\([\s\S]*?\.requestDrain\(/)
  assert.match(bridgeSource, /restoreFallbackQueuedMessage\(\)[\s\S]*?return \{ handled: true \}/)
  assert.match(bridgeSource, /injectUserMessage\([\s\S]*?settleQueueSteerReservation\(\)/)
  assert.doesNotMatch(queueSteerSource, /browserShellQueuedMessagesStore\.beginDrain\(/)

  // An explicit per-message model pick survives leaving the queue: the queue
  // command carries `runtime` only for explicit picks, the bridge stamps it
  // onto the entry and the projection exposes it, and the page restores it on
  // edit and re-stamps it on steer.
  assert.match(contractsSource, /runtime\?: BrowserShellRuntimeSelection\s*\n\}\s*\n\s*export interface ChatPageComposerSnapshot/)
  assert.match(bridgeSource, /\.\.\.\(command\.runtime \? \{ runtime: session\.context\.runtime \} : \{\}\)/)
  assert.match(bridgeSource, /\.\.\.\(entry\.prepared\.runtime \? \{ runtime: entry\.prepared\.runtime \} : \{\}\)/)
  assert.match(pageSource, /\.\.\.\(queued\.modelSelection\s*\n\s*\? \{ runtime: runtimeCommandSnapshot\(runtimeForModelSelection\(queued\.modelSelection\)\) \}/)
  assert.match(pageSource, /if \('runtime' in queued && queued\.runtime\) \{[\s\S]*?handleModelChange\(queued\.runtime\.model/)
  assert.match(bridgeSource, /\.\.\.\(queued\.prepared\.runtime \? \{ runtime: queued\.prepared\.runtime \} : \{\}\)/)
})

test('the bridge keeps send, steer and queue payloads distinct while normalizing their attachments once', t => {
  const { sandbox, waiter } = harness()
  t.after(() => waiter.dispose())
  const file = { id: 'f', originalName: 'report.txt' }
  const tab = { kind: 'browser-tab', tabIds: ['tab:1'] }
  for (const type of ['send', 'steer', 'queue'] as const) {
    let reads = 0
    const command = sandbox.parse({
      type, chatId: 'chat', text: 'send', inputText: 'raw', expectedTurnId: 'turn',
      preserveDraft: true, resubmit: { messageIndex: 2 }, codexContextRecovery: 'image-limit',
      get imageAttachments() { reads++; return [file, null] },
      quoteAttachments: [{ id: 'q', text: ' selection ' }, {}], tabAttachments: [tab, null],
    })
    assert.equal(reads, 1)
    assert.equal(command.type, type)
    assert.deepEqual(structuredClone(command), {
      type, chatId: 'chat', text: 'send', imageAttachments: [file],
      quoteAttachments: [{ id: 'q', text: 'selection' }], tabAttachments: [tab],
      ...(type === 'queue' ? { inputText: 'raw' } : { preserveDraft: true }),
      ...(type === 'steer' ? { expectedTurnId: 'turn' } : {}),
      ...(type === 'send' ? { resubmit: { messageIndex: 2 }, codexContextRecovery: 'image-limit' } : {}),
    })
    assert.equal(sandbox.parse({ type, chatId: 'chat', text: ' ' }), null)
  }
  for (const type of ['queue-remove', 'queue-steer', 'queue-clear']) {
    const command = { type, chatId: 'chat', ...(type === 'queue-clear' ? {} : { queuedMessageId: 'message' }) }
    assert.deepEqual(structuredClone(sandbox.parse(command)), command)
  }
})
