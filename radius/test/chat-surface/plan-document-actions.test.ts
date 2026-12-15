import { readChatPageSource } from '../helpers/chat-page-source.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

const radiusRoot = resolve(import.meta.dirname, '../..')
const repoRoot = resolve(radiusRoot, '..')

function readSource(absolutePath: string): string {
  return readFileSync(absolutePath, 'utf8')
}

test('native plan document keeps artifact controls and exposes harness-declared reply actions separately', () => {
  const planDocumentSource = readSource(
    resolve(repoRoot, 'packages/chat-ui/src/tools/PlanDocument/Presentation.tsx'),
  )
  const replyCardSource = readSource(
    resolve(repoRoot, 'packages/chat-ui/src/tools/PlanDocument/ReplyCard.tsx'),
  )
  const actionCardStylesSource = readSource(
    resolve(repoRoot, 'packages/chat-ui/src/components/actionCardStyles.ts'),
  )

  assert.match(planDocumentSource, /writeClipboardText/)
  assert.match(planDocumentSource, /saveTextFile/)
  assert.match(planDocumentSource, /normalizePlanMarkdown/)
  assert.match(planDocumentSource, /Decision-Complete Plan/)
  assert.match(planDocumentSource, /Expand plan/)
  assert.match(planDocumentSource, /bg-\[var\(--chat-input-send-bg\)\]/)
  assert.match(planDocumentSource, /hover:bg-\[var\(--chat-input-send-bg-hover\)\]/)
  assert.doesNotMatch(planDocumentSource, /Implement this plan\?/)
  assert.match(replyCardSource, /data-plan-reply-card/)
  assert.match(replyCardSource, /proposal\.actions/)
  assert.match(replyCardSource, /blocking-current-turn/)
  assert.doesNotMatch(replyCardSource, /Edit plan/)
  assert.doesNotMatch(replyCardSource, /editedMarkdown/)
  assert.match(replyCardSource, /Implement plan\?/)
  assert.match(replyCardSource, /actionCardPrimaryButtonClassName/)
  assert.match(actionCardStylesSource, /rounded-2xl/)
  assert.match(actionCardStylesSource, /bg-\[var\(--chat-input-send-bg\)\]/)
  assert.match(actionCardStylesSource, /hover:bg-\[var\(--chat-input-send-bg-hover\)\]/)
  assert.doesNotMatch(actionCardStylesSource, /rounded-\[1\.35rem\]/)
  assert.match(replyCardSource, /await onPlanReply\(/)
  assert.match(replyCardSource, /actionId: action\.id/)
  assert.match(replyCardSource, /handleGuidanceKeyDown/)
  assert.match(replyCardSource, /event\.stopPropagation\(\)/)
  assert.match(replyCardSource, /selectRelativeAction/)
  assert.match(replyCardSource, /event\.key === 'ArrowDown'/)
  assert.match(replyCardSource, /event\.key === 'ArrowUp'/)
  assert.match(replyCardSource, /focusPlanReplyCard/)
  assert.match(replyCardSource, /window\.addEventListener\('focus'/)
  assert.match(replyCardSource, /data-plan-guidance-input/)
  assert.match(replyCardSource, /submittedPlanIdentityRef/)
  assert.match(replyCardSource, /submitDisabled/)
  assert.match(replyCardSource, /handleCardKeyDown/)
  assert.match(replyCardSource, /event\.repeat/)
  assert.match(replyCardSource, /tabIndex=\{-1\}/)
  assert.doesNotMatch(replyCardSource, /document\.addEventListener\('keydown'/)
  assert.doesNotMatch(replyCardSource, /React\.useEffect\([\s\S]{0,300}?setSelectedActionId/)
  assert.match(replyCardSource, /void submitPlanReply\(\)/)
  assert.doesNotMatch(replyCardSource, /onPlanDismiss/)
})

test('Radius plan actions replace the composer input and queue the correct mode', () => {
  const internalChatPageSource = readChatPageSource(
    'use-chat-recovery.ts', 'use-chat-composer.tsx', 'use-chat-transcript.tsx',
    'main.tsx',
  )
  const internalChatBridgeSource = readSource(
    resolve(radiusRoot, 'src/renderer/features/tabs/runtime/renderer-chat-internal-page-runtime.ts'),
  )
  // The command-dispatch + session logic lives in the chat-command bridge;
  // the window-lifetime runtime now installs it without a React hook.
  const chatCommandBridgeSource = readSource(
    resolve(radiusRoot, 'src/renderer/features/tabs/hooks/chat-command-bridge.ts'),
  )
  const internalChatContractSource = readSource(
    resolve(radiusRoot, 'src/shared/internal-pages/contracts/chat.ts'),
  )
  const planReplyFlowSource = readSource(
    resolve(radiusRoot, 'src/renderer/features/chat/components/use-plan-reply-flow.ts'),
  )
  const transportSource = readSource(
    resolve(radiusRoot, 'src/renderer/features/chat/transport/browser-shell-chat-transport.ts'),
  )

  assert.doesNotMatch(internalChatPageSource, /handlePlanDismiss/)
  assert.match(planReplyFlowSource, /respondToPlan\(payload\)/)
  assert.match(planReplyFlowSource, /continuation\.kind === 'none'/)
  assert.match(planReplyFlowSource, /continuation\.kind === 'current-turn'/)
  assert.match(planReplyFlowSource, /setRuntimeSelection\(activeConversation\.conversation\.id, \{ chatMode \}\)/)
  assert.match(internalChatPageSource, /applyOptimisticRuntimePatch\(runtimePatch, 'plan-reply'\)/)
  assert.doesNotMatch(planReplyFlowSource, /Implement the plan\./)
  assert.match(planReplyFlowSource, /setPendingPlanFollowup\(/)
  assert.match(planReplyFlowSource, /\(runtimeChatMode \?\? 'agent'\) !== pendingPlanFollowup\.chatMode/)
  assert.match(planReplyFlowSource, /lastTurnEnd/)
  assert.match(planReplyFlowSource, /shouldOfferCompletedPlanReply/)
  assert.match(transportSource, /endAbortedTurnInStore/)
  assert.match(transportSource, /end: \{ ok: false, reason: 'aborted' \}/)
  assert.match(planReplyFlowSource, /setPendingSeedForBrowserTab\(\s*pendingPlanFollowup\.browserTabId/s)
  assert.match(internalChatPageSource, /proposal=\{activePlanReply\.proposal\}/)
  assert.match(internalChatPageSource, /usePlanReplyFlow/)
  assert.match(internalChatPageSource, /PlanReplyCard/)
  assert.match(internalChatPageSource, /inputContent: composerInputContent/)
  assert.match(internalChatPageSource, /compactInputGap: Boolean\(activePlanReply\)/)
  assert.match(internalChatPageSource, /suppressAgentRunCopyButton=\{Boolean\(activePlanReply\)\}/)
  assert.match(internalChatPageSource, /onPlanReply: handlePlanReply/)
  assert.doesNotMatch(internalChatPageSource, /onPlanDismiss: handlePlanDismiss/)
  assert.match(internalChatBridgeSource, /installChatCommandBridge/)
  assert.match(chatCommandBridgeSource, /runtimeSelectionsEqual/)
  assert.match(chatCommandBridgeSource, /runtimeSelectionsEqual\(currentSelectedSession\.context\.runtime, context\.runtime\)/)
  assert.match(chatCommandBridgeSource, /lastTurnEnd: radiusTurnSnapshot\?\.end \?\? null/)
  assert.match(internalChatContractSource, /lastTurnEnd\?: BrowserShellChatEndPayload \| null/)
})

test('Radius derives the latest unresolved native plan proposal from agent runs', () => {
  const helperSource = readSource(
    resolve(radiusRoot, 'src/renderer/features/chat/components/chat-surface.helpers.ts'),
  )
  const payloadSource = readSource(
    resolve(repoRoot, 'packages/chat-ui/src/tools/PlanDocument/payload.ts'),
  )

  assert.match(helperSource, /findLatestCompletedPlanSurface/)
  assert.match(helperSource, /PlanDocumentPayloadShape/)
  assert.match(helperSource, /item\.planProposal/)
  assert.match(helperSource, /proposal\.state !== 'awaiting-response'/)
  assert.match(helperSource, /proposal\.interaction === 'blocking-current-turn'/)
  assert.match(payloadSource, /item\.toolName\?\.toLowerCase\(\) !== 'codexplan'/)
  assert.match(payloadSource, /planPayload\?\.result\?\.success\?\.markdown/)
  assert.match(payloadSource, /planPayload\?\.args\?\.markdown/)
})

test('Radius exposes host clipboard and save-file bridges for plan affordances', () => {
  const contractsSource = readSource(resolve(radiusRoot, 'src/shared/chat/contracts.ts'))
  const preloadSource = readSource(resolve(radiusRoot, 'src/preload/lib/browser-shell.ts'))
  const mainSource = readSource(resolve(radiusRoot, 'src/main/index.ts'))
  const globalSource = readSource(resolve(radiusRoot, 'src/renderer/global.d.ts'))

  assert.match(contractsSource, /BROWSER_SHELL_CLIPBOARD_WRITE_TEXT_CHANNEL/)
  assert.match(contractsSource, /BROWSER_SHELL_SAVE_TEXT_FILE_CHANNEL/)
  assert.match(preloadSource, /writeClipboardText: \(text: string\)/)
  assert.match(preloadSource, /saveTextFile: \(request: BrowserShellSaveTextFileRequest\)/)
  assert.match(mainSource, /await electronClipboard\.writeText\(/)
  assert.match(mainSource, /dialog\.showSaveDialog/)
  assert.doesNotMatch(mainSource, /filters:\s*\[/)
  assert.match(globalSource, /writeClipboardText: \(text: string\) => Promise<boolean>/)
  assert.match(globalSource, /saveTextFile: \(request: BrowserShellSaveTextFileRequest\)/)
})

test('completed plan documents stay visible instead of collapsing into the Worked disclosure', () => {
  const transcriptSource = readSource(
    resolve(repoRoot, 'packages/chat-ui/src/shells/ChatAgentMessage.tsx'),
  )

  // Plan cards are turn results: they must be excluded from work-item
  // classification so the "Worked for Xs" auto-collapse never hides them.
  assert.match(transcriptSource, /function isPlanDocumentItem/)
  assert.match(transcriptSource, /item\.kind === 'tool' && extractPlanDocumentPayload\(item\) !== null/)
  assert.match(
    transcriptSource,
    /const isWorkItem =\s*!isFinalAssistantText &&[\s\S]*?!isPlanDocumentItem\(orderedAgentItem\) &&\s*!isCompactionToolItem\(orderedAgentItem\)/,
  )
  // Assistant text followed only by a plan card still counts as final text,
  // so it renders outside the collapsed work block as well.
  assert.match(
    transcriptSource,
    /function hasRenderableWorkSurface[\s\S]*!isPlanDocumentItem\(item\)[\s\S]*item\.kind !== 'assistant'/,
  )
  assert.match(transcriptSource, /!hasLaterRenderableWorkItem\(item\.entry\.items, originalIdx, orderedIdx, orderedAgentItems\)/)
})
