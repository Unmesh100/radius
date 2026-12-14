import { toChatPageCommand } from '../../src/renderer/features/tabs/hooks/chat-page-command.ts'
import { readChatPageSource } from '../helpers/chat-page-source.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

const repoRoot = resolve(import.meta.dirname, '../..')

function readRadiusSource(path: string): string {
  return readFileSync(resolve(repoRoot, path), 'utf8')
}

test('newtab start-chat forces a fresh conversation in the current tab', () => {
  const routingSource = readRadiusSource(
    'src/renderer/features/tabs/runtime/renderer-chat-tab-routing-service.ts',
  )
  const runtimeSource = readRadiusSource('src/renderer/features/tabs/hooks/use-contentview-runtime.ts')

  assert.match(routingSource, /initialMessage:/)
  assert.match(routingSource, /clientMessageId,/)
  assert.match(routingSource, /readonly startChatInCurrentTab/)
  assert.match(routingSource, /forceNewConversation: true/)
  assert.match(routingSource, /transitionInPlace: true/)
  assert.match(routingSource, /forceNewConversation\?:\s*boolean/)
  assert.match(routingSource, /transitionInPlace\?:\s*boolean/)
  assert.doesNotMatch(routingSource, /from 'react'/)
  assert.match(routingSource, /snapshot\.replaceAddressInPlace\(chatUrl/)
  assert.match(runtimeSource, /function isRadiusCoreChatInPlaceRouteTransition/)
  assert.match(runtimeSource, /function canReplaceHistoryInPlace/)
  assert.match(
    runtimeSource,
    /isChatRouteTransition[\s\S]*window\.dispatchEvent\(new CustomEvent\('browser-shell:chat-route-replaced'/,
    'Radius Core chat route transitions should wake the mounted extension page without changing location',
  )
  assert.match(
    runtimeSource,
    /currentUrl: isChatRouteTransition \? toUserFacingInternalPageUrl\(wc\.url\) : displayTarget/,
    'Radius Core chat route transitions should keep the user-facing address at radius://chat/',
  )
  assert.match(
    runtimeSource,
    /!canReplaceHistoryInPlace\(wc\.url, loadTarget\)[\s\S]*loadAddress\(rawValue, \{ \.\.\.options, navigationMode: 'replace' \}\)/,
  )
  assert.match(
    routingSource,
    /options\.forceNewConversation && !options\.chatId[\s\S]*\? this\.conversations\.createConversation\(request\)[\s\S]*: this\.conversations\.openConversationForSurface/,
  )
  assert.match(
    routingSource,
    /await this\.enqueueInitialMessage\(browserTabId, identity, options\.initialMessage\)[\s\S]*const chatUrl = buildRadiusCoreChatPageUrl/,
    'the initial message must enter the host queue before the in-place route transition',
  )
  assert.match(
    routingSource,
    /this\.effects\.publishContext\([\s\S]*await this\.effects\.enqueueMessage\(context, initialMessage\)/,
    'the initial message transaction must publish context before enqueueing',
  )
  assert.match(
    routingSource,
    /const context = this\.context\.resolveChatContext\(identity\)[\s\S]*if \(!context\) throw new Error\('Chat context invariant failed for initial message'\)/,
    'modern starts must fail the context invariant instead of losing envelope fields in a legacy seed',
  )
  assert.doesNotMatch(routingSource, /Defensive fallback/)
  assert.match(routingSource, /setPendingSeedForBrowserTab\(browserTabId, null\)/)
})

test('fullscreen start submit is optimistic while delivery stays host-owned', () => {
  const chatPageSource = readRadiusSource('src/renderer/internal-pages/chat/use-chat-submission.ts')
  const queueSource = readRadiusSource(
    'src/renderer/features/chat/host/browser-shell-queued-messages-store.ts',
  )

  // 7143890ef5 moved the start-chat payload into submitPayload and posts it
  // through the first-submit outbox with the optimistic clientMessageId.
  assert.match(chatPageSource, /const submitPayload = \{\s*prompt: combinedMessage,\s*displayText,\s*runtime: \{/)
  assert.match(chatPageSource, /const clientMessageId = firstChatSubmit\.clientMessageIdFor\(submitPayload\) \?\? createClientMessageId\(\)/)
  assert.match(chatPageSource, /firstChatSubmit\.submit\(\{ \.\.\.submitPayload, clientMessageId \}, payload => post\('newtab:start-chat', payload\)/)
  assert.match(chatPageSource, /setPendingUserMessages/)
  assert.doesNotMatch(chatPageSource, /PendingStartSend/)
  assert.doesNotMatch(chatPageSource, /pendingStartSendsRef/)
  assert.match(queueSource, /export function enqueuePageChatMessage/)
  assert.match(queueSource, /clientMessageId: message\.clientMessageId/)
  assert.match(queueSource, /chatContext: context/)
})

test('presentation seed cannot authorize a chat turn before Radius runtime state arrives', () => {
  const chatPageSource = readChatPageSource(
    'use-chat-runtime-selection.ts', 'use-chat-submission.ts', 'use-chat-composer.tsx',
  )
  const snapshotSource = readRadiusSource('src/renderer/internal-pages/newtab/use-newtab-snapshot.ts')

  assert.match(
    snapshotSource,
    /const runtimeDefaultsAuthoritative = authoritativeSettingsApplied \|\| hostGlobalApplied/,
  )
  assert.match(chatPageSource, /const \{ runtime, runtimeSelectionAuthoritative \} = resolveChatPageRuntime\(/)
  assert.match(
    chatPageSource,
    /if \(!runtimeSelectionAuthoritative\) \{\s*return false\s*\}/,
  )
  assert.match(
    chatPageSource,
    /if \(!info \|\| !runtimeSelectionAuthoritative\) return[\s\S]*setPrelaunchSubmit\(null\)/,
  )
})

test('fullscreen start transition respects reduced motion', () => {
  const chatPageSource = readRadiusSource('src/renderer/internal-pages/chat/use-chat-submission.ts')

  assert.match(chatPageSource, /matchMedia\?\.\('\(prefers-reduced-motion: reduce\)'\)\.matches/)
  assert.match(chatPageSource, /requestAnimationFrame\(\(\) => resolveFromGreetingAnimation\(false\)\)/)
  assert.match(chatPageSource, /document\.getAnimations\(\)\.filter/)
  assert.match(chatPageSource, /Promise\.all\(exits\.map/)
  assert.match(chatPageSource, /completionStates\.some\(Boolean\)/)
  assert.match(chatPageSource, /requestAnimationFrame\(\(\) => resolveFromGreetingAnimation\(true\)\)/)
  assert.match(chatPageSource, /exit\.finished\.then\(/)
})

test('blank Radius Core chat start surface keeps a fallback terminal dock identity', () => {
  const chatPageSource = readChatPageSource('use-chat-focus.ts', 'use-chat-page-bridge.ts', 'main.tsx')

  assert.match(chatPageSource, /const \[fallbackNewtabTerminalId\] = React\.useState\(\(\) => `newtab-terminal-\$\{createClientMessageId\(\)\}`\)/)
  assert.match(chatPageSource, /const browserTabId = snapshot\?\.conversation\?\.browserTabId[\s\S]*\?\? newtabTabSnapshot\.browserTabId/)
  assert.match(chatPageSource, /const newtabTerminalId = typeof browserTabId === 'number'[\s\S]*\? `newtab-terminal-tab-\$\{browserTabId\}`[\s\S]*: fallbackNewtabTerminalId/)
  assert.match(chatPageSource, /const terminalConversationId = conversationId \?\? newtabTerminalId/)
  assert.match(chatPageSource, /const terminalScopeId = conversationId \? scopeId : newtabTerminalId/)
  assert.match(chatPageSource, /const canRenderTerminalDock = Boolean\(terminalConversationId\)/)
  assert.match(chatPageSource, /const shouldReserveTerminalDockSpace = canRenderTerminalDock && isTerminalOpen && !isStartSurface/)
  assert.match(chatPageSource, /bottomDockHeight: shouldReserveTerminalDockSpace \? terminalHeightPx : 0/)
  assert.match(chatPageSource, /bottomDockOpen: shouldReserveTerminalDockSpace/)
  assert.match(chatPageSource, /browserTabId=\{typeof browserTabId === 'number' \? browserTabId : undefined\}/)
  assert.match(chatPageSource, /conversationId=\{terminalConversationId\}/)
  assert.match(chatPageSource, /scopeId=\{terminalScopeId\}/)
  assert.doesNotMatch(chatPageSource, /bottomDockHeight: canRenderTerminalDock && isTerminalOpen \? terminalHeightPx : 0/)
  assert.doesNotMatch(chatPageSource, /const canRenderTerminalDock = conversationId !== null && typeof browserTabId === 'number'/)
})

test('Radius Core chat page owns the newtab UI and conversation chats', () => {
  const chatContractSource = readRadiusSource('src/shared/internal-pages/contracts/chat.ts')
  const chatPageSource = readChatPageSource(
    'main.tsx', 'use-chat-composer.tsx', 'use-chat-page-bridge.ts',
    'use-chat-history.ts', 'use-chat-session.ts', 'use-chat-transcript.tsx',
    'use-chat-project.tsx', 'use-chat-focus.ts', 'use-chat-queue.ts',
    'use-chat-submission.ts', 'use-chat-attachments.tsx',
  )
  const mainSource = readRadiusSource('src/main/index.ts')
  const buildInternalPagesSource = readRadiusSource('scripts/build-internal-pages.cjs')
  const urlSource = readRadiusSource('src/shared/internal-pages/urls.ts')
  const stylesSource = readRadiusSource('src/renderer/shared/styles/browser-shell.css')
  const chatSurfaceSource = readRadiusSource('src/renderer/features/chat/components/chat-surface.tsx')
  const chatBranchDropdownSource = readRadiusSource('src/renderer/features/chat/components/chat-branch-dropdown.tsx')
  const chatBridgeSource = readRadiusSource('src/renderer/features/tabs/runtime/renderer-chat-internal-page-runtime.ts')
  const chatCommandBridgeSource = readRadiusSource('src/renderer/features/tabs/hooks/chat-command-bridge.ts')
  const chatTitleRequestSource = readRadiusSource('src/renderer/internal-pages/chat/use-chat-title-request.ts')
  const commandHandlersSource = readRadiusSource('src/renderer/features/tabs/internal-pages/newtab-command-handlers.ts')
  const projectGitBridgeSource = readRadiusSource('src/renderer/features/tabs/runtime/renderer-project-git-bridge-service.ts')
  const projectGitSurfaceStateSource = readRadiusSource('src/renderer/features/tabs/internal-pages/project-git-surface-state.ts')
  const projectBranchWorkflowSource = readRadiusSource('src/renderer/internal-pages/shared/use-project-branch-workflow.ts')
  const pageEditorFocusSource = readRadiusSource('src/renderer/internal-pages/shared/page-editor-focus.ts')
  const inputFrameHeightSource = readRadiusSource(
    'src/renderer/features/chat/host/hooks/use-input-frame-height-var.ts',
  )

  assert.match(chatContractSource, /outputDir:\s*'chat'/)
  assert.match(chatContractSource, /'newtab:start-chat': channel/)
  assert.match(chatPageSource, /browser-shell:chat-route-replaced/)
  assert.match(chatPageSource, /const \[chatId, setChatId\]/)
  assert.match(chatPageSource, /<ChatInternalPage chatId=\{chatId\} surfaceId=\{surfaceId\} \/>/)
  assert.match(chatPageSource, /<ChatSurfaceCore/)
  assert.match(chatPageSource, /<ChatScrollableTranscript/)
  assert.match(chatPageSource, /<ChatComposerCore/)
  assert.match(chatPageSource, /useNewtabSnapshot\(info, BOOTSTRAP_PRESENTATION_SEED\)/)
  assert.match(chatPageSource, /NEWTAB_GLOBAL_SNAPSHOT_CHANNEL/)
  assert.match(chatPageSource, /NEWTAB_TAB_SNAPSHOT_CHANNEL/)
  assert.match(chatPageSource, /ProjectDropdown/)
  assert.match(chatPageSource, /sendChatSurfaceAttachProject/)
  assert.match(chatPageSource, /sendChatSurfaceSelectRecentProject/)
  assert.match(chatPageSource, /function projectAttachmentFromChatContext/)
  assert.match(chatPageSource, /hasProjectAttachment\(newtabTabSnapshot\.projectAttachment\)[\s\S]*\? newtabTabSnapshot\.projectAttachment[\s\S]*: contextProjectAttachment \?\? newtabTabSnapshot\.projectAttachment/)
  assert.match(chatPageSource, /useProjectBranchWorkflow/)
  assert.doesNotMatch(chatPageSource, /use-newtab-project-branch-workflow/)
  assert.match(chatPageSource, /useInternalPageMenuState/)
  assert.doesNotMatch(chatPageSource, /use-newtab-menu-state/)
  assert.match(chatPageSource, /<SetupPromptCards skills=\{newtabGlobalSnapshot\.skills\}/)
  assert.doesNotMatch(chatPageSource, /internal-chat-start-logo/)
  assert.doesNotMatch(chatPageSource, /'\.\.\/newtab\/components\/RadiusLogoMark'/)
  assert.match(chatPageSource, /const projectPath = composerProjectPath/)
  assert.match(chatPageSource, /const projectTriggerLabel = composerProjectLabel \?\? PROJECT_TRIGGER_LABEL_FALLBACK/)
  assert.match(chatPageSource, /attachedProjectPath=\{composerProjectPath\}/)
  assert.match(chatPageSource, /attachedProjectLabel=\{composerProjectLabel\}/)
  assert.match(chatPageSource, /ProjectGitBranchMenu/)
  assert.match(chatPageSource, /const composerInputContent = activePlanReply/)
  assert.match(chatPageSource, /<PlanReplyCard/)
  assert.match(chatPageSource, /showBranchDropdown: false/)
  assert.doesNotMatch(chatPageSource, /imagePicker:/)
  assert.match(chatPageSource, /<BrowserShellUserMessage/)
  assert.match(chatPageSource, /const isInitialResolvedChat = previousChatId === null && chatId !== null/)
  assert.match(chatPageSource, /if \(isInitialResolvedChat\) \{[\s\S]*return[\s\S]*\}/)
  assert.match(chatPageSource, /draftHydratedRef/)
  assert.match(chatPageSource, /clearEditorContent\(editorRef\.current\)/)
  assert.match(chatPageSource, /const queueContent = React\.useCallback/)
  assert.match(chatPageSource, /materializeImageAttachmentsForSend\(attachments\.attachments\)[\s\S]*setQueuedMessages/)
  assert.match(chatPageSource, /attachments\.restoreAttachments\(queued\.imageAttachments\)/)
  assert.match(chatPageSource, /onSteer: \(id: string\) =>/)
  assert.match(chatPageSource, /type: 'steer'[\s\S]*imageAttachments: queued\.imageAttachments/)
  assert.match(chatPageSource, /useChatTitleRequest/)
  assert.match(chatTitleRequestSource, /type: 'generate-title'/)
  // 57693d8c4f replaced the one-shot didAutoFocusComposerRef with the shared
  // pageFocus controller: the editor binds as the focus target and flushes.
  assert.match(chatPageSource, /const unbind = pageFocus\.bind\(focusChatInput\)/)
  assert.match(chatPageSource, /if \(!isTerminalOpen\) pageFocus\.flush\(\)/)
  assert.match(chatPageSource, /focusChatInput\(\)/)
  assert.match(chatPageSource, /querySelector<HTMLElement>\('\.ProseMirror'\)/)
  // 878c03199d folded the blur + selection clear into blurPageEditor.
  assert.match(chatPageSource, /const editor = editorRef\.current as BrowserShellRichEditorHandle \| null\s*blurPageEditor\(editor\)/)
  assert.match(pageEditorFocusSource, /export function blurPageEditor[\s\S]*?dom\.blur\(\)[\s\S]*?selection\.removeAllRanges\(\)/)
  assert.match(chatPageSource, /onClose=\{closeTerminalAndFocusChatInput\}/)
  assert.match(chatPageSource, /closeMenu\(\)[\s\S]*setIsTerminalOpen/)
  assert.match(chatPageSource, /<ProjectGitBranchMenuPortal[\s\S]*triggerRef=\{branchTriggerRef\}[\s\S]*classPrefix="newtab-branch"[\s\S]*placement="above"[\s\S]*portalOwnerId=\{portalOwnerId\}/)
  assert.match(chatContractSource, /export interface ChatPageSurfaceSnapshot/)
  assert.match(chatContractSource, /surface\?: ChatPageSurfaceSnapshot/)
  assert.match(chatBridgeSource, /installChatCommandBridge/)
  assert.match(chatCommandBridgeSource, /function buildProjectSnapshot/)
  assert.match(chatCommandBridgeSource, /function resolveReadyChatIdForActiveTab/)
  assert.match(chatCommandBridgeSource, /getBrowserTabExtras\(activeTab\.tabId\)\?\.activeConversationId/)
  assert.match(
    chatCommandBridgeSource,
    /const effectiveChatId = getSurfaceBinding\(\)\?\.conversationId[\s\S]*?\?\? chatId[\s\S]*?\?\? resolveReadyChatIdForActiveTab/,
  )
  assert.match(chatCommandBridgeSource, /getBrowserTabExtras: ChatHost\['getBrowserTabExtras'\]/)
  assert.match(
    chatCommandBridgeSource,
    /if \(!effectiveChatId\) \{[\s\S]*sendChatSnapshot\(null, true, DEFAULT_CHAT_CHROME_TITLE,[\s\S]*startContext\)[\s\S]*return[\s\S]*\}/,
    'a restored bare radius://chat/ page should re-run ready after tab metadata hydrates so Send is enabled',
  )
  assert.match(chatCommandBridgeSource, /function buildGitSnapshot/)
  assert.match(chatCommandBridgeSource, /surface: \{[\s\S]*project,[\s\S]*git,/)
  assert.match(chatCommandBridgeSource, /unsubscribeProjectGitLiveStatus = subscribeProjectGitLiveStatus\(\s*normalizedProjectPath,/)
  assert.match(chatCommandBridgeSource, /subscribeProjectGitSurfaceStatus/)
  assert.match(commandHandlersSource, /'chat:attach-project'/)
  assert.match(commandHandlersSource, /'chat:select-recent-project'/)
  assert.match(commandHandlersSource, /'chat:open-url-in-split'/)
  assert.match(projectGitBridgeSource, /this\.host\.cache\(nextResponse\)/)
  assert.match(projectGitSurfaceStateSource, /const STORAGE_KEY = 'browser-shell\.project-git\.surface-state\.v1'/)
  assert.match(chatPageSource, /const surfaceProjectAttachment = React\.useMemo/)
  assert.match(chatPageSource, /const project = snapshot\?\.surface\?\.project/)
  assert.match(chatPageSource, /\(\) => surfaceProjectAttachment[\s\S]*\?\? \(hasProjectAttachment\(newtabTabSnapshot\.projectAttachment\)/)
  assert.match(chatPageSource, /const surfaceGit = snapshot\?\.surface\?\.git/)
  assert.match(chatPageSource, /const projectAttachmentPath = projectAttachment\.projectPath === NEWTAB_ATTACHED_PROJECT_PLACEHOLDER_PATH[\s\S]*const composerProjectPath = projectAttachmentPath \?\? context\?\.identity\.projectPath \?\? null/)
  assert.match(chatPageSource, /const composerBranchName = hasResolvedBranchStatus[\s\S]*\? currentBranch[\s\S]*: hasResolvedSurfaceBranch[\s\S]*\? surfaceGit\.currentBranch/)
  assert.doesNotMatch(chatPageSource, /stickyProjectAttachment/)
  assert.doesNotMatch(chatPageSource, /stickyBranchName/)
  assert.doesNotMatch(chatPageSource, /locked: true/)
  assert.match(chatPageSource, /const startComposerProjectControls = shouldRenderStartComposerControls \? \(/)
  assert.match(chatSurfaceSource, /branchFallbackName\?: string \| null/)
  assert.match(chatSurfaceSource, /fallbackBranchName=\{controller\.branchFallbackName\}/)
  assert.match(chatBranchDropdownSource, /fallbackBranchName\?: string \| null/)
  assert.match(chatBranchDropdownSource, /projectGit !== undefined && fallbackBranchName !== undefined[\s\S]*\? hasResolvedBranchStatus[\s\S]*\? currentBranch[\s\S]*: fallbackBranch[\s\S]*: currentBranch \?\? fallbackBranch/)
  assert.match(chatBranchDropdownSource, /subscribeProjectGitLiveStatus\(projectPath/)
  assert.match(chatBranchDropdownSource, /const triggerLabel = lifecycleStatus === 'loading'[\s\S]*?: displayBranch \?\? BRANCH_TRIGGER_LABEL_FALLBACK/)
  assert.match(chatBranchDropdownSource, /if \(!projectPath\) \{/)
  assert.match(chatBranchDropdownSource, /currentBranch=\{displayBranch \?\? ''\}/)
  assert.doesNotMatch(chatBranchDropdownSource, /!nextStatus\.success \|\| !nextStatus\.currentBranch/)
  assert.match(chatPageSource, /branchFallbackName: composerBranchName/)
  assert.match(chatPageSource, /branchProjectGit: branchDropdownProjectGit/)
  assert.match(chatPageSource, /branchProjectPath: isWorktreeUnavailable \? null : composerProjectPath/)
  assert.match(
    chatPageSource,
    /const branchDropdownProjectGit = React\.useMemo<NonNullable<ChatComposerController\['branchProjectGit'\]>>/,
  )
  assert.match(chatPageSource, /post\('chat:project-branch-create-checkout'/)
  assert.match(chatSurfaceSource, /branchProjectGit\?: ChatBranchProjectGitClient/)
  assert.match(chatSurfaceSource, /projectGit=\{controller\.branchProjectGit\}/)
  assert.match(chatPageSource, /const branchTriggerLabel = pendingBranchName[\s\S]*?: composerBranchName \?\? [\s\S]*?creationBranchLabel\(chatCreationSeed\) : null\) \?\? BRANCH_TRIGGER_LABEL_FALLBACK/)
  assert.match(chatPageSource, /const showBranchControl = hasAttachedProject/)
  assert.match(chatPageSource, /currentBranch=\{composerBranchName \?\? ''\}/)
  assert.doesNotMatch(projectBranchWorkflowSource, /currentBranchMissing[\s\S]*closeMenu\(\)/)
  assert.match(chatPageSource, /surface: 'chat'/)
  assert.match(projectGitBridgeSource, /'chat:project-branch-checkout'/)
  assert.match(chatContractSource, /'chat:project-branches-refresh': channel/)
  assert.match(chatPageSource, /setDefaultBrowserPromptState\(\(current\) => \{[\s\S]*if \(isDefault \|\| !canPrompt\) return 'dismissed'/)
  assert.match(chatPageSource, /data-internal-chat-start-transition/)
  assert.match(chatPageSource, /sessionLifecycle=\{isStartTransitioning \? \{/)
  assert.match(
    chatPageSource,
    /const surfaceMessagesContent = \([\s\S]*\{isResolvingExistingChat \? <InternalPageLoading kind="chat" \/> : messagesContent\}\s*\{startScreenContent\}/,
    'the transcript should stay mounted behind the start overlay instead of being inserted after send',
  )
  assert.doesNotMatch(chatPageSource, /surfaceMessagesContent = isStartSurface/)
  assert.doesNotMatch(stylesSource, /internalChatFirstUserMessageLift/,
    'start-screen cleanup must not switch the user row between entrance animations')
  assert.doesNotMatch(stylesSource, /--internal-chat-start-input-translate-y/)
  assert.match(stylesSource, /:root\[data-page='chat'\] \{[\s\S]*--newtab-control-hover-bg:/)
  assert.match(stylesSource, /\.internal-chat-surface--start \{[\s\S]*--newtab-control-hover-bg:/)
  assert.match(stylesSource, /\.internal-chat-surface \[data-chat-input-shell\] button:not\(:disabled\):not\(\[aria-label='Send message'\]\):not\(\[aria-label='Stop run'\]\):not\(\.t3-composer-control\):hover,[\s\S]*background: var\(--newtab-control-hover-bg\)/)
  assert.match(stylesSource, /\.newtab-project-control:hover,\s*\.newtab-project-control\[aria-expanded='true'\] \{[\s\S]*?background: var\(--newtab-control-hover-bg\)/)
  assert.match(chatPageSource, /portalOwnerId=\{portalOwnerId\}/)
  assert.match(chatPageSource, /menuId=\{activeMenu === 'greeting-project' \? 'greeting-project' : 'project'\}/)
  // #1001 (969628552d): the start composer stays docked at the bottom and
  // only the greeting fades on submit, so the start frame no longer translates.
  assert.match(
    stylesSource,
    /\.internal-chat-surface--start\[data-browser-shell-chat-presentation='fullscreen'\] \[data-chat-input-frame\] \{\s*transform: none;\s*\}/,
    'start chat input placement should stay bottom-anchored and docked',
  )
  assert.match(stylesSource, /\.internal-chat-start-screen--exiting \.internal-chat-start-greeting \{\s*animation: internalChatStartGreetingExit/)
  assert.doesNotMatch(stylesSource, /internalChatStartLogo(?:Enter|Exit)/)
  assert.match(
    stylesSource,
    /\.internal-chat-surface \[data-chat-input-shell\] button:not\(:disabled\):not\(\[aria-label='Send message'\]\):not\(\[aria-label='Stop run'\]\):not\(\.t3-composer-control\):hover/,
    'internal-page chat controls should keep newtab hover parity even when rendered by the shared chat-ui composer',
  )
  assert.doesNotMatch(stylesSource, /bottom:\s*auto\s*!important/)
  assert.match(inputFrameHeightSource, /syncChatInputFrameGeometry\(surface, inputFrame, bottomInsetExtra\)/)
  assert.doesNotMatch(inputFrameHeightSource, /--internal-chat-start-input-translate-y|startBottomRef/)
  assert.match(stylesSource, /--internal-chat-start-motion-duration:\s*var\(--interaction-duration, 80ms\)/)
  assert.match(urlSource, /export const NEWTAB_URL = 'radius:\/\/chat\/'/)
  assert.match(urlSource, /return url\.hostname === 'chat' && !url\.searchParams\.has\('id'\)/)
  assert.match(urlSource, /const radiusCoreChatUrl = buildRadiusCoreSurfaceUrl\('chat'/)
  assert.doesNotMatch(urlSource, /const radiusCoreNewtabUrl = buildRadiusCoreSurfaceUrl\('newtab'/)
  assert.match(urlSource, /buildRadiusCoreSurfaceUrl\('chat'/)
  assert.match(mainSource, /await loadRadiusCoreExtensionForProfiles\(profileRegistry\.listProfiles\(\)\)/)
  assert.doesNotMatch(mainSource, /registerInternalPagesForAllProfiles/)
  assert.match(buildInternalPagesSource, /radius-core-surfaces/)
  assert.doesNotMatch(buildInternalPagesSource, /NEWTAB_PAGE|CHAT_PAGE|(?:export\s+)?const\s+INTERNAL_PAGES\s*=/)
  assert.doesNotMatch(chatPageSource, /import NewTab from '..\/newtab\/NewTab'/)
  assert.doesNotMatch(chatPageSource, /return <NewTab \/>/)
  assert.doesNotMatch(chatPageSource, /key=\{chatId\}/)
  assert.doesNotMatch(chatPageSource, /dataset\.page = chatId \? 'chat' : 'newtab'/)
  assert.doesNotMatch(chatPageSource, /internal-chat-page/)
  assert.doesNotMatch(chatPageSource, /<textarea/)
})

test('chat pages render the shared surface without a second shell controller', () => {
  const chatSurfaceSource = readRadiusSource('src/renderer/features/chat/components/chat-surface.tsx')

  const page = readRadiusSource('src/renderer/internal-pages/chat/main.tsx')
  assert.match(page, /<ChatSurfaceCore/)
  assert.doesNotMatch(chatSurfaceSource, /ShellChatSurfaceAdapter|ShellChatSurfaceControllerHost/)
  assert.match(chatSurfaceSource, /export interface ChatSurfaceController/)
  assert.match(chatSurfaceSource, /export function ChatSurfaceCore/)
  assert.doesNotMatch(chatSurfaceSource, /useBrowserShellChatHost|useBrowserShellChatSession|useChatPanel|useChatConversations/)
})

test('rich chat composer is promoted to a reusable core implementation', () => {
  const chatSurfaceSource = readRadiusSource('src/renderer/features/chat/components/chat-surface.tsx')
  const newtabSource = readRadiusSource('src/renderer/internal-pages/newtab/NewTab.tsx')
  const chatLayoutSource = readRadiusSource('src/renderer/features/chat/components/chat-surface-layout.tsx')

  assert.match(chatSurfaceSource, /export interface ChatComposerCoreProps/)
  assert.match(chatSurfaceSource, /export interface ChatComposerController/)
  const page = readChatPageSource('use-chat-composer.tsx', 'use-chat-page-bridge.ts')
  assert.match(chatSurfaceSource, /export const ChatComposerCore = React\.memo/)
  assert.match(page, /<ChatComposerCore/)
  assert.doesNotMatch(chatSurfaceSource, /<BrowserShellChatComposer/)
  assert.match(chatLayoutSource, /export function BrowserShellChatComposerFrame/)
  assert.match(newtabSource, /<TipTapEditor/)
  assert.match(newtabSource, /sendNewtabStartChat\(post/)

  const composerCoreBody = chatSurfaceSource.slice(
    chatSurfaceSource.indexOf('export const ChatComposerCore'),
  )
  assert.doesNotMatch(composerCoreBody, /useChatConversations|useDraftInput|useChatSend|useTabs|useChatHostActions/)
  assert.match(page, /useChatPageDraft\(resolvedChatId, surfaceId, postChatCommand\)/)
  assert.doesNotMatch(page, /useDraftInput\(|useChatSend\(/)
})

test('chat internal-page bridge exposes one snapshot stream and one command lane', () => {
  const bridgeSource = readRadiusSource('src/renderer/features/tabs/hooks/chat-command-bridge.ts')
  const hostBridgeSource = readRadiusSource('src/renderer/features/tabs/runtime/renderer-chat-internal-page-runtime-service.ts')
  const turnHydrationSource = readRadiusSource('src/renderer/internal-pages/chat/surface-chat-turn-runtime.ts')
  const turnStoreSource = readRadiusSource('src/renderer/features/chat/host/browser-shell-radius-turn-store.ts')
  const chatContractSource = readRadiusSource('src/shared/internal-pages/contracts/chat.ts')
  const chatPageSource = readChatPageSource(
    'use-chat-page-bridge.ts', 'use-chat-session.ts', 'use-chat-history.ts',
    'use-chat-submission.ts', 'use-chat-transcript.tsx', 'use-chat-attachments.tsx',
    'use-chat-queue.ts', 'chat-send-payload.ts', 'main.tsx', 'chat-host-api.ts',
  )
  const hostSyncSource = readRadiusSource(
    'src/renderer/features/tabs/runtime/renderer-chat-browser-state-service.ts',
  )
  const chatHostSelectorsSource = readRadiusSource('src/renderer/features/chat/host/browser-shell-chat-host-selectors.ts')

  assert.match(bridgeSource, /chat:snapshot/)
  assert.match(bridgeSource, /chat:command/)
  assert.match(bridgeSource, /conversation: toConversationSnapshot\(selected\)/)
  assert.match(bridgeSource, /const snapshotRuntime = context\?\.runtime/)
  assert.match(bridgeSource, /snapshotRuntime \? \{ runtime: snapshotRuntime \} : \{\}/)
  // 32de949d17: snapshots without explicit session state consult the live
  // session; the stored favicon status only applies when there is no context.
  assert.match(bridgeSource, /const sessionIsStreaming = sessionState\?\.isStreaming \?\? \(context\s*\? BrowserShellStreamingSessionService\.isStreaming\(context\.identity\.scopeId, context\.identity\.sessionId\)/)
  assert.match(bridgeSource, /const isStreaming = sessionIsStreaming \|\| radiusTurnSnapshot\?\.isStreaming === true\s*\|\| \(!context && storedFaviconStatus === 'streaming'\)/)
  assert.match(bridgeSource, /browserShellRadiusTurnStore\.subscribe/)
  assert.doesNotMatch(bridgeSource, /hydrateBrowserShellChatTurnJournal|subscribeHydratedBrowserShellActiveTurn/)
  assert.doesNotMatch(turnStoreSource, /hydrateSession|RadiusAgentEventReducer/)
  assert.match(turnStoreSource, /activeTurnIndex: input\.activeTurnIndex/)
  assert.match(turnHydrationSource, /api\.hydrateConversation\(/)
  assert.match(turnHydrationSource, /api\.resumeTurn\(/)
  assert.match(turnHydrationSource, /api\.onTurnEvents\(/)
  assert.match(bridgeSource, /BrowserShellStreamingSessionService\.subscribe/)
  assert.match(bridgeSource, /BrowserShellStreamingSessionService\.sendMessage/)
  assert.match(bridgeSource, /BrowserShellStreamingSessionService\.sendMessageWithPreflight/)
  assert.match(bridgeSource, /baseMessages,\s*\n\s*kind: 'resubmit'/)
  assert.match(bridgeSource, /onAccepted: \(\) => settleResubmitResult\(\{ ok: true \}\)/)
  assert.match(bridgeSource, /\.catch\(\(error\) => \{[\s\S]*settleResubmitResult\([\s\S]*chat-bridge:send-message-rejected/)
  assert.match(bridgeSource, /chat-bridge:resubmit-message-start/)
  assert.deepEqual(toChatPageCommand({ type: 'generate-title', chatId: 'c', userMessage: ' First ' }),
    { type: 'generate-title', chatId: 'c', userMessage: 'First' })
  assert.equal(toChatPageCommand({ type: 'generate-title', chatId: 'c', userMessage: ' ' }), null)
  assert.match(bridgeSource, /maybeGenerateConversationTitle/)
  assert.match(bridgeSource, /updateConversationLabel\(/)
  assert.match(bridgeSource, /chat-bridge:send-message-resolved[\s\S]*sendChatSnapshot/)
  assert.match(bridgeSource, /chat-bridge:send-message-rejected[\s\S]*sendChatSnapshot/)
  assert.match(hostBridgeSource, /browserTabs: chatState\.browserTabs/)
  assert.match(bridgeSource, /resolveChatContext\(selected, \{ browserTabs: getDeps\(\)\.browserTabs \}\)/)
  assert.doesNotMatch(bridgeSource, /refreshSelectedChatSnapshotRef/)
  assert.match(
    bridgeSource,
    /selectedSessionStillCurrent[\s\S]*currentSelectedSession\.context\.identity\.scopeId === context\.identity\.scopeId[\s\S]*currentSelectedSession\.context\.identity\.projectPath === context\.identity\.projectPath/,
    'send commands must refresh the cached live session after a project attachment migrates the same conversation into project scope',
  )
  assert.match(bridgeSource, /browserShellChatPersistence\.load/)
  assert.match(bridgeSource, /browserShellChatPersistence\.save/)
  assert.match(bridgeSource, /getPendingSeedForBrowserTab\(activeTab\.tabId\)/)
  assert.match(bridgeSource, /pendingSeedImageAttachmentsByBrowserTabId/)
  assert.match(bridgeSource, /imageAttachments\.length \? \{ imageAttachments \}/)
  assert.match(bridgeSource, /clearPendingSeedForBrowserTab\(session\.identity\.browserTabId\)/)
  for (const command of [
    { type: 'send', chatId: 'c', text: 'Hello' },
    { type: 'steer', chatId: 'c', text: 'Next' },
    { type: 'select-runtime', chatId: 'c', runtime: { model: 'chosen' }, userPick: true },
    { type: 'update-runtime', chatId: 'c', runtime: { model: 'chosen' } },
    { type: 'set-draft', chatId: 'c', value: 'Draft' },
  ]) assert.deepEqual(toChatPageCommand(command), command)
  assert.match(chatContractSource, /export interface ChatPageSnapshot/)
  assert.match(chatContractSource, /export interface ChatPageConversationSnapshot/)
  assert.match(chatContractSource, /export interface ChatPageSessionSnapshot/)
  assert.match(chatContractSource, /messages\?: ChatMessage\[\]/)
  assert.doesNotMatch(chatContractSource, /agentRuns\?: AgentRunEntry\[\]/)
  assert.match(chatContractSource, /export interface ChatPageComposerSnapshot/)
  assert.match(chatContractSource, /imageAttachments\?: ChatAttachment\[\]/)
  assert.match(chatContractSource, /export type ChatPageCommand/)
  assert.match(chatContractSource, /clientMessageId\?: string/)
  assert.match(chatContractSource, /type: 'send'/)
  assert.match(chatContractSource, /resubmit\?: \{\s*messageIndex: number\s*\}/)
  assert.match(chatContractSource, /type: 'steer'/)
  assert.match(chatContractSource, /type: 'cancel'/)
  assert.match(chatContractSource, /type: 'continue'/)
  assert.match(chatContractSource, /type: 'select-runtime'/)
  assert.match(chatContractSource, /type: 'update-runtime'/)
  assert.match(chatContractSource, /type: 'set-draft'/)
  assert.match(chatContractSource, /'newtab:attach-files': channel<Record<string, never>>\(\)/)
  assert.match(chatContractSource, /type: 'permission-reply'/)
  assert.match(chatContractSource, /type: 'open-settings'/)
  assert.match(chatContractSource, /'chat:command': channel<ChatPageCommand>/)
  assert.match(chatContractSource, /'chat:snapshot': channel<ChatPageSnapshot>/)
  assert.match(chatContractSource, /'chat:command-result': channel<ChatPageCommandResult>/)
  assert.match(chatPageSource, /installRadiusCoreSurfaceBrowserShellShim\(\)/)
  assert.match(chatPageSource, /function getRadiusCoreChatApi/)
  assert.match(chatPageSource, /presentationGeneration: BOOTSTRAP_PRESENTATION_SEED\?\.generation \?\? null/)
  // 8bfa905a8e: the page shares the boot-time snapshot inbox instead of a
  // second chatApi.onSnapshot subscription.
  assert.match(chatPageSource, /chatBootstrapSnapshot\.connect\(window\.contentViewPage, chatId,[\s\S]*?return chatBootstrapSnapshot\.subscribe\(/)
  assert.match(chatPageSource, /post\('chat:command', command\)/)
  assert.match(chatPageSource, /pendingUserMessages/)
  assert.match(chatPageSource, /internal-page:resubmit-requested/)
  assert.match(chatPageSource, /const resubmitAttachments = resolveResubmitAttachments\(payload\)/)
  assert.match(chatPageSource, /chatCommandResultWaiter\.wait\(clientMessageId, \{ operation: 'resubmit', conversationId: resolvedChatId \}\)/)
  assert.match(chatPageSource, /const commandResult = await commandResultPromise/)
  assert.match(
    chatPageSource,
    /const submitted = await submitTextRef\.current\(payload\.combinedMessage,[\s\S]*attachments: resubmitAttachments,[\s\S]*includeComposerAttachments: false,[\s\S]*clearComposerOnSend: false,[\s\S]*messageIndex: payload\.messageIndex/,
  )
  assert.match(chatPageSource, /if \(isStreaming && !options\.resubmit && !firstChatSubmit\.pendingClientMessageId\)/)
  assert.match(chatPageSource, /resubmit: \{\s*messageIndex: payload\.messageIndex/)
  assert.match(chatPageSource, /buildPendingPermissionSurface/)
  assert.match(chatPageSource, /clientMessageId/)
  assert.match(chatPageSource, /pendingSeed/)
  assert.match(chatPageSource, /imageAttachments: seed\.imageAttachments/)
  assert.match(chatPageSource, /favicon: tab\.favicon/)
  // Host sync warms restored raw favicons (22bc26521c reversed the June rule).
  assert.doesNotMatch(hostSyncSource, /resolvedFaviconByRaw/)
  assert.match(hostSyncSource, /favicon: rawFavicon \? getCachedFaviconDataUri\(rawFavicon\) : undefined/)
  assert.doesNotMatch(hostSyncSource, /getCachedFaviconDataUri\(rawFavicon\) \?\? rawFavicon/)
  assert.match(chatHostSelectorsSource, /favicon: tab\.favicon/)
  assert.match(chatPageSource, /loadChatPageState/)
  assert.match(chatPageSource, /saveChatPageState/)
  assert.match(
    bridgeSource,
    /const effectiveChatId = getSurfaceBinding\(\)\?\.conversationId[\s\S]*?\?\? chatId[\s\S]*?\?\? resolveReadyChatIdForActiveTab\(activeTab, getBrowserTabExtras\)[\s\S]*sendChatSnapshot\(effectiveChatId, Boolean\(selected\), selected\?\.conversation\.label, selected, context, seed\)/,
    'bare radius://chat/ should resolve the conversation without reloading the extension page',
  )
})

test('newtab explicit Pi browser harness tasks stay full-screen when browser navigation starts', () => {
  const subscriptionSource = readRadiusSource(
    'src/renderer/features/tabs/runtime/renderer-chat-tab-routing-service.ts',
  )
  const routingSource = subscriptionSource

  assert.doesNotMatch(subscriptionSource, /isExplicitPiBrowserHarnessTask\(prompt\)/)
  assert.doesNotMatch(subscriptionSource, /runtime\?\.provider === 'pi'/)
  assert.doesNotMatch(subscriptionSource, /surface,\s*\n\s*runtime,/)
  assert.doesNotMatch(routingSource, /surface\?: 'current-tab' \| 'docked'/)
  assert.doesNotMatch(routingSource, /options\.surface === 'docked'/)
})

test('chat cells do not keep legacy terminal host surfaces', () => {
  const cellContentSource = readRadiusSource('src/renderer/features/shell/components/browser-cell-content.tsx')

  assert.match(cellContentSource, /\{webContents \? \(/)
  assert.doesNotMatch(cellContentSource, /TerminalPopoutSurface/)
  assert.doesNotMatch(cellContentSource, /parseTerminalPopoutPageUrl/)
})
