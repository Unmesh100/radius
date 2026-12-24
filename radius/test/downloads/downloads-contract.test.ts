import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const repoRoot = resolve(import.meta.dirname, '../..')

function readSource(relativePath: string): string {
  return readFileSync(resolve(repoRoot, relativePath), 'utf8')
}

function resolveElectronSource(relativePath: string): string {
  const configuredSrcRoot = process.env.LOCAL_ELECTRON_SRC_ROOT?.trim()
  if (configuredSrcRoot) {
    return resolve(configuredSrcRoot, 'electron', relativePath)
  }
  return resolve(repoRoot, '../electron-dev/src/electron', relativePath)
}

test('preload exposes the complete downloads API', () => {
  const source = readSource('src/preload/lib/browser-shell.ts')

  for (const method of [
    'list',
    'cancel',
    'pause',
    'resume',
    'showInFolder',
    'open',
    'remove',
    'clear',
    'getFileIcon',
    'showNativePopover',
    'closeNativePopover',
    'showWarning',
    'isNativeAvailable',
    'getTestActionLog',
    'clearTestActionLog',
    'onDownloadUpdated',
    'onDownloadRemoved',
    'onDownloadEvent',
    'onNativeCleared',
    'onNativeViewAll',
    'onNativePopoverClosed',
  ]) {
    assert.match(source, new RegExp(`${method}:`))
  }
})

test('downloads handlers are registered at startup', () => {
  const mainSource = readSource('src/main/index.ts')
  assert.match(mainSource, /registerDownloadsForAllProfiles\(profileRegistry\)/)
  assert.match(mainSource, /registerDownloadsHandlers\(\{\s*resolveScopeForWindow: resolveDownloadScopeForWindow,\s*\}\)/)
})

test('download recencies are scoped to the owning profile partition', () => {
  const mainSource = readSource('src/main/index.ts')
  const serviceSource = readSource('src/main/features/downloads/download-service.ts')
  const handlersSource = readSource('src/main/features/downloads/downloads.ts')
  const sessionSource = readSource('src/main/features/downloads/session.ts')
  const privateBrowsingSource = readSource('src/main/features/private-browsing/private-browsing.ts')
  const nativePopoverSource = readSource('src/main/features/downloads/native-downloads-popover-router.ts')

  assert.match(mainSource, /function resolveDownloadScopeForWindow/)
  assert.match(mainSource, /resolveBrowserShellProfileForWindow\(window\)\?\.partition/)
  assert.match(serviceSource, /private readonly recordScopes = new Map<string, string>\(\)/)
  assert.match(serviceSource, /installSession\(ses: Session, scopeId: string\)/)
  assert.match(serviceSource, /list\(scopeId\?: string \| null\)/)
  assert.match(serviceSource, /clear\(scopeId\?: string \| null\)/)
  assert.match(serviceSource, /this\.resolveWindowScope\(window\) === scopeId/)
  assert.match(handlersSource, /downloadService\.list\(scopeForSender\(event\.sender\)\)/)
  assert.match(handlersSource, /downloadService\.clear\(scopeForSender\(event\.sender\)\)/)
  assert.match(sessionSource, /registerDownloadsForSession\(session\.fromPartition\(profile\.partition\), profile\.partition\)/)
  assert.match(privateBrowsingSource, /registerDownloadsForSession\(privateSession, profile\.partition\)/)
  assert.match(nativePopoverSource, /activeScopeId/)
  assert.match(nativePopoverSource, /downloadService\s*\.\s*list\(this\.activeScopeId\)/)
  assert.match(nativePopoverSource, /downloadService\.clear\(this\.activeScopeId\)/)
})

test('default browser downloads leave file destination management to Chromium', () => {
  const source = readSource('src/main/features/downloads/download-service.ts')

  assert.doesNotMatch(source, /function resolveDownloadsDirectory\(\)/)
  assert.doesNotMatch(source, /function resolveUniqueDownloadPath\(/)
  assert.doesNotMatch(source, /BSHELL_DOWNLOADS_DIR/)
  assert.doesNotMatch(source, /setSavePath\(/)
  assert.match(source, /this\.spaceDestination\.apply\(item, directory\)/)
  assert.match(source, /ses\.getDownloadPrefs\(\)\.promptForDownload/)
  assert.match(source, /item\.setSaveDialogOptions\(/)
  assert.ok(source.indexOf('this.spaceDestination.apply') < source.indexOf("if (typeof snapshotSession.getDownloadSnapshots === 'function') return"))
})

test('download history stays on Chromium WebUI, not a Radius Core page', () => {
  const directCatalogPath = resolve(repoRoot, 'src/main/lib/internal-pages/register-internal-pages.ts')
  const buildScriptSource = readSource('scripts/build-internal-pages.cjs')
  const radiusCoreSurfacesSource = readSource('src/shared/radius-core-surfaces/surfaces.json')
  const radiusCoreCapabilitiesSource = readSource('src/shared/radius-core-surfaces/capabilities.json')
  const downloadsPagePath = resolve(repoRoot, 'src/renderer/internal-pages/downloads/main.tsx')

  assert.equal(existsSync(directCatalogPath), false)
  assert.equal(existsSync(downloadsPagePath), false)
  assert.match(buildScriptSource, /radius-core-surfaces/)
  assert.doesNotMatch(buildScriptSource, /DOWNLOADS_PAGE|contracts\/downloads|(?:export\s+)?const\s+INTERNAL_PAGES\s*=/)
  assert.doesNotMatch(radiusCoreSurfacesSource, /"name": "downloads"/)
  assert.doesNotMatch(radiusCoreSurfacesSource, /"sourcePage": "downloads"/)
  assert.doesNotMatch(radiusCoreSurfacesSource, /"radius\.downloads"/)
  assert.doesNotMatch(radiusCoreCapabilitiesSource, /"downloads\./)
})

test('download records expose authoritative snapshot state', () => {
  const typesSource = readSource('src/shared/downloads/types.ts')
  const serviceSource = readSource('src/main/features/downloads/download-service.ts')
  const hookSource = readSource('src/renderer/features/downloads/hooks/useDownloadsHistory.ts')
  const presentationServiceSource = readSource(
    'src/renderer/features/downloads/renderer-downloads-presentation-service.ts',
  )
  const visibilitySource = readSource('src/shared/downloads/visibility.ts')

  assert.match(typesSource, /DownloadSnapshotState = 'active' \| 'paused' \| 'completed' \| 'cancelled' \| 'interrupted' \| 'failed'/)
  assert.match(typesSource, /progress: DownloadProgress/)
  assert.match(typesSource, /DownloadLifecycleStage/)
  assert.match(typesSource, /DownloadEventType/)
  assert.match(typesSource, /capabilities: DownloadCapabilities/)
  assert.match(typesSource, /identity\?: DownloadIdentity/)
  assert.match(typesSource, /source\?: DownloadSource/)
  assert.match(typesSource, /safety\?: DownloadSafety/)
  assert.match(typesSource, /completedAt\?: number/)
  assert.match(typesSource, /importedAt\?: number/)
  assert.match(serviceSource, /getDownloadSnapshots/)
  assert.match(serviceSource, /getDownloadSnapshots\?\.\(\{ rich: true \}\)/)
  assert.match(serviceSource, /download-snapshot-updated/)
  assert.match(serviceSource, /download-event/)
  assert.match(serviceSource, /DOWNLOADS_EVENT/)
  assert.match(serviceSource, /importedDownloadHistoryAtMs/)
  assert.match(serviceSource, /normalizeSnapshot/)
  assert.match(serviceSource, /lifecycleStage/)
  assert.match(serviceSource, /markWarningDecision/)
  assert.match(serviceSource, /statusFromSnapshotState/)
  assert.match(serviceSource, /session\.openDownload\(id\)/)
  assert.match(visibilitySource, /item\.state === 'active' \|\| item\.state === 'paused'/)
  assert.match(visibilitySource, /DOWNLOADS_TRAY_RECENCY_MS = 24 \* 60 \* 60 \* 1000/)
  assert.match(visibilitySource, /DOWNLOADS_BUTTON_COMPLETED_AFFORDANCE_MS = DOWNLOADS_TRAY_RECENCY_MS/)
  assert.match(visibilitySource, /return getVisibleTrayDownloads\(downloads, now, 1\)\.length > 0/)
  assert.match(presentationServiceSource, /activeDownload\.progress\.fraction/)
  assert.doesNotMatch(presentationServiceSource, /from 'react'/)
  assert.match(hookSource, /useSyncExternalStore/)
  assert.match(hookSource, /rendererDownloadsPresentationService/)
  assert.doesNotMatch(hookSource, /useState/)
  assert.doesNotMatch(presentationServiceSource, /receivedBytes\s*<\s*item\.totalBytes/)
})

test('native item eviction preserves terminal downloads for tray recency', () => {
  const serviceSource = readSource('src/main/features/downloads/download-service.ts')

  assert.match(serviceSource, /download-snapshot-removed'[\s\S]*?this\.handleNativeSnapshotRemoved\(payload\.id\)/)
  assert.match(serviceSource, /private handleNativeSnapshotRemoved\(id: string\): void/)
  assert.match(
    serviceSource,
    /if \(!record \|\| !isTerminalDownload\(record\)\) \{[\s\S]*?this\.removeLocalRecord\(id\)[\s\S]*?return[\s\S]*?\}/,
  )
  assert.match(serviceSource, /this\.recordSessions\.delete\(id\)[\s\S]*?this\.recordItems\.delete\(id\)/)
  assert.match(serviceSource, /if \(!success && this\.recordItems\.has\(id\)\) return false/)
  assert.match(serviceSource, /if \(session\.openDownload\(id\)\) return true[\s\S]*?shell\.openPath\(target\)/)
})

test('electron download snapshot observers unregister before self-removal', (t) => {
  const sessionCcPath = resolve(repoRoot, '../electron-dev/src/electron/shell/browser/api/electron_api_session.cc')
  if (!existsSync(sessionCcPath)) {
    t.skip('Electron fork source checkout is not present.')
    return
  }

  const sessionSource = readFileSync(sessionCcPath, 'utf8')
  assert.match(
    sessionSource,
    /void OnDownloadRemoved\(download::DownloadItem\* item\) override \{[\s\S]*?item->RemoveObserver\(this\);[\s\S]*?session_->OnDownloadSnapshotRemoved\(id\);/,
  )
  assert.match(
    sessionSource,
    /void OnDownloadDestroyed\(download::DownloadItem\* item\) override \{[\s\S]*?item->RemoveObserver\(this\);[\s\S]*?session_->OnDownloadSnapshotDestroyed\(id\);/,
  )
})

test('electron fork exposes rich download snapshot and event plumbing', (t) => {
  const sessionCcPath = resolve(repoRoot, '../electron-dev/src/electron/shell/browser/api/electron_api_session.cc')
  const snapshotCcPath = resolve(repoRoot, '../electron-dev/src/electron/shell/browser/api/electron_api_download_snapshot.cc')
  const delegateCcPath = resolve(repoRoot, '../electron-dev/src/electron/shell/browser/electron_download_manager_delegate.cc')
  if (!existsSync(sessionCcPath) || !existsSync(snapshotCcPath) || !existsSync(delegateCcPath)) {
    t.skip('Electron fork source checkout is not present.')
    return
  }

  const sessionSource = readFileSync(sessionCcPath, 'utf8')
  const snapshotSource = readFileSync(snapshotCcPath, 'utf8')
  const delegateSource = readFileSync(delegateCcPath, 'utf8')

  assert.match(sessionSource, /Emit\("download-event"/)
  for (const eventType of [
    'download-created',
    'download-target-determined',
    'download-danger-prompted',
    'download-completion-pending',
    'download-completed',
    'download-opened',
    'download-history-changed',
  ]) {
    assert.match(sessionSource, new RegExp(eventType))
  }
  for (const field of [
    'identity',
    'source',
    'response',
    'file',
    'lifecycle',
    'safety',
    'timeRemainingSeconds',
    'receivedSlices',
  ]) {
    assert.match(snapshotSource, new RegExp(field))
  }
  assert.match(delegateSource, /payload\.Set\("downloadId"/)
  assert.match(delegateSource, /payload\.Set\("downloadGuid"/)
})

test('electron native Save Image As prompts for regular image URLs', (t) => {
  const contextMenuPath = resolveElectronSource('shell/browser/ui/content_view_context_menu_mac.mm')
  const downloadDelegatePath = resolveElectronSource('shell/browser/electron_download_manager_delegate.cc')
  const perWebContentsClientPath = resolveElectronSource('shell/browser/api/per_web_contents_client.h')
  const contentsViewHostPath = resolveElectronSource('shell/browser/api/electron_api_contents_view_host.cc')
  const webContentsHolderPath = resolveElectronSource('shell/browser/api/electron_api_web_contents_holder.cc')
  const fileDialogPath = resolveElectronSource('shell/browser/ui/file_dialog_mac.mm')
  if (
    !existsSync(contextMenuPath) ||
    !existsSync(downloadDelegatePath) ||
    !existsSync(perWebContentsClientPath) ||
    !existsSync(contentsViewHostPath) ||
    !existsSync(webContentsHolderPath) ||
    !existsSync(fileDialogPath)
  ) {
    t.skip('Electron fork source checkout is not present.')
    return
  }

  const contextMenuSource = readFileSync(contextMenuPath, 'utf8')
  const downloadDelegateSource = readFileSync(downloadDelegatePath, 'utf8')
  const perWebContentsClientSource = readFileSync(perWebContentsClientPath, 'utf8')
  const contentsViewHostSource = readFileSync(contentsViewHostPath, 'utf8')
  const webContentsHolderSource = readFileSync(webContentsHolderPath, 'utf8')
  const fileDialogSource = readFileSync(fileDialogPath, 'utf8')
  assert.match(contextMenuSource, /#include "third_party\/blink\/public\/common\/loader\/network_utils\.h"/)
  assert.match(
    contextMenuSource,
    /void SaveImageAs\(content::WebContents\* web_contents,[\s\S]*?params\.src_url\.is_empty\(\)[\s\S]*?render_frame_host->SaveImageAt\(params\.x, params\.y\);[\s\S]*?blink::network_utils::ImageAcceptHeader\(\)[\s\S]*?web_contents->SaveFrameWithHeaders\([\s\S]*?params\.src_url,[\s\S]*?params\.suggested_filename,[\s\S]*?render_frame_host, \/\*is_subresource=\*\/true\);[\s\S]*?\}/,
  )
  assert.match(
    contextMenuSource,
    /case kSaveImageAs:[\s\S]*?SaveImageAs\(web_contents_, render_frame_host_, params_\);[\s\S]*?break;/,
  )
  assert.doesNotMatch(
    contextMenuSource,
    /case kSaveImageAs:[\s\S]{0,160}?SaveImageAt\(params_\.x, params_\.y\)/,
  )
  assert.match(
    downloadDelegateSource,
    /TARGET_DISPOSITION_PROMPT\) \{[\s\S]*?cv_client->RequestPromptedDownloadTarget\([\s\S]*?OnPromptedDownloadTargetResolved/,
  )
  assert.match(
    perWebContentsClientSource,
    /virtual void RequestPromptedDownloadTarget\(/,
  )
  assert.match(
    contentsViewHostSource,
    /ContentsViewHost::RequestPromptedDownloadTarget[\s\S]*?client_->OnDownloadWillBegin\(/,
  )
  assert.match(
    webContentsHolderSource,
    /WebContentsHolder::RequestPromptedDownloadTarget[\s\S]*?client_->OnDownloadWillBegin\(wc_id_/,
  )
  assert.match(
    downloadDelegateSource,
    /OnPromptedDownloadTargetResolved[\s\S]*?if \(cancel\)[\s\S]*?DOWNLOAD_INTERRUPT_REASON_USER_CANCELED/,
  )
  assert.match(
    downloadDelegateSource,
    /OnPromptedDownloadTargetResolved[\s\S]*?if \(!save_path\.empty\(\)\)[\s\S]*?target_info\.target_path = path/,
  )
  assert.match(
    downloadDelegateSource,
    /OnPromptedDownloadTargetResolved[\s\S]*?ContinueDownloadTargetResolution\(download, std::move\(download_callback\)\)/,
  )
  assert.match(
    downloadDelegateSource,
    /void ElectronDownloadManagerDelegate::OnDownloadPathGenerated[\s\S]*?file_dialog::ShowSaveDialog\(settings, std::move\(dialog_promise\)\)/,
  )
  assert.match(
    perWebContentsClientSource,
    /virtual NativeWindow\* GetEmbedderNativeWindow\(\) const/,
  )
  assert.match(
    downloadDelegateSource,
    /if \(!window && per_web_contents_client\)[\s\S]*?window = per_web_contents_client->GetEmbedderNativeWindow\(\)/,
  )
  assert.match(
    downloadDelegateSource,
    /const bool offscreen = web_preferences && web_preferences->IsOffscreen\(\)/,
  )
  assert.match(
    fileDialogSource,
    /beginSheetModalForWindow:window/,
  )
})

test('electron Chrome downloads WebUI retains terminal rows after native item eviction', (t) => {
  const webuiCcPath = resolve(repoRoot, '../electron-dev/src/electron/shell/browser/ui/webui/electron_downloads_ui.cc')
  const webuiHeaderPath = resolve(repoRoot, '../electron-dev/src/electron/shell/browser/ui/webui/electron_downloads_ui.h')
  const sessionCcPath = resolve(repoRoot, '../electron-dev/src/electron/shell/browser/api/electron_api_session.cc')
  if (!existsSync(webuiCcPath) || !existsSync(webuiHeaderPath) || !existsSync(sessionCcPath)) {
    t.skip('Electron fork source checkout is not present.')
    return
  }

  const webuiSource = readFileSync(webuiCcPath, 'utf8')
  const webuiHeader = readFileSync(webuiHeaderPath, 'utf8')
  const sessionSource = readFileSync(sessionCcPath, 'utf8')

  assert.match(webuiSource, /webui::SetupWebUIDataSource\(source, kDownloadsResources,\s*IDR_DOWNLOADS_DOWNLOADS_HTML\)/)
  assert.match(webuiSource, /class ElectronDownloadsPageHandler[\s\S]*downloads::mojom::PageHandler/)
  assert.match(webuiHeader, /void RetainDownloadForDownloadsWebUI\(content::BrowserContext\* browser_context,\s*download::DownloadItem\* item\)/)
  assert.match(webuiSource, /using RetainedDownloadsById = std::map<uint32_t, history::DownloadRow>/)
  assert.match(webuiSource, /CreateDownloadData\(\s*ElectronBrowserContext\* browser_context,\s*const history::DownloadRow& row\)/)
  assert.match(webuiSource, /RetainDownloadForDownloadsWebUI\(browser_context_, download_item\)/)
  assert.match(webuiSource, /RetainedDownloadRowsForDownloadsWebUI\(\s*browser_context_\)/)
  assert.match(webuiSource, /page_->InsertItems\(0, std::move\(data\)\)/)
  assert.match(sessionSource, /RetainDownloadForDownloadsWebUI\(\s*content::DownloadItemUtils::GetBrowserContext\(item\), item\)/)
  assert.match(sessionSource, /SuppressDownloadRetainForDownloadsWebUI\(browser_context\(\),\s*numeric_id\)/)
})

test('electron Chrome downloads WebUI uses contentview product branding for its toolbar logo', (t) => {
  const webuiCcPath = resolve(repoRoot, '../electron-dev/src/electron/shell/browser/ui/webui/electron_downloads_ui.cc')
  const toolbarHtmlPath = resolve(repoRoot, '../electron-dev/src/chrome/browser/resources/downloads/toolbar.html.ts')
  const toolbarTsPath = resolve(repoRoot, '../electron-dev/src/chrome/browser/resources/downloads/toolbar.ts')
  const toolbarCssPath = resolve(repoRoot, '../electron-dev/src/chrome/browser/resources/downloads/toolbar.css')
  if (!existsSync(webuiCcPath) || !existsSync(toolbarHtmlPath) || !existsSync(toolbarTsPath) || !existsSync(toolbarCssPath)) {
    t.skip('Electron fork source checkout is not present.')
    return
  }

  const webuiSource = readFileSync(webuiCcPath, 'utf8')
  const toolbarHtml = readFileSync(toolbarHtmlPath, 'utf8')
  const toolbarTs = readFileSync(toolbarTsPath, 'utf8')
  const toolbarCss = readFileSync(toolbarCssPath, 'utf8')

  assert.match(webuiSource, /#include "shell\/browser\/web_contents_preferences\.h"/)
  assert.match(webuiSource, /DownloadsBranding GetDownloadsBranding\(content::WebContents\* web_contents\)/)
  assert.match(webuiSource, /prefs->GetSettingsBrandName\(\)/)
  assert.match(webuiSource, /prefs->GetSettingsBrandLogo\(\)/)
  assert.match(webuiSource, /source->AddString\("downloadsProductLogoAlt", branding\.product_name\)/)
  assert.match(webuiSource, /source->AddString\("downloadsProductLogoUrl", branding\.logo_url\)/)
  assert.match(webuiSource, /source->AddString\("downloadsProductLogoSrcSet", branding\.logo_srcset\)/)
  assert.match(webuiSource, /CreateAndAddElectronDownloadsDataSource\(\s*browser_context, web_ui->GetWebContents\(\)\)/)
  assert.match(toolbarHtml, /slot="product-logo"/)
  assert.match(toolbarHtml, /id="downloadsProductLogo"/)
  assert.match(toolbarHtml, /computeProductLogoUrl_\(\)/)
  assert.match(toolbarHtml, /computeProductLogoSrcSet_\(\)/)
  assert.match(toolbarTs, /loadTimeData\.valueExists\('downloadsProductLogoUrl'\)/)
  assert.match(toolbarTs, /DEFAULT_PRODUCT_LOGO_URL = 'chrome:\/\/theme\/current-channel-logo@1x'/)
  assert.match(toolbarCss, /\.downloads-product-logo/)
  assert.match(toolbarCss, /object-fit: contain/)
})

test('downloads route and view-all action use the native Chrome downloads WebUI', () => {
  const urlsSource = readSource('src/shared/internal-pages/urls.ts')
  const runtimeSource = readSource('src/renderer/features/tabs/hooks/use-contentview-runtime.ts')
  const triggerSource = readSource('src/renderer/features/downloads/components/DownloadsTrigger.tsx')

  assert.match(urlsSource, /CHROME_DOWNLOADS_URL = 'chrome:\/\/downloads'/)
  assert.match(urlsSource, /DOWNLOADS_URL = CHROME_DOWNLOADS_URL/)
  assert.doesNotMatch(urlsSource, /buildRadiusCoreExtensionSurfaceUrl\('downloads'/)
  assert.match(runtimeSource, /resolveInternalPageAlias\(target\)/)
  assert.match(runtimeSource, /toUserFacingInternalPageUrl\(projectedObservedUrl\)/)
  assert.match(triggerSource, /addTab\(CHROME_DOWNLOADS_URL\)/)
  assert.doesNotMatch(triggerSource, /isDownloadsUrl/)
  assert.doesNotMatch(triggerSource, /isViewingDownloadsPage/)
  assert.match(urlsSource, /return `\$\{CHROME_DOWNLOADS_URL\}/)
})

test('tab manager answers download warning prompts', () => {
  const source = readSource('src/renderer/features/tabs/runtime/tab-manager.ts')

  assert.match(source, /function downloadWarningKindFromPromptKind/)
  assert.match(source, /kind === 'download-dangerous'/)
  assert.match(source, /kind === 'download-insecure'/)
  assert.match(source, /kind === 'download-mixed-content'/)
  assert.match(source, /window\.browserShell\?\.downloads\?\.showWarning/)
  assert.match(source, /downloadId: stringFromPayload\(payload, 'downloadId'\)/)
  assert.match(source, /downloadGuid: stringFromPayload\(payload, 'downloadGuid'\)/)
  assert.match(source, /prompt\.respond\?\.\(\{ keep: response\?\.action === 'keep' \}\)/)
  assert.match(source, /respondToDownloadWarningPrompt\(prompt, payload\)/)
})

test('native downloads refresh file icons after downloads finish', () => {
  const source = readSource('src/main/features/downloads/native-downloads-popover-router.ts')
  const nativeSource = readSource('native/macos-downloads/src/macos_downloads_bridge.mm')
  const devPreviewSource = readSource('src/main/features/downloads/dev-native-downloads-preview.ts')

  assert.match(source, /async resolveFileIconDataUrl/)
  assert.match(source, /isActiveDownload\(item\)/)
  assert.match(source, /downloadService\.getFileIconDataUrl\(item\.id, this\.activeScopeId\)/)
  assert.match(source, /canResume: item\.capabilities\.canResume/)
  assert.match(source, /const downloads = await this\.buildNativeItems\(recent\)/)
  assert.match(nativeSource, /orderedDownloadStatuses/)
  assert.match(nativeSource, /DownloadsHoverIconButtonView/)
  assert.match(nativeSource, /makeFinderIconButton/)
  assert.match(nativeSource, /showDownloadsPreviewWindow/)
  assert.match(nativeSource, /closeDownloadsPreviewWindow/)
  assert.match(nativeSource, /statuses addObject:NativeString\(dl\[@"status"\], @"completed"\)/)
  assert.match(nativeSource, /newStatus = NativeString\(downloads\[i\]\[@"status"\], @"completed"\)/)
  for (const status of ['progressing', 'paused', 'completed', 'cancelled', 'interrupted', 'failed']) {
    assert.match(devPreviewSource, new RegExp(`status: '${status}'`))
  }
})

test('native downloads preserve AppKit content positioning when the popover updates', () => {
  const source = readSource('native/macos-downloads/src/macos_downloads_bridge.mm')
  const updateSource = source.match(/- \(BOOL\)updateWithSnapshotJson:\(NSString\*\)snapshotJson \{[\s\S]*?\n\}/)?.[0]

  assert.ok(updateSource)
  assert.match(updateSource, /self\.popover\.contentSize = NSMakeSize\(contentWidth, contentHeight\)/)
  assert.doesNotMatch(updateSource, /contentViewController\.view\.frame\s*=/)
  assert.doesNotMatch(updateSource, /contentViewController\.view\s+setFrame(?:Origin)?:/)
})

test('native downloads share preview rendering without sharing preview state or actions', () => {
  const source = readSource('native/macos-downloads/src/macos_downloads_bridge.mm')
  const show = source.match(/- \(BOOL\)showWithSnapshotJson:[^\n]+\{[\s\S]*?\n\}/)?.[0]
  const preview = source.match(/- \(void\)renderPreviewWindow \{[\s\S]*?\n\}/)?.[0]

  assert.ok(show)
  assert.ok(preview)
  assert.match(show, /\[self rebuildContent\]/)
  assert.match(preview, /\[self rebuildContent\]/)
  assert.match(source, /\[DownloadsPopoverController previewController\] showPreviewWindowWithSnapshotJson/)
  assert.doesNotMatch(source, /\[DownloadsPopoverController sharedController\] showPreviewWindowWithSnapshotJson/)
  assert.match(source, /instance\.previewOnly = YES/)
  assert.match(source, /if \(!self\.previewOnly\) EmitAction\(action\)/)
  assert.match(source, /row\.previewOnly = self\.previewOnly/)
  assert.match(show, /self\.popover\.appearance = targetWindow\.effectiveAppearance/)
})

test('native downloads expose completed files as AppKit file drags', () => {
  const typesSource = readSource('src/shared/downloads/types.ts')
  const routerSource = readSource('src/main/features/downloads/native-downloads-popover-router.ts')
  const nativeSource = readSource('native/macos-downloads/src/macos_downloads_bridge.mm')

  assert.match(typesSource, /filePath\?: string/)
  assert.match(routerSource, /item\.capabilities\.canOpen[\s\S]*?item\.file\?\.targetPath/)
  assert.match(routerSource, /\.\.\.\(filePath \? \{ filePath \} : \{\}\)/)
  assert.match(nativeSource, /DownloadRowView : NSView <NSDraggingSource>/)
  assert.match(nativeSource, /- \(NSView\*\)hitTest:\(NSPoint\)point/)
  assert.match(nativeSource, /ViewIsDescendantOfView\(hitView, self\.showInFinderButton\)/)
  assert.match(nativeSource, /ViewIsDescendantOfView\(hitView, self\.pauseResumeButton\)/)
  assert.match(nativeSource, /ViewIsDescendantOfView\(hitView, self\.cancelButton\)/)
  assert.match(nativeSource, /fileExistsAtPath:self\.filePath isDirectory:&isDirectory/)
  assert.match(nativeSource, /initWithPasteboardWriter:fileURL/)
  assert.match(nativeSource, /beginDraggingSessionWithItems:@\[ draggingItem \]/)
  assert.match(nativeSource, /sourceOperationMaskForDraggingContext/)
  assert.match(nativeSource, /if \(_didStartDrag\) return;/)
})
