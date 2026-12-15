import { readChatPageSource } from '../helpers/chat-page-source.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { electronSourceTest as test } from '../helpers/electron-source'

const repoRoot = resolve(import.meta.dirname, '../..')
const workspaceRoot = resolve(repoRoot, '..')
const electronSourceRoot = process.env.INSPECTOR_ELECTRON_SRC_ROOT

function readRepoFile(path: string): string {
  return readFileSync(resolve(repoRoot, path), 'utf8')
}

function readWorkspaceFile(path: string): string {
  const electronWorkspacePrefix = 'electron-dev/src/'
  if (electronSourceRoot && path.startsWith(electronWorkspacePrefix)) {
    return readFileSync(resolve(electronSourceRoot, path.slice(electronWorkspacePrefix.length)), 'utf8')
  }
  return readFileSync(resolve(workspaceRoot, path), 'utf8')
}

function sliceBetween(source: string, startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker)
  assert.notEqual(start, -1, `missing start marker: ${startMarker}`)
  const end = source.indexOf(endMarker, start)
  assert.notEqual(end, -1, `missing end marker: ${endMarker}`)
  return source.slice(start, end)
}

function assertOrder(source: string, markers: string[], message: string): void {
  let previous = -1
  for (const marker of markers) {
    const index = source.indexOf(marker)
    assert.notEqual(index, -1, `${message}: missing ${marker}`)
    assert.ok(index > previous, `${message}: ${marker} is out of order`)
    previous = index
  }
}

// ---------------------------------------------------------------------------
// 1. Main: the first press synchronously promotes one exact prepared identity
//    or synchronously creates one cold tab; burst extras stay native.
// ---------------------------------------------------------------------------

test('main opt-in first press promotes the warm surface, native create is the fallback', () => {
  const source = readRepoFile('src/main/index.ts')
  const scheduler = sliceBetween(
    source,
    'function scheduleNativeBlankBrowserTabShortcut',
    'function resolveDownloadScopeForWindow',
  )

  // Exact-ID native promotion strictly precedes the native leading create.
  assert.ok(
    scheduler.indexOf('tryPromoteWarmNewtabSurfaceForShortcut(window)') <
      scheduler.indexOf('createNativeBlankBrowserTabs(window, 1, {'),
  )
  assert.doesNotMatch(scheduler, /leadingTimer|repeatTimer/)
  // Repeated presses each commit immediately; only replacement prewarm is
  // held until the short input burst settles.
  assert.match(scheduler, /clearTimeout\(pending\.settleTimer\)/)
  assert.match(scheduler, /NEW_TAB_SHORTCUT_REFILL_SETTLE_MS/)
})

test('main warm promotion is exact-ID, single-owner, and has no renderer timeout creator', () => {
  const source = readRepoFile('src/main/index.ts')
  const handoff = sliceBetween(
    source,
    'function tryPromoteWarmNewtabSurfaceForShortcut',
    'function newtabPresentationSeedForWindow',
  )

  assert.match(handoff, /if \(isWarmNewtabSurfaceDisabled\(\)\) return false/)
  assert.match(handoff, /warmNewtabStateByShellWebContentsId\.get\(shellWebContents\.id\)/)
  assert.match(handoff, /state\?\.ready !== true \|\| !state\.webContentsId/)
  assert.match(handoff, /const webContentsId = state\.webContentsId/)
  // Availability is consumed optimistically so a burst's later presses go native.
  assert.match(handoff, /warmNewtabStateByShellWebContentsId\.set\(shellWebContents\.id,[\s\S]*ready: false,[\s\S]*webContentsId: null/)
  assert.match(handoff, /promoteDetachedWebContents\?\.\(webContentsId/)
  assert.match(handoff, /if \(result\?\.promoted === true\) return true/)
  assert.match(handoff, /WARM_NEWTAB_PROMOTION_REJECTED_CHANNEL/)
  assert.doesNotMatch(handoff, /setTimeout/)
  assert.doesNotMatch(handoff, /createNativeBlankBrowserTabs/)
  assert.doesNotMatch(source, /warmAdoptRequestId/)

  // Availability publishes an exact live identity; no adopt-result handshake remains.
  assert.match(source, /registerWarmNewtabSurfaceHandlers\(\)/)
  const handlers = sliceBetween(
    source,
    'function registerWarmNewtabSurfaceHandlers',
    'let newTabShortcutBurstSequence',
  )
  assert.match(handlers, /WARM_NEWTAB_AVAILABILITY_CHANNEL/)
  assert.match(handlers, /webContentsId: payload\?\.ready === true && Number\.isInteger\(payload\?\.webContentsId\)/)
  assert.doesNotMatch(handlers, /ADOPT_RESULT|payload\.outcome/)
  assert.match(handlers, /parseNewtabPresentationSeed\(payload\?\.presentationSeed\)/)
  assert.match(handlers, /WARM_NEWTAB_STAGE_PRESENTATION_SEED_CHANNEL/)
  assert.match(
    handlers,
    /WARM_NEWTAB_STAGE_PRESENTATION_SEED_CHANNEL[\s\S]*ready: false,[\s\S]*webContentsId: null,[\s\S]*presentationSeed/,
  )
  assert.match(handlers, /event\.returnValue = true/)
  // A reloading/destroyed shell drops its stale readiness.
  assert.match(source, /sender\.once\('destroyed'/)
  assert.match(source, /did-start-navigation/)
})

// ---------------------------------------------------------------------------
// 2. Renderer keeper wiring: singleton keeper, chat-surface-only, fallback to
//    the unchanged immediate-load create, editor guest focus on adopt.
// ---------------------------------------------------------------------------

test('runtime installs the singleton keeper gated on fork API + chat newtab target + env', () => {
  const source = readRepoFile('src/renderer/features/tabs/hooks/use-contentview-runtime.ts')
  const effect = sliceBetween(
    source,
    'const warmNewtabDepsRef = React.useRef',
    'const switchTab = React.useCallback',
  )

  assert.match(effect, /warmSurfaceApi\.isDisabled\?\.\(\)/)
  assert.match(effect, /typeof window\.webContents\?\.promoteDetachedTab !== 'function'/)
  assert.match(effect, /parseRadiusCoreSurfaceUrl\(newtabTarget\)\?\.surfaceName !== 'chat'/)
  assert.match(effect, /new WarmNewtabSurfaceKeeper/)
  assert.match(effect, /presentationGeneration: newtabPresentationSeed\.generation/)
  assert.match(effect, /createDetachedWarmNewtabSurface\(newtabTarget\)/)
  assert.match(effect, /presentationSeed: newtabPresentationSeed/)
  assert.match(effect, /keeper\.ensureWarmSurface\(\)/)
  assert.match(effect, /onAvailabilityChanged: \(ready, webContentsId\)/)
  assert.match(effect, /ready && webContentsId \? \{ webContentsId \} : \{\}/)
  assert.match(effect, /onPromotionRejected/)
  assert.match(effect, /keeper\.rejectPromotedSurface\(webContentsId\)/)
  assert.doesNotMatch(effect, /notifyAdoptResult|onAdoptRequest/)
  assert.match(effect, /keeper\.holdRefill\(requestId\)/)
  assert.match(effect, /onBurstSettled/)
  assert.match(effect, /keeper\.releaseRefill\(requestId\)/)
  assert.match(effect, /keeper\.dispose\(\)/)
  assert.match(effect, /\[enabled, initialUrl, manager, newtabPresentationSeed, webContentsReady\]/)
})

test('ordinary ungrouped New Tab may consume warm surface while grouped creation stays cold', () => {
  const source = readRepoFile('src/renderer/features/tabs/hooks/use-contentview-runtime.ts')
  const coordinator = sliceBetween(
    source,
    'const createOrAdoptActiveTab = React.useCallback',
    '// Warm newtab surface keeper',
  )
  assert.match(coordinator, /const isBlankTabCreation = \(rawValue\?\.trim\(\) \?\? ''\)\.length === 0/)
  assert.match(coordinator, /const keeper = isBlankTabCreation \? warmNewtabKeeperRef\.current : null/)
  assert.match(coordinator, /keeper\.adopt\(\{[\s\S]*onReserved: acceptOwnership,[\s\S]*adoptSurface:/)
  assert.match(coordinator, /adoptWarmNewtabSurfaceNow\(handle, \{[\s\S]*focus: options\.focus,[\s\S]*placement: options\.placement/)
  assert.match(coordinator, /acceptOwnership\(\)[\s\S]*await createActiveTab\(rawValue, \{[\s\S]*focus: options\.focus,[\s\S]*placement: options\.placement,[\s\S]*options\.onOutcome\?\.\('created'\)/)

  const addTab = sliceBetween(
    source,
    'const addTab = React.useCallback',
    'const toggleTabGroupCollapsed = React.useCallback',
  )
  assert.match(addTab, /createOrAdoptActiveTab\(rawValue, \{ source: 'runtime\.add-tab' \}\)/)
  assert.doesNotMatch(addTab, /createActiveTab\(rawValue\)/)

  const groupedAdd = sliceBetween(
    source,
    'const addTabToGroupRight = React.useCallback',
    'const addTab = React.useCallback',
  )
  assert.match(groupedAdd, /createActiveTab\(rawValue, \{/)
  assert.doesNotMatch(groupedAdd, /createOrAdoptActiveTab|keeper\.adopt|warmNewtab/)
  assert.match(groupedAdd, /focus: 'preserve'/)
  assert.match(groupedAdd, /placement,/)
  assert.match(groupedAdd, /activeContentViewRegistry\.setActiveCellId\(nextLayout\.focusedCellId/)
  assert.match(groupedAdd, /scheduleGroupedTabFocus\(\{[\s\S]*focusMode: \(rawValue\?\.trim\(\) \?\? ''\) === '' \? 'chat-composer' : undefined/)
})

test('adopted surface preserves placement and selects durable omnibox or composer focus', () => {
  const source = readRepoFile('src/renderer/features/tabs/hooks/use-contentview-runtime.ts')
  const present = sliceBetween(
    source,
    'const adoptWarmNewtabSurfaceNow = React.useCallback',
    'const createTab = React.useCallback',
  )
  assert.match(present, /workspaceModel\.promoteActiveTab\(handle\.id/)
  assert.match(present, /stageActiveTabCursor\(handle\.id\)/)
  assert.match(present, /foldWorkspaceSplits\(nextLayout\)/)
  assert.match(present, /const nextLayout = promoteOutcome\.snapshot\.splits/)
  assert.match(present, /projectCreatedTabs\(prev\.tabs/)
  assert.doesNotMatch(present, /refreshTabPresentation\(/)
  assert.doesNotMatch(present, /flushSync\(/)
  assert.doesNotMatch(present, /React\.startTransition\(/)
  assert.match(present, /warmNewtab\.adopt\.projectionEnqueued/)
  assert.match(present, /scheduleBlankTabAddressBarFocus\(handle\.id, \{ traceId: 'warm-newtab-adopt' \}\)/)
  assert.match(present, /options\.focus === 'chat-composer'/)
  assert.match(present, /else if \(options\.focus !== 'preserve'\)/)
  assert.match(present, /scheduleActiveContentViewFocus\(\{[\s\S]*focusMode: 'chat-composer'/)
  assert.match(present, /placement: options\.placement/)
  assert.doesNotMatch(present, /scheduleWarmNewtabGuestFocus/)
  assert.doesNotMatch(present, /cancelActiveAddressBarForTabLifecycle\('warm-newtab-adopt'\)/)
  assert.doesNotMatch(present, /focusContentViewGuest/)
})

// ---------------------------------------------------------------------------
// 3. Tab-manager: warm surface create parity + promote-based adoption.
// ---------------------------------------------------------------------------

test('warm surface is created detached+hidden at the REAL newtab URL with tab parity', () => {
  const source = readRepoFile('src/renderer/features/tabs/runtime/tab-manager.ts')
  const create = sliceBetween(
    source,
    'createDetachedWarmNewtabSurface(url = this.defaultUrl): WebContentsHandle {',
    'adoptWarmNewtabSurface(',
  )
  assert.match(create, /detached: true/)
  assert.match(create, /initiallyHidden: true/)
  // Silence is the fork-INTERNAL suppression flag, never the user-facing
  // muted tab state — so there is nothing to revert at adoption and no
  // event ordering that can leak a mute badge.
  assert.match(create, /audioSuppressedUntilPresented: true/)
  assert.doesNotMatch(create, /muted: true/)
  assert.match(create, /url: targetUrl/)
  assert.match(create, /metadataWithRadiusCoreSurfaceInstance\(undefined, targetUrl\)/)
  assert.match(create, /webPreferences: radiusContentWebPreferences\(\)/)
  assert.match(create, /getContentViewKeybindingsPreloadPath/)
})

test('adoption is one atomic native promote: no adopt-time unmute or metadata writes', () => {
  const source = readRepoFile('src/renderer/features/tabs/runtime/tab-manager.ts')
  const adopt = sliceBetween(source, 'adoptWarmNewtabSurface(', 'splitWithNewTab(')
  assert.match(adopt, /getWebContentsNamespace\(\)\.promoteDetachedTab/)
  assert.match(adopt, /active: true/)
  assert.match(adopt, /const targetIndex = localPlacementIndex\(options\.placement, this\.tabs, this\.tabs\.length\)/)
  assert.match(adopt, /index: targetIndex/)
  assert.match(adopt, /this\.attach\(handle, \{[\s\S]*active: true,[\s\S]*index,[\s\S]*notifySnapshot: false/)
  assert.match(adopt, /seedFromNative: false/)
  assert.match(adopt, /detachedWarmObservedStates\.get\(handle\)/)
  assert.doesNotMatch(adopt, /foldNativeSnapshotOrder/)
  // ONE native operation: presentation state (audio suppression clear +
  // highlight) is committed inside the promote before its single window
  // event; the renderer must not issue follow-up native writes that could
  // race the event's state capture.
  assert.doesNotMatch(adopt, /setAudioMuted/)
  assert.doesNotMatch(adopt, /muted:\s*(?:true|false)/)
  assert.doesNotMatch(adopt, /metadata:/)
})

test('fork keeps prewarm audio suppression internal until native presentation', () => {
  const holder = readWorkspaceFile(
    'electron-dev/src/electron/shell/browser/api/electron_api_web_contents_holder.cc',
  )

  assert.match(
    holder,
    /params->audio_suppressed_until_presented &&\s*\n\s*!embedder_web_contents_\) \{[\s\S]{0,900}audio_suppressed_until_presented_ = true;/,
  )
  assert.match(
    holder,
    /web_contents_->SetAudioMuted\(user_muted_ \|\|\s*\n\s*audio_suppressed_until_presented_\);/,
  )
  assert.match(holder, /details\.muted = holder->user_muted\(\);/)
  assert.doesNotMatch(
    holder,
    /details\.muted = holder->web_contents\(\)->IsAudioMuted\(\)/,
  )

  const promote = sliceBetween(
    holder,
    'bool WebContentsHolder::PromoteDetachedIntoEmbedder(',
    'bool WebContentsHolder::PromoteDetachedManyIntoEmbedder(',
  )
  assertOrder(
    promote,
    [
      'if (suppress_current_window_notifications)',
      'current_window_notification_suppression.emplace(target_embedder);',
      'TryTransferHolderTabWithTabStripModel(',
      'holder->PushBrowserTabState();',
    ],
    'promotion notification boundary',
  )

  const insertion = sliceBetween(
    holder,
    'int InsertHolderTabIntoModel(',
    'bool GetSortedTabStripModelIndicesForHolderIds(',
  )
  assertOrder(
    insertion,
    [
      'holder->SetEmbedderWebContents(target_embedder);',
      'holder->ClearAudioSuppressionForPresentation();',
      'target_model->InsertDetachedTabAt(',
    ],
    'audio suppression clears before native insertion is mirrored',
  )
  assert.match(
    holder,
    /void WebContentsHolder::ClearAudioSuppressionForPresentation\(\) \{\s*\n\s*if \(!audio_suppressed_until_presented_\)\s*\n\s*return;\s*\n\s*audio_suppressed_until_presented_ = false;[\s\S]{0,400}ApplyEffectiveAudioMute\(\);/,
  )

  const bind = sliceBetween(
    holder,
    'void WebContentsHolder::OnBoundToViewport(',
    'SubscribeToMetadataProvider();',
  )
  assert.match(bind, /ClearAudioSuppressionForPresentation\(\);/)

  const mojom = readWorkspaceFile(
    'electron-dev/src/electron/shell/common/api/electron_api_contents_view.mojom',
  )
  assert.match(mojom, /bool audio_suppressed_until_presented;/)
  assert.match(mojom, /OnAudioStateChanged\(int32 wc_id, bool audible, bool muted\);/)
})
test('runtime activation is delta-projected once and left to the canonical observer for convergence', () => {
  const source = readRepoFile('src/renderer/features/tabs/hooks/use-contentview-runtime.ts')
  const present = sliceBetween(
    source,
    'const adoptWarmNewtabSurfaceNow = React.useCallback',
    'const createTab = React.useCallback',
  )
  // The accepted revision is the only echo fence; no interaction timer owns
  // presentation or delays the canonical snapshot.
  assert.match(present, /noteAcceptedNativeTabRevision\(result\.acceptedRevision\)/)
  assert.doesNotMatch(present, /activeCreateSyncQuietUntilMsRef/)
  assert.doesNotMatch(present, /ACTIVE_CREATE_SYNC_QUIET_MS/)
  // The promote's strip order becomes the snapshot baseline.
  assert.match(present, /acceptNativePromotedOrder\(result\.ids \?\? \[\], result\.acceptedRevision, handle\.id\)/)
  // One accepted projection: no timer-based activation or native-highlight retries.
  assert.match(present, /projectCreatedTabs\(prev\.tabs/)
  assert.doesNotMatch(present, /activationReasserted/)
  assert.doesNotMatch(present, /reassertActivation/)
  assert.doesNotMatch(present, /syncNativeHighlight/)
})

// ---------------------------------------------------------------------------
// 4. Page-side preparation: hidden reset + ack, commit -> re-ready + focus.
// ---------------------------------------------------------------------------

test('chat page resets synchronously and acks before native promotion', () => {
  const source = readChatPageSource('use-chat-page-bridge.ts', 'use-chat-session.ts')
  const adopt = sliceBetween(
    source,
    'const handleWarmNewtabAdopt = React.useCallback',
    'const handleWarmNewtabAdoptCommit = React.useCallback',
  )
  // Composer text/attachments cleared, conversation state fresh, scroll top.
  assert.match(adopt, /clearEditorContent\(editorRef\.current\)/)
  assert.match(adopt, /restoreStoredPageState\(null\)/)
  assert.match(adopt, /setPendingUserMessages\(\[\]\)/)
  assert.match(adopt, /setSnapshot\(null\)/)
  assert.match(adopt, /window\.scrollTo\(0, 0\)/)
  // The ack is the LAST step: presentation never races a half-reset page.
  const ackIndex = adopt.indexOf("post('newtab:adopt-ack'")
  assert.ok(ackIndex > adopt.indexOf('restoreStoredPageState(null)'))
  assert.ok(ackIndex > adopt.indexOf('window.scrollTo(0, 0)'))

  const commit = sliceBetween(
    source,
    'const handleWarmNewtabAdoptCommit = React.useCallback',
    'warmNewtabAdoptHandlersRef.current = {',
  )
  assert.match(commit, /presentationGeneration: BOOTSTRAP_PRESENTATION_SEED\?\.generation \?\? null/)
  assert.doesNotMatch(commit, /focusChatInput\(\)/)
  // Bounded retry stops once a snapshot arrived.
  assert.match(commit, /snapshotForWarmAdoptRef\.current/)

  // Both channels are wired into the page's contentViewPage handler map.
  assert.match(source, /'newtab:adopt': \(payload\) => \{/)
  assert.match(source, /'newtab:adopt-commit': \(payload\) => \{/)
})

// ---------------------------------------------------------------------------
// 5. Channel allowlists + contract declarations.
// ---------------------------------------------------------------------------

test('adopt handshake channels are declared in the CHAT_PAGE contract and capabilities', () => {
  const contract = readRepoFile('src/shared/internal-pages/contracts/chat.ts')
  assert.match(contract, /'newtab:adopt': channel<\{ adoptId: string \}>\(\)/)
  assert.match(contract, /'newtab:adopt-commit': channel<\{ adoptId: string; browserTabId: number \}>\(\)/)
  assert.match(contract, /'newtab:adopt-ack': channel<\{ adoptId: string \}>\(\)/)

  const capabilities = JSON.parse(
    readRepoFile('src/shared/radius-core-surfaces/capabilities.json'),
  ) as {
    channelGroups: { chatPage: string[]; chatHost: string[] }
  }
  assert.ok(capabilities.channelGroups.chatHost.includes('newtab:adopt'))
  assert.ok(capabilities.channelGroups.chatHost.includes('newtab:adopt-commit'))
  assert.ok(capabilities.channelGroups.chatPage.includes('newtab:adopt-ack'))
})

// ---------------------------------------------------------------------------
// 6. Fork: renderer and main-process promotion share one browser commit.
// ---------------------------------------------------------------------------

test('fork promoteDetachedTab promotes via native binding and re-arms the event client', () => {
  const source = readWorkspaceFile('electron-dev/src/electron/lib/renderer/web-contents/web-contents.ts')
  const promote = sliceBetween(
    source,
    'promoteDetachedTab(',
    '\n  createGroupedTab(params:',
  )
  assert.match(promote, /binding\.promoteToCurrentWindow\(/)
  // Promote carries no client remote (unlike adoptIntoCurrentWindow), so the
  // adopted tab MUST end with a live event-client pipe. Idempotent when the
  // handle was created in this renderer. ensureEventClientBinding performs
  // hydration itself only when it actually had to rebind; a warm handle must
  // not pay a second full synchronous hydration.
  assert.match(promote, /handle\.ensureEventClientBinding\(\)/)
  assert.doesNotMatch(promote, /handle\._hydrateFromBinding\(\)/)
  // In-transaction promotes must not double-commit.
  assert.match(promote, /currentWindowTransactionCommitAlreadyApplied = true/)

  const npmTypes = readWorkspaceFile('electron-dev/src/electron/npm/contentview-element.d.ts')
  assert.match(npmTypes, /promoteDetachedTab\(/)
  const radiusTypes = readRepoFile('src/renderer/global.d.ts')
  assert.match(radiusTypes, /promoteDetachedTab\?\(/)
})

test('fork BrowserWindow promotion shares the atomic promote + ACK + canonical helper', () => {
  const browserWindow = readWorkspaceFile(
    'electron-dev/src/electron/shell/browser/api/electron_api_browser_window.cc',
  )
  const promote = sliceBetween(
    browserWindow,
    'v8::Local<v8::Value> BrowserWindow::PromoteDetachedWebContents(',
    'v8::Local<v8::Value> BrowserWindow::MoveBrowserTab(',
  )
  assert.match(promote, /CommitPromoteDetachedCurrentWindowTab/)
  assert.match(browserWindow, /\.SetMethod\("promoteDetachedWebContents"/)

  const service = readWorkspaceFile(
    'electron-dev/src/electron/shell/browser/api/electron_api_web_contents_service.cc',
  )
  const commit = sliceBetween(
    service,
    'WebContentsServiceImpl::CommitPromoteDetachedCurrentWindowTab(',
    'void WebContentsServiceImpl::PromoteToCurrentWindow(',
  )
  assert.match(commit, /PromoteDetachedIntoEmbedder/)
  assert.match(commit, /NotifyCurrentWindowTabMutationAck/)
  assert.match(commit, /NotifyCurrentWindowWebContentsChanged/)
  assert.match(commit, /PostTask/)
})

// ---------------------------------------------------------------------------
// 7. Preload bridge + opt-out parity with the chat-surface warmup.
// ---------------------------------------------------------------------------

test('preload exposes the generation-aware warm-surface bridge and env opt-in', () => {
  const preload = readRepoFile('src/preload/lib/browser-shell.ts')
  assert.match(preload, /warmNewtabSurface: \{/)
  assert.match(preload, /isDisabled: \(\) => isWarmNewtabSurfaceDisabled\(process\.env\)/)
  assert.match(preload, /stagePresentationSeedSync/)
  assert.match(preload, /ipcRenderer\.sendSync\([\s\S]*WARM_NEWTAB_STAGE_PRESENTATION_SEED_CHANNEL/)
  assert.match(preload, /notifyAvailability/)
  assert.match(preload, /WarmNewtabAvailabilityPayload/)
  assert.match(preload, /onPromotionRejected/)
  assert.match(preload, /WARM_NEWTAB_PROMOTION_REJECTED_CHANNEL/)
  assert.doesNotMatch(preload, /notifyAdoptResult|onAdoptRequest/)
  assert.match(preload, /onBurstStarted/)
  assert.match(preload, /onBurstSettled/)

  const runtime = readRepoFile('src/renderer/features/tabs/hooks/use-contentview-runtime.ts')
  const optimisticRuntimePatch = sliceBetween(
    runtime,
    'const applyOptimisticNewtabRuntimePatch',
    'const setDefaultChatPermissions',
  )
  assertOrder(optimisticRuntimePatch, [
    'currentNewtabPresentationSeedRef.current = optimisticPresentationSeed',
    'stagePresentationSeedSync',
    'staleKeeper.dispose()',
    'notifyAvailability',
  ], 'optimistic runtime defaults reach main before stale warm-surface cleanup')

  const main = readRepoFile('src/main/index.ts')
  const settle = sliceBetween(
    main,
    'function settlePendingNewTabShortcutBurst',
    'function scheduleNativeBlankBrowserTabShortcut',
  )
  assert.match(settle, /WARM_NEWTAB_BURST_SETTLED_CHANNEL/)
  const schedule = sliceBetween(
    main,
    'function scheduleNativeBlankBrowserTabShortcut',
    'function resolveDownloadScopeForWindow',
  )
  assert.match(schedule, /WARM_NEWTAB_BURST_STARTED_CHANNEL/)
  assert.match(schedule, /warmRefillHoldId/)
  assert.match(schedule, /createNativeBlankBrowserTabs\(window, 1, \{/)

  const shared = readRepoFile('src/shared/tabs/warm-newtab-surface.ts')
  assert.match(shared, /WARM_NEWTAB_BURST_STARTED_CHANNEL/)
  assert.match(shared, /WARM_NEWTAB_SURFACE_DISABLE_ENV = 'RADIUS_DISABLE_WARM_NEWTAB_SURFACE'/)
  assert.match(shared, /WARM_NEWTAB_SURFACE_ENABLE_ENV = 'RADIUS_ENABLE_WARM_NEWTAB_SURFACE'/)
  assert.match(shared, /WARM_NEWTAB_SURFACE_ENABLE_ENV\] !== '1'/)
  // ~100ms hidden preparation budget; never a Cmd+T fallback timer.
  assert.match(shared, /WARM_NEWTAB_ADOPT_ACK_TIMEOUT_MS = 100/)
  assert.doesNotMatch(shared, /ADOPT_REQUEST_FALLBACK_TIMEOUT/)

  const keeper = readRepoFile('src/shared/browser-runtime/warm-newtab-surface.ts')
  assert.match(keeper, /IDLE_REFILL_QUIET_MS = 2_000/)
  assert.match(keeper, /INITIAL_PREWARM_IDLE_TIMEOUT_MS = 1_500/)
  assert.match(keeper, /private prepareRecord/)
  assert.match(keeper, /claimPromotedSurface/)
  const replacementScheduler = sliceBetween(
    keeper,
    'function defaultScheduleIdle',
    'function payloadAdoptId',
  )
  assert.doesNotMatch(replacementScheduler, /timeout:/)
  assert.match(keeper, /this\.cancelScheduledSpawn\?\.\(\)/)
})
