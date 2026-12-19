// Must be the first import: installs `error` listeners on stdout/stderr
// before anything else can log, so a Ctrl+C teardown that closes the
// parent pipe doesn't surface as an EPIPE uncaught exception popup.
import '@main/lib/swallow-stdio-epipe'
// Strips and blocks JS listeners for synchronous fatal signals (SIGTRAP &
// co.) that would turn native traps into event-loop livelocks instead of
// crashes — install before any dependency can register one.
import '@main/lib/observability/fatal-signal-guard-install'
import { spaceContextMenuItems } from '@main/features/profiles/space-context-menu'
import { confirmSpaceDeletion } from '@main/features/profiles/space-deletion'
import { deleteProfileAndSpaces } from '@main/features/profiles/profile-deletion'
import { removeQueuedProfileStorage } from '@main/features/profiles/profile-storage-removal'
import { forgetDeletedProfileImports } from '@main/features/settings/import-data/profile-import-cleanup'
import { addMissingTabsToLiveWindow, setLiveSpaceTabAdder } from '@main/features/settings/import-data/space-live-tabs'
import { showNativeBrowserDialog } from '@main/features/dialogs/native-browser-dialog'
import { openSpaceThemeEditor } from '@main/features/profiles/space-theme-editor'
import { openSpaceIconEditor } from '@main/features/profiles/space-icon-editor'
import { applyGeneralRuntimeSettings, initializeGeneralRuntimeSettings } from '@main/features/settings/general-runtime-settings'
import { commitSpaceProfileChange } from '@main/features/profiles/registry/change-space-profile'
import { getSpaceDownloadSettings } from '@main/features/settings/space-download-settings'
import { downloadService } from '@main/features/downloads/download-service'
import { configureSpaceSettingsTabCounts } from '@main/features/settings/space-settings-snapshot'
import { defaultSpaceLook, parseSpaceLook, spaceLookAccent } from '@shared/profiles/space-look'
import { nuxLegalDocumentUrl } from '@shared/nux/legal-document'

import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { release as osRelease } from 'node:os'
import { textFileRevision, writeBrowserShellTextFile } from '@main/lib/files/write-text-file'
import { existsSync, mkdirSync, promises as fsPromises, readFileSync, writeFileSync, type Dirent, type Stats } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'

import { app, autoUpdater as nativeAutoUpdater, BrowserWindow, Menu, dialog, ipcMain, nativeImage, nativeTheme, screen, session, shell, webContents as webContentsModule, type IpcMainEvent, type Rectangle, type SaveDialogOptions, type WebContents } from 'electron'
import { configureDevelopmentKeychain } from '@main/lib/development-keychain'
import { electronClipboard } from '@main/lib/electron-clipboard'
import { writeJsonAtomic, writeUtf8File } from '@main/lib/encoding/safe-utf8'
import {
  registerFilePreviewProtocolForProfile,
  registerFilePreviewProtocolForProfiles,
} from '@main/features/files/file-preview-protocol'
import { registerRadiusWebUiSchemeBeforeReady } from '@main/features/radius-webui-resource-bundles/register-scheme'
import { startRadiusAutomationServer, stopRadiusAutomationServer } from '@main/features/automation/automation-server'
import { replyToChatPermission } from '@main/lib/chat/chat-permission-reply'
import { localElectronDisabledBlinkFeatures } from '@main/lib/local-electron-blink-workarounds'
import { metadataForNativeTabCreation } from './browser-runtime/tab-creation-policy'
import { focusSelectedSpaceTab } from './features/profiles/window-manager/focus-selected-space-tab'

// Before app readiness or session creation: direct dev launches must not read
// real Keychain items created by earlier ad-hoc reproduction builds.
configureDevelopmentKeychain(app, process.env, process.platform)
registerRadiusWebUiSchemeBeforeReady()

const execFileAsync = promisify(execFile)

const browserShellUserDataDir = process.env.BROWSER_SHELL_USER_DATA_DIR?.trim()
if (browserShellUserDataDir) {
  const resolvedUserDataDir = resolve(browserShellUserDataDir)
  mkdirSync(resolvedUserDataDir, { recursive: true })
  app.setPath('userData', resolvedUserDataDir)
} else if (app.isPackaged) {
  // Keep the pre-Radius data directory so the product rename does not strand
  // existing profiles, sessions, credentials, or encrypted browser data.
  app.setPath('userData', join(app.getPath('appData'), 'Radius'))
}

const RADIUS_ENABLED_CHROMIUM_FEATURES = [
  'ExperimentalOmniboxLabs',
  'AIPromptAPI',
] as const
const RADIUS_ENABLED_BLINK_FEATURES = ['AIPromptAPI'] as const

function configureDevElectronSecurityWarningNoise(): void {
  if (app.isPackaged) return
  if (process.env.ELECTRON_ENABLE_SECURITY_WARNINGS?.trim()) return

  process.env.ELECTRON_DISABLE_SECURITY_WARNINGS ||= 'true'
}

function appendUniqueCommaSeparatedSwitch(name: string, values: readonly string[]): void {
  const current = app.commandLine.getSwitchValue(name)
  const nextValues = new Set(
    current
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  )
  for (const value of values) nextValues.add(value)
  app.commandLine.appendSwitch(name, [...nextValues].join(','))
}

function configureLocalElectronBlinkWorkarounds(): void {
  if (app.isPackaged) return
  if (!process.env.RADIUS_ELECTRON_EXEC_PATH?.trim()) return
  if (process.env.RADIUS_DISABLE_LOCAL_ELECTRON_BLINK_WORKAROUNDS === '1') return

  const disabledFeatures = localElectronDisabledBlinkFeatures(process.versions.chrome)
  if (disabledFeatures.length === 0) return

  // Only apply workarounds whose Blink flags exist in this Chromium version.
  appendUniqueCommaSeparatedSwitch(
    'disable-blink-features',
    disabledFeatures,
  )
}

configureDevElectronSecurityWarningNoise()
configureLocalElectronBlinkWorkarounds()
appendUniqueCommaSeparatedSwitch('enable-features', RADIUS_ENABLED_CHROMIUM_FEATURES)
appendUniqueCommaSeparatedSwitch('enable-blink-features', RADIUS_ENABLED_BLINK_FEATURES)
if (process.env.RADIUS_DEBUG_INPUT_ROUTING === '1') {
  app.commandLine.appendSwitch('enable-logging', 'stderr')
  app.commandLine.appendSwitch('v', '1')
}
if (!app.isPackaged && process.env.RADIUS_REMOTE_DEBUG_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', process.env.RADIUS_REMOTE_DEBUG_PORT)
}
app.commandLine.appendSwitch('enable-web-bluetooth')

const RADIUS_WEBAUTHN_KEYCHAIN_ACCESS_GROUP = 'B4BHNQSDZ5.com.inspector.radiusbrowser.webauthn'

function startupDebug(event: string, detail: Record<string, unknown> = {}): void {
  recordStartupReadiness(event, detail)
  const payload = {
    event,
    at: new Date().toISOString(),
    uptimeMs: Math.round(process.uptime() * 1000),
    pid: process.pid,
    appReady: app.isReady(),
    ...detail,
  }
  try {
    console.info('[browser-shell:startup]', JSON.stringify(payload))
  } catch {
    console.info('[browser-shell:startup]', event, detail)
  }
}

function startupWindowLifecycleUrlSummary(rawUrl: string): Record<string, unknown> {
  try {
    const parsed = new URL(rawUrl)
    return {
      protocol: parsed.protocol,
      origin: parsed.origin === 'null' ? null : parsed.origin,
      host: parsed.host,
      pathname: parsed.pathname,
      queryKeys: Array.from(parsed.searchParams.keys()),
    }
  } catch {
    return { invalidUrl: true, rawUrlLength: rawUrl.length }
  }
}

function startupWindowLifecycleSummary(window: BrowserWindow): Record<string, unknown> {
  const destroyed = window.isDestroyed()
  const webContentsDestroyed = destroyed || window.webContents.isDestroyed()
  const title = destroyed ? '' : window.getTitle()
  return {
    windowId: window.id,
    webContentsId: webContentsDestroyed ? null : window.webContents.id,
    destroyed,
    webContentsDestroyed,
    visible: destroyed ? null : window.isVisible(),
    focused: destroyed ? null : window.isFocused(),
    minimized: destroyed ? null : window.isMinimized(),
    titleLength: destroyed ? null : title.length,
    url: webContentsDestroyed
      ? null
      : startupWindowLifecycleUrlSummary(window.webContents.getURL()),
  }
}

function startupWindowLifecycleSnapshot(): Record<string, unknown>[] {
  return BrowserWindow.getAllWindows().map(startupWindowLifecycleSummary)
}

app.on('browser-window-created', (_event, window) => {
  observeWindowCloseDiagnostics(window, (event, detail) => {
    quitDiagnostics.windowEvent(event, detail)
    if (process.env.RADIUS_CLOSE_TRACE === '1') startupDebug(event, detail)
  }, () => ({
    quitPhase: appQuitLifecycle.phase,
    appQuitRequested,
    updateRestartWindowCloseGuarded,
    presentationHostId: window.isDestroyed() ? null : profileSpaceHost(window).id,
  }))
  // Observe every native voter, including private and presentation-only windows.
  installWindowQuitCancellationHandler(window)
  // Attach before any per-window Space-close coordinator.
  installLastBrowserSurfaceCloseHandler(window)
})

function normalizeReadTextFileMaxBytes(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return BROWSER_SHELL_READ_TEXT_FILE_MAX_BYTES
  }
  const rounded = Math.floor(value)
  if (rounded <= 0) return BROWSER_SHELL_READ_TEXT_FILE_MAX_BYTES
  return Math.min(rounded, BROWSER_SHELL_READ_TEXT_FILE_MAX_BYTES)
}

function isProbablyBinaryBuffer(buffer: Buffer): boolean {
  const scanLength = Math.min(buffer.length, 8192)
  for (let index = 0; index < scanLength; index += 1) {
    if (buffer[index] === 0) return true
  }
  return false
}

// UTF-16 text is full of null bytes, so BOM detection must run before the
// binary heuristic. A truncated read can end mid code unit; the trailing
// odd byte is dropped rather than decoded as garbage.
function decodeTextFileBuffer(buffer: Buffer): string | null {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    const body = buffer.subarray(2, 2 + Math.floor((buffer.length - 2) / 2) * 2)
    return body.toString('utf16le')
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const body = Buffer.from(buffer.subarray(2, 2 + Math.floor((buffer.length - 2) / 2) * 2))
    return body.swap16().toString('utf16le')
  }
  if (isProbablyBinaryBuffer(buffer)) return null
  const content = buffer.toString('utf8')
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content
}

function readFileErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function readBrowserShellTextFile(
  request: BrowserShellReadTextFileRequest,
): Promise<BrowserShellReadTextFileResponse> {
  const filePath = String(request?.path ?? '').trim()
  if (!filePath) {
    return { success: false, path: '', error: 'File path is required.' }
  }

  let stats: Stats
  try {
    stats = await fsPromises.stat(filePath)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    return {
      success: false,
      path: filePath,
      error: code === 'ENOENT' ? 'File was not found.' : readFileErrorMessage(error),
      ...(code === 'ENOENT' ? { notFound: true } : {}),
    }
  }

  if (stats.isDirectory()) {
    return {
      success: false,
      path: filePath,
      error: 'Path is a directory.',
      isDirectory: true,
    }
  }
  if (!stats.isFile()) {
    return {
      success: false,
      path: filePath,
      error: 'Path is not a regular file.',
    }
  }

  const previewMedia = getBrowserShellFilePreviewMedia(filePath)
  if (previewMedia) {
    const previewMaxBytes = previewMedia.kind === 'video'
      ? BROWSER_SHELL_VIDEO_PREVIEW_MAX_BYTES
      : BROWSER_SHELL_FILE_PREVIEW_MAX_BYTES
    if (stats.size > previewMaxBytes) {
      return {
        success: false,
        path: filePath,
        error: previewMedia.kind === 'video'
          ? 'Video is too large to preview (8 GB maximum).'
          : 'File is too large to preview (64 MB maximum).',
        binary: true,
      }
    }

    return {
      success: true,
      previewKind: previewMedia.kind,
      path: filePath,
      previewUrl: createBrowserShellFilePreviewUrl({
        filePath,
        mimeType: previewMedia.mimeType,
        maxBytes: previewMaxBytes,
      }),
      mimeType: previewMedia.mimeType,
      sizeBytes: stats.size,
      mtimeMs: Number.isFinite(stats.mtimeMs) ? stats.mtimeMs : null,
    }
  }

  const maxBytes = normalizeReadTextFileMaxBytes(request?.maxBytes)
  const readBytes = Math.min(stats.size, maxBytes)
  let buffer = Buffer.alloc(0)
  try {
    if (readBytes > 0) {
      const handle = await fsPromises.open(filePath, 'r')
      try {
        buffer = Buffer.alloc(readBytes)
        const result = await handle.read(buffer, 0, readBytes, 0)
        buffer = buffer.subarray(0, result.bytesRead)
      } finally {
        await handle.close()
      }
    }
  } catch (error) {
    return {
      success: false,
      path: filePath,
      error: readFileErrorMessage(error),
    }
  }

  const content = decodeTextFileBuffer(buffer)
  if (content === null) {
    return {
      success: false,
      path: filePath,
      error: 'Binary file preview is not supported.',
      binary: true,
    }
  }

  return {
    success: true,
    previewKind: 'text',
    path: filePath,
    content,
    sizeBytes: stats.size,
    readBytes: buffer.byteLength,
    truncated: stats.size > buffer.byteLength,
    mtimeMs: Number.isFinite(stats.mtimeMs) ? stats.mtimeMs : null,
    revision: stats.size === buffer.byteLength ? textFileRevision(buffer) : null,
  }
}

function normalizeListWorkspaceFilesMaxFiles(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return BROWSER_SHELL_LIST_WORKSPACE_FILES_MAX_FILES
  }
  const rounded = Math.floor(value)
  if (rounded <= 0) return BROWSER_SHELL_LIST_WORKSPACE_FILES_MAX_FILES
  return Math.min(rounded, BROWSER_SHELL_LIST_WORKSPACE_FILES_MAX_FILES)
}

function normalizeWorkspaceFileRelativePath(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(/^\.\/+/u, '').replace(/^\/+/u, '')
}

function isRelativePathInsideRoot(path: string): boolean {
  return Boolean(path) && path !== '..' && !path.startsWith('../') && !isAbsolute(path)
}

function relativeWorkspaceFilePath(rootPath: string, filePath: string): string | null {
  const normalized = normalizeWorkspaceFileRelativePath(relative(rootPath, filePath))
  return isRelativePathInsideRoot(normalized) ? normalized : null
}

function workspaceFileEntry(rootPath: string, relativePath: string): BrowserShellWorkspaceFileEntry | null {
  const normalized = normalizeWorkspaceFileRelativePath(relativePath)
  if (!normalized) return null
  return {
    path: normalized,
    absolutePath: resolve(rootPath, normalized),
  }
}

function isSkippedWorkspaceDirectoryName(name: string): boolean {
  return name === '.git' ||
    name === 'node_modules' ||
    name === '.next' ||
    name === '.nuxt' ||
    name === '.turbo' ||
    name === '.cache' ||
    name === '.parcel-cache' ||
    name === '.vercel' ||
    name === 'dist' ||
    name === 'build' ||
    name === 'out' ||
    name === 'coverage' ||
    name === 'vendor'
}

async function listWorkspaceFilesWithGit(
  rootPath: string,
  maxFiles: number,
): Promise<{ files: BrowserShellWorkspaceFileEntry[]; truncated: boolean } | null> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', rootPath, 'ls-files', '-co', '--exclude-standard', '-z'],
      {
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
        timeout: 5_000,
      },
    )
    const files: BrowserShellWorkspaceFileEntry[] = []
    let seen = 0
    for (const value of stdout.split('\0')) {
      const entry = workspaceFileEntry(rootPath, value)
      if (!entry) continue
      seen += 1
      if (files.length < maxFiles) files.push(entry)
    }
    if (seen === 0) return null
    return {
      files,
      truncated: seen > files.length,
    }
  } catch {
    return null
  }
}

async function scanWorkspaceFiles(
  rootPath: string,
  maxFiles: number,
): Promise<{ files: BrowserShellWorkspaceFileEntry[]; truncated: boolean }> {
  const files: BrowserShellWorkspaceFileEntry[] = []
  const directories: string[] = ['']
  let truncated = false

  while (directories.length > 0 && files.length < maxFiles) {
    const directory = directories.shift() ?? ''
    const absoluteDirectory = directory ? join(rootPath, directory) : rootPath
    let entries: Dirent[]
    try {
      entries = await fsPromises.readdir(absoluteDirectory, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((left, right) => {
      if (left.isDirectory() !== right.isDirectory()) return left.isDirectory() ? -1 : 1
      return left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' })
    })

    for (const entry of entries) {
      const relativePath = directory ? `${directory}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (!isSkippedWorkspaceDirectoryName(entry.name)) directories.push(relativePath)
        continue
      }
      if (!entry.isFile()) continue
      const fileEntry = workspaceFileEntry(rootPath, relativePath)
      if (!fileEntry) continue
      if (files.length >= maxFiles) {
        truncated = true
        break
      }
      files.push(fileEntry)
    }
  }

  return {
    files,
    truncated: truncated || directories.length > 0,
  }
}

async function ensureSelectedWorkspaceFile(
  rootPath: string,
  files: BrowserShellWorkspaceFileEntry[],
  selectedPath: string | null | undefined,
  maxFiles: number,
): Promise<{ files: BrowserShellWorkspaceFileEntry[]; truncated: boolean }> {
  const normalizedSelectedPath = selectedPath?.trim()
  if (!normalizedSelectedPath) return { files, truncated: false }
  const absoluteSelectedPath = resolve(normalizedSelectedPath)
  const relativeSelectedPath = relativeWorkspaceFilePath(rootPath, absoluteSelectedPath)
  if (!relativeSelectedPath || files.some((file) => file.path === relativeSelectedPath)) {
    return { files, truncated: false }
  }
  try {
    const stats = await fsPromises.stat(absoluteSelectedPath)
    if (!stats.isFile()) return { files, truncated: false }
  } catch {
    return { files, truncated: false }
  }
  const selectedEntry = workspaceFileEntry(rootPath, relativeSelectedPath)
  if (!selectedEntry) return { files, truncated: false }
  const nextFiles = files.length >= maxFiles
    ? [selectedEntry, ...files.slice(0, Math.max(0, maxFiles - 1))]
    : [selectedEntry, ...files]
  return { files: nextFiles, truncated: files.length >= maxFiles }
}

async function listBrowserShellWorkspaceFiles(
  request: BrowserShellListWorkspaceFilesRequest,
): Promise<BrowserShellListWorkspaceFilesResponse> {
  if (request?.query !== undefined) {
    const { searchWorkspaceFiles } = await import('./lib/files/workspace-file-search')
    return searchWorkspaceFiles(request)
  }
  const rawRootPath = String(request?.rootPath ?? '').trim()
  const rootPath = rawRootPath ? resolve(rawRootPath) : ''
  if (!rootPath) {
    return { success: false, rootPath: '', files: [], error: 'Workspace root path is required.' }
  }

  let stats: Stats
  try {
    stats = await fsPromises.stat(rootPath)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    return {
      success: false,
      rootPath,
      files: [],
      error: code === 'ENOENT' ? 'Workspace root was not found.' : readFileErrorMessage(error),
      ...(code === 'ENOENT' ? { notFound: true } : {}),
    }
  }
  if (!stats.isDirectory()) {
    return {
      success: false,
      rootPath,
      files: [],
      error: 'Workspace root is not a directory.',
      isDirectory: false,
    }
  }

  const maxFiles = normalizeListWorkspaceFilesMaxFiles(request?.maxFiles)
  const gitFiles = await listWorkspaceFilesWithGit(rootPath, maxFiles)
  const listed = gitFiles
    ? { ...gitFiles, source: 'git' as const }
    : { ...(await scanWorkspaceFiles(rootPath, maxFiles)), source: 'scan' as const }
  const selected = await ensureSelectedWorkspaceFile(rootPath, listed.files, request?.selectedPath, maxFiles)

  return {
    success: true,
    rootPath,
    files: selected.files,
    truncated: listed.truncated || selected.truncated,
    source: listed.source,
  }
}

function isRadiusTouchIdWebAuthnEnabled(): boolean {
  return (
    import.meta.env.MAIN_VITE_ENABLE_TOUCH_ID_WEBAUTHN === '1' ||
    process.env.RADIUS_ENABLE_TOUCH_ID_WEBAUTHN === '1' ||
    process.env.CV_WEBAUTHN_PASSKEYS === '1'
  )
}

function configureRadiusWebAuthn(): void {
  if (process.platform !== 'darwin' || !app.isPackaged) return
  // Touch ID WebAuthn uses restricted macOS entitlements. Ordinary Developer ID
  // builds must not enter this path unless a matching provisioning profile is embedded.
  if (!isRadiusTouchIdWebAuthnEnabled()) return

  const appWithWebAuthn = app as typeof app & {
    configureWebAuthn?: (options: {
      touchID: {
        keychainAccessGroup: string
        promptReason?: string
      }
    }) => void
  }

  appWithWebAuthn.configureWebAuthn?.({
    touchID: {
      keychainAccessGroup: RADIUS_WEBAUTHN_KEYCHAIN_ACCESS_GROUP,
      promptReason: 'verify your identity on $1',
    },
  })
}

configureRadiusWebAuthn()
startupDebug('main:module-loaded', {
  isPackaged: app.isPackaged,
  platform: process.platform,
  argvCount: process.argv.length,
  hasRendererUrl: Boolean(process.env.ELECTRON_RENDERER_URL),
  hasCustomUserDataDir: Boolean(browserShellUserDataDir),
})

import type {
  BrowserShellProfileRecord,
  OpenProfileWindowResult,
} from '@shared/profiles/contracts'
import { PROFILES_UPDATED_EVENT } from '@shared/profiles/channels'
import {
  DEBUG_LOG_RECORD_CHANNEL,
  type BrowserShellDebugLogPayload,
} from '@shared/debug-log/contracts'
import { profileAllowsExtensionAccess } from '@shared/profiles/extension-access'
import {
  TAB_SESSION_FLUSH_COMPLETE_CHANNEL,
  TAB_SESSION_FLUSH_REQUEST_EVENT,
  tabSessionSnapshotForProfileWindow,
  type BrowserShellProfileWindowSession,
  type BrowserShellTabSessionRestorePolicy,
  type BrowserShellTabSessionSnapshot,
} from '@shared/tabs/tab-session'
import { ensureGettingStartedTabGroup } from '@main/features/nux/getting-started-tab-group'
import {
  GETTING_STARTED_TAB_URLS,
  withGettingStartedTabGroup,
} from '@shared/tabs/getting-started-tabs'
import type {
  BrowserShellRecentlyClosedTabRecordRequest,
  BrowserShellRecentlyClosedWindowEntry,
} from '@shared/tabs/recently-closed'
import {
  NEW_TAB_ADDRESS_BAR_FOCUS_REQUEST_CHANNEL,
  type NewTabAddressBarFocusRequest,
} from '@shared/tabs/new-tab-focus'
import {
  WARM_NEWTAB_AVAILABILITY_CHANNEL,
  WARM_NEWTAB_BURST_STARTED_CHANNEL,
  WARM_NEWTAB_BURST_SETTLED_CHANNEL,
  WARM_NEWTAB_PROMOTION_REJECTED_CHANNEL,
  WARM_NEWTAB_STAGE_PRESENTATION_SEED_CHANNEL,
  isWarmNewtabSurfaceDisabled,
  type WarmNewtabAvailabilityPayload,
  type WarmNewtabBurstStartedPayload,
  type WarmNewtabBurstSettledPayload,
  type WarmNewtabPromotionRejectedPayload,
  type WarmNewtabStagePresentationSeedPayload,
} from '@shared/tabs/warm-newtab-surface'
import {
  OPEN_URL_IN_TAB_EVENT,
  type OpenUrlInTabRequest,
} from '@shared/tabs/open-url-in-tab'
import {
  PAGE_POPUP_OPEN_TEST_BROWSER_WINDOW_CHANNEL,
  PAGE_POPUP_OPEN_WINDOW_CHANNEL,
  pagePopupTitleForUrl,
  type BrowserShellOpenPagePopupWindowRequest,
  type BrowserShellOpenPagePopupWindowResponse,
  type BrowserShellPagePopupWindowFeatures,
} from '@shared/tabs/page-popup'
import {
  PWA_CONFIRM_INSTALL_CHANNEL,
  PWA_CONFIRM_OPEN_APP_WINDOW_CHANNEL,
  PWA_GET_WINDOW_CONTEXT_CHANNEL,
  PWA_OPEN_APP_WINDOW_CHANNEL,
  type PwaConfirmInstallRequest,
  type PwaConfirmOpenAppWindowRequest,
  type PwaOpenAppWindowRequest,
  type PwaOpenAppWindowResponse,
  type PwaWindowContext,
} from '@shared/pwa/contracts'
import {
  DIALOG_PLAYGROUND_URL,
  isNewtabUrl,
  isPrintPreviewUrl,
  FOCUSED_NEWTAB_URL,
  NEWTAB_URL,
  metadataWithRadiusCoreSurfaceInstanceForInternalPageUrl,
  resolveInternalPageAlias,
  toUserFacingInternalPageUrl,
} from '@shared/internal-pages/urls'
import {
  parseNewtabPresentationSeed,
  withNewtabPresentationSeed,
  stripNewtabPresentationSeedFromUrl,
  type NewtabPresentationSeed,
} from '@shared/internal-pages/newtab-presentation-seed'
import { RADIUS_CORE_EXTENSION_ID, parseRadiusCoreSurfaceUrl } from '@shared/radius-core-surfaces'
import { browserShellMetadataWithTabExtras, browserShellTabExtrasFromMetadata } from '@shared/tabs/tab-extras'
import {
  EXTENSION_CONFIRM_INSTALL_CHANNEL,
  EXTENSION_GET_BROWSER_DISPLAY_NAME_CHANNEL,
  type BrowserShellExtensionBrowserDisplayNameResponse,
  type BrowserShellExtensionInstallConfirmRequest,
  type BrowserShellExtensionInstallConfirmResponse,
} from '@shared/browser-extensions/install-contracts'
import { installApplicationMenu, syncApplicationUpdateMenu, type DevNuxReplaySection } from '@main/lib/application-menu'
import { ensureRadiusCommandForCurrentApp } from '@main/features/cli/command-line-tool'
import {
  extractDefaultBrowserUrlsFromArgv,
  getDefaultBrowserStatus,
  handleDefaultBrowserOpenUrl,
  markDefaultBrowserUrlRoutingReady,
  openDefaultBrowserUrl,
  registerDefaultBrowserHandlers,
  setDefaultBrowser,
  startDefaultBrowserDebugServer,
} from '@main/features/default-browser/default-browser'
import { ExternalLinkWindowHistory } from '@main/features/default-browser/external-link-window-history'
import { ExternalLinkDeliveryQueue } from '@main/features/default-browser/external-link-delivery-queue'
import {
  extractExternalFilePathsFromArgv,
  handleExternalFileOpen,
  handleExternalFileOpenUrl,
  markExternalFileRoutingReady,
  openExternalFilePath,
} from '@main/features/external-files/open-external-file'
import { findHostBrowserShellWindow, setIsBrowserShellWindow } from '@main/lib/browser-shell-windows'
import {
  dispatchBrowserShortcut,
  registerBrowserShortcuts,
  runBrowserShortcut,
  type BrowserShortcutDispatchOptions,
} from '@main/lib/browser-shortcuts'
import {
  WINDOW_CONTROLS_GET_FULLSCREEN_STATE_CHANNEL,
  WINDOW_CONTROLS_SET_TRAFFIC_LIGHTS_VISIBLE_CHANNEL,
} from '@shared/window-controls/contracts'
import { createAppIconController, shouldUseAdaptiveBundleIcon } from '@main/features/appearance/app-icon-controller'
import { DEFAULT_APP_ICON_ID } from '@shared/settings/app-icons'
import { keepRadiusInDock, scheduleMacOSDockRepair } from '@main/lib/macos-dock-integration'
import { browserSyncLifecycle as browserSync } from '@main/features/sync/sync-lifecycle'
import { refreshSyncSettingsWindow } from '@main/features/settings/settings-runtime'
import { registerBookmarkHandlers } from '@main/features/bookmarks/bookmarks'
import { registerDownloadsHandlers } from '@main/features/downloads/downloads'
import { registerDownloadsForAllProfiles } from '@main/features/downloads/session'
import {
  closeDevNativeDownloadsPreview,
  isDevNativeDownloadsPreviewVisible,
  showDevNativeDownloadsPreview,
} from '@main/features/downloads/dev-native-downloads-preview'
import { prepareDevFileViewerLabFixtures } from '@main/features/files/dev-file-viewer-lab'
import {
  registerContentBlockingHandlers,
} from '@main/features/content-blocking/content-blocking'
import { initializeContentBlockingForSkippedOnboarding } from '@main/features/content-blocking/content-blocking-startup'
import { applyConfiguredSecureDns, applyPrivacySecurityDefaults, secureDnsModeFromPreferences } from '@main/features/content-blocking/privacy-security-defaults'
import { registerAuthDialogHandlers } from '@main/features/auth/auth-dialogs'
import { registerJavaScriptDialogHandlers } from '@main/features/dialogs/javascript-dialogs'
import { registerDialogPlaygroundHandlers } from '@main/features/dialogs/dialog-playground'
import { confirmInstallPwa, confirmOpenPwaAppWindow } from '@main/features/pwa/pwa-dialogs'
import { registerChatStorageHistoryHandlers } from '@main/lib/chat/chat-history-ipc'
import { chatStorage, closeChatStorage } from '@main/lib/chat/chat-storage-runtime'
import { createRecentChatMenuCache } from '@main/lib/chat/recent-chat-menu-cache'
import {
  createChatFileAttachmentsFromPaths,
  createChatImageAttachmentsFromPaths,
} from '@main/lib/chat/image-attachments'
import { registerChatTitleHandlers } from '@main/lib/chat/chat-title'
import { registerTabGroupMetadataHandlers } from '@main/lib/tabs/tab-group-metadata'
import { registerLiveBrowserTabIdsHandler } from '@main/windows/live-browser-tab-ids'
import { flushSessionsStorage, liveWindowSessions, registerDurableStateFlushHandler } from '@main/lib/storage/durable-state-flush'
import { registerChatApplicationIconHandlers } from '@main/lib/chat/application-icons'
import { registerProjectGitHandlers, stopProjectGitIpc } from '@main/lib/project-git/lazy-project-git-ipc'
import {
  closeAllProjectGitChangeWatches,
  closeProjectGitChangeWatches,
  hasActiveProjectGitChangeWatch,
} from '@main/lib/project-git/project-git-change-service'
import { registerTerminalHandlers, stopLoadedTerminalRuntime, terminalWorkspaceActivityOwner } from '@main/lib/terminal/lazy-terminal-ipc'
import { registerWorktreeHandlers, stopWorktreeIpc } from '@main/features/worktrees/lazy-worktree-ipc'
import { registerWorktreeNotifications } from '@main/features/worktrees/worktree-notifications'
import { browserShellWorktreeTabService, registerWorktreeTabGuards } from '@main/features/worktrees/worktree-tab-service'
import { browserShellWorktreeSetupService } from '@main/features/worktrees/worktree-setup-service'
import {
  getWorktreeCreationDebugScenario,
  setWorktreeCreationDebugScenario,
} from '@main/features/worktrees/worktree-debug-state'
import { setWorkspaceActivityOwners } from '@main/features/worktrees/workspace-activity-owners'
import {
  reconcileInterruptedRadiusWorktreeDeletions,
  setWorktreeMetadataChangeListener,
  waitForActiveWorktreeDeletions,
} from '@main/features/worktrees/worktree-service'
import { registerProjectSettingsHandlers } from '@main/features/project-settings/project-settings-ipc'
import { shutdownProjectSettingsWatchers } from '@main/features/project-settings/project-settings-service'
import { registerRecentWorkspaceHandlers } from '@main/features/workspaces/recent-workspaces-ipc'
import { broadcastRecentWorkspacesChanged } from '@main/features/workspaces/recent-workspaces-service'
import {
  applyReplayEnvAtStartup,
  getReplayController,
  registerReplayIpc,
} from '@main/lib/replay/replay-controller'
import { installReplayRuntimeBindings } from '@main/lib/replay/replay-runtime-bindings'
import { registerSkillsHandlers } from '@main/lib/skills/skills-ipc'
import { installContentFetchIpcBridge } from '@main/lib/content-fetch/ipc-bridge'
import { setTelemetrySink } from '@main/lib/content-fetch/telemetry'
import { installContentFetchRuntime, closeContentFetchRuntime } from '@main/lib/content-fetch/content-fetch-runtime'
import {
  emitAgentAuthChanged,
  onAgentAuthChanged,
  registerAgentAuthIpcHandlers,
} from '@main/lib/agent-auth/agent-auth-service'
import {
  cacheHarnessModelCatalog,
  scheduleHarnessModelCatalogRefresh,
} from '@main/features/settings/harness-model-catalog-cache'
import {
  executeRuntimeManagedAgentSettingsAction,
  getRuntimeManagedAgentSettingsStatus,
  listAgentHarnessSettingsConfigSources,
  listRuntimeManagedAgentRuntimeCatalogs,
  onAgentHarnessRegistryChanged,
  respondToRuntimeManagedAgentPlan,
  submitRuntimeManagedAgentSettings,
} from '@main/lib/agent-runtime/extensions/service'
import {
  onAgentRuntimeProvisioningChanged,
  scheduleAgentRuntimeProvisioning,
} from '@main/lib/agent-runtime/runtime-provisioner.ts'
import { captureAgentRuntimeProvisioningFailure } from '@main/lib/agent-runtime/runtime-provisioning-sentry.ts'
import {
  parseAgentHarnessSettingsConfigSources,
  type AgentHarnessSettingsConfig,
} from '@shared/agent-runtime/harness-settings-catalog.ts'
import {
  handleExternalWorkOSAuthCallbackUrl,
  getWorkOSAuthSession,
  isWorkOSAuthCallbackUrl,
  isWorkOSAuthConfigured,
  passwordSignInToWorkOSAuth,
  passwordSignUpToWorkOSAuth,
  registerWorkOSAuthIpcHandlers,
  registerWorkOSAuthProtocol,
  shouldHandleWorkOSAuthOpenUrlCallback,
  signInToWorkOSAuth,
  type WorkOSAuthCallbackResult,
  type WorkOSAuthWindowOptions,
  type WorkOSAuthWindowResult,
  verifyWorkOSAuthEmail,
} from '@main/lib/workos-auth'
import {
  workOSAuthDebug,
  type WorkOSAuthDebugContext,
} from '@main/lib/workos-auth/debug'
import type {
  BrowserShellWorkOSAuthActionResult,
  BrowserShellWorkOSAuthPasswordResult,
  BrowserShellWorkOSAuthPendingEmailVerification,
  BrowserShellWorkOSAuthSession,
} from '@shared/workos-auth/contracts'
import { getWorkOSAuthUserDisplayName } from '@shared/workos-auth/user'
import {
  createMacNativeSettingsBridge,
  type MacNativeSettingsBridge,
  type NativeNuxAction,
  type NativeNuxWindowData,
} from '@main/features/settings/native-settings-bridge'
import type {
  BrowserShellAgentCredentialType,
} from '@shared/agent-auth/contracts'
import {
  BROWSER_SHELL_CLIPBOARD_READ_TEXT_CHANNEL,
  BROWSER_SHELL_CLIPBOARD_WRITE_TEXT_CHANNEL,
  BROWSER_SHELL_SAVE_TEXT_FILE_CHANNEL,
  CHAT_PERMISSION_REPLY_CHANNEL,
  CHAT_SET_PERMISSION_MODE_CHANNEL,
  CHAT_PLAN_REPLY_CHANNEL,
  CHAT_QUESTION_RESOLVE_CHANNEL,
  CHAT_PICK_FILES_CHANNEL,
  CHAT_PICK_PROJECT_DIRECTORY_CHANNEL,
  CHAT_BLOB_GET_CHANNEL,
  CHAT_TURN_CANCEL_CHANNEL,
  CHAT_CONVERSATION_CANCEL_CHANNEL,
  CHAT_TURN_CONTINUE_CHANNEL,
  CHAT_TURN_HYDRATE_CHANNEL,
  CHAT_TURN_RESUME_CHANNEL,
  CHAT_TURN_SUBSCRIBE_CHANNEL,
  CHAT_TURN_UNSUBSCRIBE_CHANNEL,
  CHAT_TURN_CONTROL_ATTACH_CHANNEL,
  CHAT_TURN_CONTROL_DETACH_CHANNEL,
  CHAT_TURN_ACTIVE_FOR_CONVERSATION_CHANNEL,
  CHAT_TURN_RESUME_ADVICE_CHANNEL,
  CHAT_BACKGROUND_TASKS_CHANGED_EVENT,
  CHAT_SUBAGENTS_GET_CHANNEL,
  CHAT_SUBAGENT_MESSAGE_SEND_CHANNEL,
  type BrowserShellSubagentMessageRequest,
  type BrowserShellChatSubagentsGetRequest,
  type SubagentsResponse,
  CHAT_BACKGROUND_TASKS_GET_CHANNEL,
  CHAT_BACKGROUND_TASK_STOP_CHANNEL,
  CHAT_TURN_RESUME_WARNING_DISMISS_CHANNEL,
  CHAT_TURN_START_CHANNEL,
  CHAT_TURN_STEER_CHANNEL,
  type BrowserShellChatConversationCancelRequest,
  type BrowserShellChatBackgroundTasksGetRequest,
  type BrowserShellChatBackgroundTasksGetResponse,
  type BrowserShellChatBackgroundTaskStopRequest,
  type BrowserShellChatBackgroundTaskStopResponse,
  type BrowserShellChatResumeAdviceRequest,
  type BrowserShellChatResumeAdviceResponse,
  type BrowserShellChatResumeWarningDismissRequest,
  type BrowserShellChatResumeWarningDismissResponse,
  type BrowserShellChatTurnSubscribeRequest,
  type BrowserShellChatTurnControlAttachRequest,
  type BrowserShellChatTurnControlDetachRequest,
  type BrowserShellChatTurnActiveForConversationRequest,
  type BrowserShellPermissionMode,
  type BrowserShellPermissionReplyPayload,
  type BrowserShellPermissionReplyResponse,
  type BrowserShellPlanReplyPayload,
  type BrowserShellQuestionResolvePayload,
  type BrowserShellPlanReplyResponse,
  type BrowserShellSaveTextFileRequest,
  type BrowserShellSaveTextFileResponse,
  type BrowserShellPickProjectDirectoryResponse,
  type BrowserShellPickFilesResponse,
  type BrowserShellChatTurnCancelRequest,
  type BrowserShellChatTurnContinueRequest,
  type BrowserShellChatTurnContinueResponse,
  type BrowserShellChatTurnHydrateRequest,
  type BrowserShellChatTurnHydrateResponse,
  type BrowserShellChatBlobGetRequest,
  type BrowserShellChatBlobGetResponse,
  type BrowserShellChatTurnResumeRequest,
  type BrowserShellChatTurnResumeResponse,
  type BrowserShellChatTurnStartRequest,
  type BrowserShellChatTurnStartResponse,
  type BrowserShellChatTurnSteerRequest,
  type BrowserShellChatTurnSteerResponse,
} from '@shared/chat/contracts'
import {
  BROWSER_SHELL_FILE_PREVIEW_MAX_BYTES,
  BROWSER_SHELL_LIST_WORKSPACE_FILES_CHANNEL,
  BROWSER_SHELL_LIST_WORKSPACE_FILES_MAX_FILES,
  BROWSER_SHELL_READ_TEXT_FILE_CHANNEL,
  BROWSER_SHELL_WRITE_TEXT_FILE_CHANNEL,
  BROWSER_SHELL_READ_TEXT_FILE_MAX_BYTES,
  BROWSER_SHELL_VIDEO_PREVIEW_MAX_BYTES,
  getBrowserShellFilePreviewMedia,
  type BrowserShellListWorkspaceFilesRequest,
  type BrowserShellListWorkspaceFilesResponse,
  type BrowserShellWorkspaceFileEntry,
  type BrowserShellReadTextFileRequest,
  type BrowserShellReadTextFileResponse,
  type BrowserShellWriteTextFileRequest,
  type BrowserShellWriteTextFileResponse,
} from '@shared/files/contracts'
import {
  CHAT_CONVERSATION_OPEN_FROM_HISTORY_EVENT,
  type ChatConversationOpenFromHistoryRequest,
} from '@shared/chat/history-contracts'
import { chatTurnService } from '@main/lib/chat/chat-turn-runtime'
import { registerChatVisualizationHandlers } from '@main/lib/chat/chat-visualization-ipc'
import { registerChatInspectorHandlers } from '@main/lib/chat/chat-inspector-ipc'
import { claudeSessionRuntime, closeAllClaudeCodeSessions } from '@main/lib/claude-code/session-runtime'
import { createBrowserShellFilePreviewUrl } from '@main/lib/files/file-preview-stream'
import { resetIdlePiSessions, hasActivePiRuns } from '@main/lib/pi/pi-runtime-lifecycle'
import { registerDisplayMediaForAllProfiles } from '@main/features/profiles/session/display-media'
import { registerWebAuthnAccountSelectionForAllProfiles } from '@main/features/profiles/session/webauthn-accounts'
import { registerDevToolsHandlers } from '@main/features/devtools/devtools'
import { toggleRampartPreview } from '@main/features/rampart/preview-service'
import { registerExtensionsHandlers, loadPersistedExtensionsForAllProfiles } from '@main/features/browser-extensions/extensions'
import {
  registerExtensionActionHandlers,
  type RefreshExtensionActionSessionListeners,
} from '@main/features/browser-extensions/extension-actions'
import { showExtensionInstallDialog } from '@main/features/browser-extensions/install-dialog'
import {
  createWindowForExtensionRequest,
  type ExtensionWindowCreateApi,
} from '@main/features/browser-extensions/window-create'
import {
  loadRadiusCoreExtensionForProfile,
  loadRadiusCoreExtensionForProfiles,
} from '@main/features/radius-core-surfaces/loader'
import {
  registerRadiusWebUiResourceBundlesForProfile,
  registerRadiusWebUiResourceBundlesForProfiles,
} from '@main/features/radius-webui-resource-bundles/loader'
import { loadStartupExtensionsForProfiles } from '@main/features/browser-extensions/startup-extension-loader'
import {
  registerNewtabOverrideProfileRefreshHandlers,
  withProfileNewtabOverride,
} from '@main/features/browser-extensions/newtab-overrides'
import { waitForRestoredExtensionTabsReady } from '@main/features/browser-extensions/restored-extension-tabs'
import { registerFindInPageHandlers } from '@main/features/find-in-page/find-in-page'
import { registerNativeBrowserTabsHandlers } from '@main/features/native-browser/native-browser-tabs'
import { registerExternalProtocolDialogHandlers } from '@main/features/navigation/external-protocol-dialog'
import { registerNavigationHistoryMenuHandlers } from '@main/features/navigation/navigation-history-menu'
import { registerOmnibarOverlayHandlers } from '@main/features/navigation/omnibar-overlay'
import { registerProtocolHandlerPickerDialogHandlers } from '@main/features/navigation/protocol-handler-picker-dialog'
import { registerRepostFormDialogHandlers } from '@main/features/navigation/repost-form-dialog'
import { registerChooserHandlers } from '@main/features/permissions/choosers'
import { pickProjectDirectory, registerAddProjectHandlers, stopAddProjectIpc } from '@main/features/workspaces/lazy-add-project-ipc'
import { registerFileDialogHandlers } from '@main/features/permissions/file-dialogs'
import { registerPermissionsHandlers } from '@main/features/permissions/permissions'
import { registerPasswordSavePromptHandlers } from '@main/features/passwords/password-save-prompt'
import { configurePictureInPictureExperience } from '@main/lib/picture-in-picture'
import { registerPrintHandlers } from '@main/features/print/print'
import { registerPrintPreviewSurfaceHandlers } from '@main/features/print/print-preview-surface'
import {
  closePrivateBrowsingWindows,
  createPrivateBrowsingProfile,
  getPrivateBrowsingProfile,
  isPrivateBrowsingProfileId,
  registerPrivateBrowsingHandlers,
  registerPrivateBrowsingWindow,
  unregisterPrivateBrowsingWindow,
} from '@main/features/private-browsing/private-browsing'
import type { BrowserShellOpenPrivateWindowRequest, BrowserShellOpenPrivateWindowResponse } from '@shared/private-browsing/contracts'
import { registerSecurityInterstitialHandlers } from '@main/features/security/security-interstitials'
import { installTextContextMenu } from '@main/lib/text-context-menu'
import { registerSiteMenuHandlers } from '@main/features/site-menu/site-menu'
import { registerSidebarOverlayHandlers } from '@main/features/sidebar/sidebar-overlay'
import {
  getNativeBrowserShellIdForWebContents,
  registerNativeBrowserShellHandlers,
  subscribeNativeBrowserShellViewportPresented,
  requestNativeBrowserShellSidebarToggle,
  requestNativeBrowserShellSelectionFocus,
  requestNativeBrowserShellSplitMenu,
  transitionNativeBrowserShellSpace,
  waitForNativeBrowserShell,
  waitForNativeBrowserSpace,
} from '@main/features/native-shell/native-browser-shell'
import { registerSplitWithTabHandlers } from '@main/features/tabs/split-with-tab'
import { registerTabHoverCardHandlers } from '@main/features/tabs/tab-hover-card'
import { registerTabContextMenuHandlers } from '@main/features/tabs/tab-context-menu'
import { registerTabSearchHandlers } from '@main/features/tabs/tab-search'
import {
  recordRecentlyClosedTab,
  recordRecentlyClosedWindow,
  closeUndoLedgerStorage,
  nativeRecentlyClosedStore,
  registerRecentlyClosedTabHandlers,
} from '@main/features/tabs/recently-closed-store'
import { registerSavedTabGroupHandlers } from '@main/features/tabs/saved-tab-groups-store'
import {
  getTabSessionWindowId,
  readPersistedBrowserTabIds,
  readTabSessionSnapshot,
  readTabSessionWindows,
  readTabSessionProfile,
  writeTabSessionProfileSnapshot,
  tabSessionWindowWriteContext,
  registerTabSessionHandlers,
  removeTabSessionWindow,
} from '@main/features/tabs/tab-session-store'
import { NativeWindowSessionPersistence } from '@main/features/tabs/native-window-session-persistence'
import { createProfileSessionWriter } from '@main/features/tabs/profile-session-writer'
import { undoLedgerStorage } from '@main/features/tabs/recently-closed-storage-runtime'
import type { NativeSessionCapture } from '@main/features/tabs/native-session-snapshot'
import { NativeAgentTabsService } from '@main/features/browser-harness/agent-tabs/native-agent-tabs-service'
import { agentTabsController } from '@main/features/browser-harness/agent-tabs/agent-tabs-controller'
import { nativeAgentTabOwnership, registerNativeAgentTabsWindow } from '@main/features/browser-harness/agent-tabs/native-agent-tabs-registry'
import { registerNativePopupWindowRouting } from '@main/browser-runtime/native-popup-routing'
import { siteSearchStore } from './features/navigation/site-search-store'
import { watchSearchSite } from './features/navigation/site-search-discovery'
import { registerNativePictureInPictureRouting } from '@main/browser-runtime/native-picture-in-picture-routing'
import { onWindowClosed } from '@main/browser-runtime/window-lifetime'
import { resolvePinnedTabCloseShortcutTarget } from '@shared/tabs/pinned-tab-close-shortcut'
import { MAIN_WINDOW_ACTION_IDS, windowSelectionForShortcut } from '@shared/actions/window-command-ids'
import { registerAgentTabsProjectionIpc } from '@main/features/browser-harness/agent-tabs/agent-tabs-projection-ipc'
import {
  clearUpdateRestartRestoreIntent,
  consumeUpdateRestartRestoreIntent,
  writeUpdateRestartRestoreIntent,
} from '@main/features/tabs/update-restart-restore'
import { registerTooltipHandlers } from '@main/features/tooltip/tooltip'
import { registerTranslationHandlers } from '@main/features/translation/translation-offers'
import { registerBrowserHarnessFeature } from '@main/features/browser-harness/register-browser-harness-feature'
import { registerCloudVmHandlers, warmCloudVmRuntime, stopCloudVmRuntime } from '@main/features/cloud-agents/lazy-cloud-vm-runtime'
import { amikaAccountChanged, startAmikaAccess, stopAmikaAccess } from '@main/features/cloud-agents/amika-access'
import { browserSessions } from '@main/features/browser-harness/session/index'
import { closeNativeBrowserSurfaceForWindow } from '@main/features/browser-surfaces/native-surface-coordinator'
import { cleanupTabSwitcherSessionsForWindow, registerTabSwitcherHandlers } from '@main/features/tabs/tab-switcher'
import { cleanupTabTearOutState, hasPendingTabTearOut, queuePendingTabAdoption, registerTabTearOutHandlers } from '@main/features/tabs/tab-tearout'
import { registerWindowDragHandlers } from '@main/features/window/window-drag'
import {
  showWindowRespectingActivationMode,
  windowActivationSuppressed,
} from '@main/windows/agent-window-mode'
import { createBrowserShellWindowOpenHandler } from '@main/windows/browser-shell-window-open-policy'
import { createBrowserWindow, isBrowserWindowHostDocument } from '@main/windows/create-browser-window'
import { RadiusWindowRuntime } from '@main/browser-runtime/radius-window-runtime'
import { WindowTransferService, requireNativeTransferWindow, type WindowTransferOwner } from '@main/browser-runtime/window-transfers'
import { registerWindowSessionIpc } from '@main/browser-runtime/window-session-ipc'
import { createPresentationWindow } from '@main/windows/create-presentation-window'
import { flushBrowserSessionsBeforeQuit } from '@main/windows/browser-session-quit'
import { AppQuitLifecycle, quitConfirmationSkipped, observeWindowQuitCancellation } from '@main/windows/app-quit-lifecycle'
import { observeWindowCloseDiagnostics } from '@main/windows/window-close-diagnostics'
import { beginWindowCloseTransaction } from '@main/windows/window-close-transaction'
import { UpdateRestartWindowClose } from '@main/windows/update-restart-window-close'
import { observeWindowSessionRetention } from '@main/windows/window-close-session-retention'
import { appQuitPresentation } from '@main/windows/app-quit-presentation'
import { globalRestart, prepareGlobalRestart } from '@main/lib/updates/restart-modal'
import { UpdateRestartExitGuard, createShipItProofReader } from '@main/lib/updates/restart-exit-guard'
import {
  applyTrafficLightPositionForPagePopup,
  applyTrafficLightPositionForLayout,
  type BrowserWindowChromeStyle,
  setTrafficLightVisibility,
} from '@main/windows/browser-window-options'
import { buildBrowserUserAgent } from '@main/lib/browser-user-agent'
import {
  configureProfileSettingsActions,
  connectAgentHarnessFromChat,
  setSpaceProfileFromMenu,
  openSettingsWindow,
  refreshSettingsWindow,
  shutdownSettingsRouter,
  updateNativeSettingsAppearance,
} from '@main/features/settings/settings-runtime'
import {
  setNativeDefaultChatEffort,
  setNativeDefaultChatPermissions,
  setNativeDefaultChatModel,
  recordNativeChatRuntimeUse,
  observeSettingsPreferenceChanges,
  notifySettingsPreferenceChanges,
} from '@main/features/settings/settings-preference-actions'
import {
  SETTINGS_OPEN_CHANNEL,
  SETTINGS_GET_PREFERENCES_CHANNEL,
  SETTINGS_GET_PREFERENCES_SYNC_CHANNEL,
  SETTINGS_UPDATE_PREFERENCES_CHANNEL,
  SETTINGS_SET_DEFAULT_CHAT_MODEL_CHANNEL,
  SETTINGS_RECORD_CHAT_RUNTIME_USE_CHANNEL,
  SETTINGS_SET_DEFAULT_CHAT_EFFORT_CHANNEL,
  SETTINGS_SET_DEFAULT_CHAT_PERMISSIONS_CHANNEL,
  SETTINGS_PREFERENCES_UPDATED_EVENT,
} from '@shared/settings/channels'
import { agentPermissionSettingFromPermissionMode } from '@shared/chat/agent-permission-settings'
import { isPiCodexIntelligenceLevel } from '@shared/pi/codex-runtime-settings'
import {
  getNativeSettingsPreferences,
  type NativeSettingsPreferences,
  updateNativeSettingsPreferences,
} from '@main/features/settings/settings-preferences-store'
import { getSettingsPreferencesPayload } from '@main/features/settings/settings-preferences-payload'
import {
  initializeAppearanceController,
  onAppearanceSnapshotChanged,
  setAppearancePreference,
} from '@main/features/appearance/appearance-controller'
import { watchRadiusSettingsToml } from '@main/features/settings/radius-settings-toml'
import { getRadiusConfig, openRadiusConfigInTab } from '@main/features/settings/radius-config'
import { getPreferredSystemLocale } from '@main/lib/system-locale'
import { getRadiusLocale, initRadiusI18n, syncRadiusLanguage } from '@shared/i18n'
import { applyConfiguredContentBlocking, setConfiguredContentBlocking } from '@main/features/settings/content-blocking-config'
import {
  BROWSER_KEYBINDINGS_GET_SNAPSHOT_CHANNEL,
  BROWSER_KEYBINDINGS_GET_CONTENTVIEW_PRELOAD_PATH_CHANNEL,
  BROWSER_KEYBINDINGS_RESET_ALL_CHANNEL,
  BROWSER_KEYBINDINGS_RESET_SHORTCUT_CHANNEL,
  BROWSER_KEYBINDINGS_SET_CONFLICT_POLICY_CHANNEL,
  BROWSER_KEYBINDINGS_SET_SHORTCUT_CHANNEL,
  BROWSER_KEYBINDINGS_UPDATED_CHANNEL,
  BROWSER_SHELL_FOCUS_HOST_CHANNEL,
  BROWSER_SHELL_TEST_FOCUS_WINDOW_CHANNEL,
  BROWSER_SHELL_TEST_IS_WINDOW_FOCUSED_CHANNEL,
  BROWSER_SHORTCUT_RUN_CHANNEL,
  BROWSER_SHORTCUT_TRIGGER_CHANNEL,
  type BrowserShortcutTriggerEvent,
  BROWSER_TAB_SHORTCUT_FOCUS_SET_CHANNEL,
  type BrowserShortcutId,
  type BrowserTabShortcutFocusState,
} from '@shared/shortcuts/contracts'
import {
  NATIVE_ACTIVE_TAB_CLOSE_COMMITTED_EVENT,
  NATIVE_ACTIVE_TAB_CLOSE_FAST_CHANNEL,
  nativeActiveTabForClose,
  type NativeActiveTabCloseCommittedPayload,
  type NativeActiveTabCloseFastRequest,
  type NativeActiveTabCloseFastResult,
} from '@shared/tabs/native-active-close'
import {
  getBrowserKeybindingsSnapshot,
  onKeybindingsChanged,
  resetAllKeybindings,
  resetKeybinding,
  setKeybindingConflictPolicy,
  setKeybindingOverride,
} from '@main/lib/keybindings/keybindings-store'
import { ensureDefaultProfile } from '@main/features/profiles/bootstrap/ensure-default-profile'
import {
  createProfile,
  enableChromeInternalPagesForAllProfiles,
  prepareProfileBuiltIns,
} from '@main/features/profiles/import/create-or-import-profile'
import { runSettingsBrowserImport } from '@main/features/settings/import-data/browser-session'
import { nuxImportResultMessage } from '@main/features/nux/nux-import-outcome'
import { discoverBrowserImportsInBackground } from '@main/features/profiles/import/browser-import-discovery-background'
import { createNuxBrowserImportDiscovery } from '@main/features/nux/nux-browser-import-discovery'
import { createNuxImportLifecycle } from '@main/features/nux/nux-import-coordinator'
import { createNuxSkipController } from '@main/features/nux/nux-skip'
import { createNuxImportDrain } from '@main/features/nux/nux-import-drain'
import { startupNativeAuthMode } from '@main/features/nux/nux-returning-auth'
import { nuxAppearancePreview, refreshNuxAppearancePreview } from '@main/features/nux/nux-appearance-preview'
import { NuxBootstrapStore, recoverNuxBootstrapProfile } from '@main/features/nux/nux-bootstrap-store'
import { nuxInitialBrowserSession } from '@main/features/nux/nux-bootstrap-profile'
import { nuxProfileDebug } from '@main/features/nux/nux-profile-debug'
import { suppressBrowserPrompts } from '@main/features/browser-surfaces/browser-prompt-suppression'
import { loadFaviconMaps, faviconForUrl } from '@main/features/profiles/import/lib/source-favicon-maps'
import { createNuxImportResultPage } from '@main/features/nux/nux-import-result-page'
import { NuxPasswordSetup, type NuxPasswordCapabilities } from '@main/features/nux/nux-password-setup'
import type { BrowserImportOutcome } from '@main/features/nux/nux-import-outcome'
import { runBrowserImportLaunch } from '@main/features/profiles/import/browser-import-launch'
import { browserImportWindowRestore } from '@main/features/profiles/import/browser-import-window-restore'
import { registerProfileIpc } from '@main/features/profiles/ipc/register-profile-ipc'
import { createSpaceSessionRouter } from '@main/features/profiles/window-manager/space-session-store'
import { preparedSpaceHasContent } from '@main/features/profiles/window-manager/prepared-space-session'
import { logUpdateRestartIntentEmpty, reportTabSessionFailure, reportTabSessionFlushResult, type TabSessionFlushResult } from '@main/features/tabs/tab-session-monitor'
import { duringNativeModal } from '@main/lib/observability/native-modal-interval'
import type { SpaceSessionReference } from '@main/features/profiles/window-manager/space-session-router'
import { ProfileSpaceReadinessDeferredError, ProfileSpaceSwitchCancelledError } from '@main/features/profiles/window-manager/profile-spaces-controller'
import { createProfileSpaces, readLastActiveSpace, waitForSpaceWindow } from '@main/features/profiles/window-manager/profile-spaces'
import { BrowserSurfaceRegistry } from '@main/features/profiles/window-manager/browser-surface-registry'
import {
  activeProfileSpaceWindow, attachProfileSpacePresentation, configureProfileSpacePresentation,
  forgetProfileSpacePresentation, presentProfileSpace, profileSpaceHost, stableProfileWindowEnabled,
  installProfileSurfaceCloseHandler, profileSpaceIsClosing, closeProfileSpaceMember,
  createProfileSpaceSurface, isProfileSpacePresentationHost, focusActiveProfileSpace, cancelProfileSurfaceClosePasses,
  installBackingWindowExposureGuard,
} from '@main/features/profiles/window-manager/profile-space-presentation'
import { hasNativeBrowserShellMounted, presentNativeBrowserShellSpace, rehostNativeBrowserShell } from '@main/features/native-shell/native-browser-shell'
import { restoreNativeComposerFocus } from '@main/features/native-shell/native-composer-focus'
import { getSpaceRegistry } from '@main/features/profiles/registry/space-store'
import { getProfileColorDefinition, resolveProfileColor } from '@shared/profiles/palette'
import type { BrowserShellSpace, CreateSpaceInput } from '@shared/profiles/spaces'
import { spaceIdForProfileSelection, spaceForInitialBrowserWindow } from '@main/features/profiles/window-manager/profile-space-selection'
import { activeSlotPanes, adjacentSplitPane } from '@shared/tabs/adjacent-split-pane'
import { hasSplitPaneShortcutScope } from '@main/lib/keybindings/split-pane-shortcut-scope'
import { createProfileSpaceShortcutHandlers } from '@main/features/profiles/window-manager/profile-space-shortcuts'
import { getProfileRegistry } from '@main/features/profiles/registry/profile-registry'
import { getProfileWindowManager } from '@main/features/profiles/window-manager/profile-window-manager'
import {
  cancelBrowserShellUpdateRestart,
  getBrowserShellDevUpdateButtonOverride,
  getBrowserShellUpdateState,
  onBrowserShellUpdateStateChanged,
  runBrowserShellNativeUpdateAction,
  setBrowserShellUpdateChannel,
  setBrowserShellDevUpdateButtonOverride,
  showBrowserShellDevUpdateProgressWindowPreview,
  setupBrowserShellAutoUpdater,
  startBrowserShellAutoUpdater,
  refreshAutomaticUpdateSettings,
} from '@main/lib/updates/update-controller'
import { initSentryMain } from '@main/lib/observability/sentry-runtime'
import { beginSpaceOperation } from '@main/lib/observability/space-lifecycle'
import { reportBackingOrderRefused, reportSpaceWindowAnomaly } from '@main/lib/observability/space-window-anomalies'
import { startStartupReadinessDiagnostics, recordStartupReadiness, recordUpdateRestartReadiness } from '@main/lib/observability/startup-readiness'
import { quitDiagnostics, reportInterruptedQuit } from '@main/lib/observability/quit-sentry'
import {
  captureNuxProductAnalyticsEvent,
  registerProductAnalyticsHandlers,
} from '@main/lib/product-analytics'
import { createNativeNuxAnalytics } from '@main/features/nux/nux-analytics'
import type { ProductAnalyticsNuxAction } from '@shared/product-analytics/contracts'
import { installFatalSignalGuardSentryReporter } from '@main/lib/observability/process-health-sentry-adapter'
import { syncSentryUser } from '@main/lib/observability/sentry-user'
import { createSentryContentFetchTelemetrySink } from '@main/lib/content-fetch/content-fetch-sentry-adapter'
import { getNativeAppearanceForWindow } from '@main/lib/native-appearance'

const BROWSER_SHELL_APP_NAME = 'Radius'
app.setName(BROWSER_SHELL_APP_NAME)
// Install only the cheap admission boundary before any asynchronous startup
// work can request extraction; implementations still wait for actual use.
installContentFetchRuntime()

const DEFAULT_CHAT_CHROME_TITLE = 'New Chat'
const NEW_TAB_SHORTCUT_REFILL_SETTLE_MS = 24

// Mirrors RADIUS_CONTENT_WEB_PREFERENCES in the renderer tab-manager and the
// restored-session webPreferences in browser-window-options.ts.
const RADIUS_CONTENT_WEB_PREFERENCES_BASE = 'enableBlinkFeatures=WebBluetooth,AIPromptAPI,plugins=yes'
// Mirrors `--pane-bg-solid` in browser-shell.css: pre-paint background for
// newly created content frames (the fork plumbs webPreferences.backgroundColor
// to every new render frame), theme resolved at create time.
const RADIUS_CONTENT_PANE_BACKGROUND_LIGHT = '#FCFCFB'
const RADIUS_CONTENT_PANE_BACKGROUND_DARK = '#0F0F0F'

function radiusContentWebPreferencesForNewTab(window: BrowserWindow): string {
  const paneBackground = getNativeAppearanceForWindow(window) === 'dark'
    ? RADIUS_CONTENT_PANE_BACKGROUND_DARK
    : RADIUS_CONTENT_PANE_BACKGROUND_LIGHT
  return `${RADIUS_CONTENT_WEB_PREFERENCES_BASE},backgroundColor=${paneBackground}`
}

type BrowserWindowNativeTabOperationCause = {
  source: 'radius'
  label: string
  operationId?: string
}

type BrowserWindowNativeCreateTabOptions = {
  active?: boolean
  activeIndex?: number
  allowChromeHistory?: boolean
  allowChromeSettings?: boolean
  allowChromeWebUI?: boolean
  allowPopups?: boolean
  autoDiscardable?: boolean
  cause?: BrowserWindowNativeTabOperationCause
  count?: number
  currentWindowCauseJson?: string
  highlighted?: boolean
  index?: number
  lazyBrowserTabs?: boolean
  metadata?: unknown
  partition?: string
  pinned?: boolean
  preloadPath?: string
  emitCreatedEvents?: boolean
  deferCurrentWindowNotification?: boolean
  resultMode?: 'details' | 'webContentsHandleIds' | 'none'
  title?: string
  url?: string
  webPreferences?: string
}

type BrowserWindowNativeTabSnapshot = {
  active?: boolean
  autoDiscardable?: boolean
  browserSurfaceHosted?: boolean
  discarded?: boolean
  focused?: boolean
  frozen?: boolean
  groupId?: number
  highlighted?: boolean
  id?: number
  index?: number
  muted?: boolean
  openerTabId?: number
  pinned?: boolean
  title?: string
  url?: string
  webContentsHandleId?: number
}

type BrowserWindowWithNativeTabs = BrowserWindow & {
  createBrowserTab?: (
    options: BrowserWindowNativeCreateTabOptions,
  ) => BrowserWindowNativeTabSnapshot | null
  createBrowserTabs?: (
    options: BrowserWindowNativeCreateTabOptions,
  ) => Array<BrowserWindowNativeTabSnapshot | number>
  groupBrowserTabs?: (
    tabIds: number[],
    options?: { groupId?: number },
  ) => { id?: number } | null
  setBrowserTabHighlighted?: (
    tabId: number,
    highlighted: boolean,
  ) => BrowserWindowNativeTabSnapshot | null
  updateBrowserTabGroup?: (
    groupId: number,
    options: { title?: string; collapsed?: boolean; color?: string },
  ) => { id?: number } | null
  promoteDetachedWebContents?: (
    webContentsId: number,
    options: {
      currentWindowCauseJson: string
      highlighted: boolean
      index?: number
      pinned?: boolean
    },
  ) => {
    promoted?: boolean
    reason?: string
    activeTabId?: number
    index?: number
  }
  getBrowserTabs?: () => BrowserWindowNativeTabSnapshot[]
  moveBrowserTab?: (tabId: number, toIndex: number) => unknown
  closeBrowserTabFastIfNoBeforeUnload?: (
    tabId: number,
    options: {
      activateTabId?: number
      causeJson: string
      restoreToken?: string
    },
  ) => NativeActiveTabCloseFastResult
}

function closeNativeActiveTabFastForSender(
  sender: WebContents,
  request: NativeActiveTabCloseFastRequest,
): NativeActiveTabCloseFastResult {
  const window = BrowserWindow.fromWebContents(sender) as BrowserWindowWithNativeTabs | null
  if (!window || window.isDestroyed()) {
    return {
      closed: false,
      reason: 'browser-window-unavailable',
      activeTabId: -1,
      revision: 0,
      layoutRevision: 0,
    }
  }
  const closeFast = window.closeBrowserTabFastIfNoBeforeUnload
  if (typeof closeFast !== 'function') {
    return {
      closed: false,
      reason: 'native-fast-close-unavailable',
      activeTabId: -1,
      revision: 0,
      layoutRevision: 0,
    }
  }
  const result = closeFast.call(window, request.tabId, {
    ...(typeof request.activateTabId === 'number'
      ? { activateTabId: request.activateTabId }
      : {}),
    causeJson: request.causeJson,
    ...(request.restoreToken ? { restoreToken: request.restoreToken } : {}),
  })
  return result
}

function nativeTabsForCloseShortcut(
  window: BrowserWindowWithNativeTabs,
): BrowserWindowNativeTabSnapshot[] {
  try {
    return (window.getBrowserTabs?.() ?? [])
      .filter((tab) => (
        Number.isInteger(tab.webContentsHandleId) && Number(tab.webContentsHandleId) > 0
      ))
      .sort((left, right) => Number(left.index ?? 0) - Number(right.index ?? 0))
  } catch (error) {
    console.warn('[browser-shell] failed to inspect native tabs for Cmd+W', error)
    return []
  }
}

function nativeTabHandleId(tab: BrowserWindowNativeTabSnapshot | undefined): number {
  const id = Number(tab?.webContentsHandleId)
  return Number.isInteger(id) && id > 0 ? id : -1
}

function nativeCloseShortcutRecentlyClosedRequest(
  window: BrowserWindow,
  tab: BrowserWindowNativeTabSnapshot,
  orderedTabs: readonly BrowserWindowNativeTabSnapshot[],
  restoreToken: string | undefined,
): BrowserShellRecentlyClosedTabRecordRequest {
  const url = toUserFacingInternalPageUrl(tab.url) || 'about:blank'
  const title = tab.title?.trim() ?? ''
  const openerTabIndex = Number.isInteger(tab.openerTabId) && Number(tab.openerTabId) > 0
    ? orderedTabs.findIndex((candidate) => candidate.id === tab.openerTabId)
    : -1
  return {
    url,
    active: true,
    tabIndex: Math.max(0, orderedTabs.findIndex((candidate) => candidate.id === tab.id)),
    navigationHistory: {
      activeIndex: 0,
      entries: [{
        url,
        ...(title ? { title } : {}),
      }],
    },
    pinned: tab.pinned === true,
    muted: tab.muted === true,
    frozen: tab.frozen === true,
    discarded: tab.discarded === true,
    ...(tab.autoDiscardable === false ? { autoDiscardable: false } : {}),
    ...(title ? { title } : {}),
    ...(openerTabIndex >= 0 ? { openerTabIndex } : {}),
    ...(restoreToken ? { restoreToken } : {}),
    ...(getTabSessionWindowId(window.id)
      ? { windowId: getTabSessionWindowId(window.id) ?? undefined }
      : {}),
  }
}

/**
 * Commit the common Cmd+W case entirely in main/native code. Renderer-owned
 * policy cases deliberately return false so the existing compatibility path
 * still handles terminal focus, pinned tabs, groups, last-tab window policy,
 * and beforeunload UI.
 */
function closeNativeActiveTabForShortcut(window: BrowserWindow): boolean {
  const fallback = (
    _reason: string,
    _detail: Record<string, unknown> = {},
  ): false => false
  if (window.isDestroyed()) return fallback('window-destroyed')
  const nativeWindow = window as BrowserWindowWithNativeTabs
  const closeFast = nativeWindow.closeBrowserTabFastIfNoBeforeUnload
  if (typeof closeFast !== 'function') return fallback('api-unavailable')

  const orderedTabs = nativeTabsForCloseShortcut(nativeWindow)
  if (orderedTabs.length <= 1) return fallback('last-tab', { tabCount: orderedTabs.length })
  // This fork's BrowserWindow snapshot currently exposes the authoritative
  // TabStripModel active row as `focused`; `active` remains the holder
  // highlight mirror for Chrome-extension compatibility. Require native model
  // selection so rapid closes cannot walk a stale highlighted projection.
  const activeTab = nativeActiveTabForClose(orderedTabs)
  const activeTabId = nativeTabHandleId(activeTab ?? undefined)
  if (!activeTab || !Number.isInteger(activeTabId) || activeTabId <= 0) {
    // Consume this keypress: forwarding to renderer policy here could close
    // its stale cached selection after the native model lost its active tab.
    console.warn('[browser-shell] refused Cmd+W without a singular native active tab', {
      windowId: window.id,
      tabs: orderedTabs.map((tab) => ({
        active: tab.active === true,
        focused: tab.focused === true,
        highlighted: tab.highlighted === true,
        id: tab.id ?? null,
        webContentsHandleId: tab.webContentsHandleId ?? null,
      })),
    })
    return true
  }
  // Pinned tabs use Radius's "select an unpinned neighbor" policy. Grouped and
  // surface-hosted tabs need renderer-owned group/surface bookkeeping. A split
  // highlights multiple panes; its successor needs the native layout supplied
  // to the workspace close transaction, not this opener/strip-only fast path.
  if (
    activeTab.pinned === true ||
    Number(activeTab.groupId ?? -1) >= 0 ||
    activeTab.browserSurfaceHosted === true ||
    orderedTabs.filter((tab) => tab.highlighted === true).length > 1
  ) {
    return fallback('renderer-policy', {
      activeTabId,
      browserSurfaceHosted: activeTab.browserSurfaceHosted === true,
      groupId: activeTab.groupId ?? null,
      pinned: activeTab.pinned === true,
    })
  }

  const activeIndex = orderedTabs.findIndex((tab) => nativeTabHandleId(tab) === activeTabId)
  const opener = Number.isInteger(activeTab.openerTabId) && Number(activeTab.openerTabId) > 0
    ? orderedTabs.find((tab) => tab.id === activeTab.openerTabId)
    : undefined
  const successor = opener
    ?? orderedTabs[activeIndex + 1]
    ?? orderedTabs[activeIndex - 1]
  const successorTabId = nativeTabHandleId(successor)
  if (!Number.isInteger(successorTabId) || successorTabId <= 0) {
    return fallback('missing-successor', { activeTabId })
  }

  const profileId = profileWindowManager.getWindowProfileId(window.id)
  const shouldPersist = profileIdShouldPersistBrowserState(profileId)
  const userFacingUrl = toUserFacingInternalPageUrl(activeTab.url) || 'about:blank'
  const restoreToken = shouldPersist &&
    userFacingUrl !== 'about:blank' &&
    !isNewtabUrl(userFacingUrl)
      ? `radius-live-restore:${activeTabId}:${randomUUID()}`
      : undefined
  const cause = {
    source: 'radius',
    label: 'main.shortcut.tabs.close',
    operationId: `main.shortcut.tabs.close:${Date.now()}:${activeTabId}`,
  } satisfies BrowserWindowNativeTabOperationCause
  const request: NativeActiveTabCloseFastRequest = {
    tabId: activeTabId,
    activateTabId: successorTabId,
    causeJson: JSON.stringify(cause),
    ...(restoreToken ? { restoreToken } : {}),
  }

  let result: NativeActiveTabCloseFastResult
  try {
    result = closeFast.call(nativeWindow, activeTabId, {
      activateTabId: successorTabId,
      causeJson: request.causeJson,
      ...(restoreToken ? { restoreToken } : {}),
    })
  } catch (error) {
    console.warn('[browser-shell] native Cmd+W transaction failed', error)
    return fallback('native-transaction-threw', {
      activeTabId,
      error: error instanceof Error ? error.message : String(error),
    })
  }
  if (!result.closed) {
    return fallback('native-transaction-blocked', {
      activeTabId,
      nativeReason: result.reason ?? null,
    })
  }

  const payload: NativeActiveTabCloseCommittedPayload = {
    request,
    result,
  }
  if (!window.webContents.isDestroyed()) {
    window.webContents.send(NATIVE_ACTIVE_TAB_CLOSE_COMMITTED_EVENT, payload)
  }
  if (shouldPersist && !isPrintPreviewUrl(activeTab.url)) {
    void recordRecentlyClosedTab(
      profileId,
      nativeCloseShortcutRecentlyClosedRequest(
        window,
        activeTab,
        orderedTabs,
        restoreToken,
      ),
    ).catch(error => console.error('[native-undo] failed to persist accepted shortcut close', error))
  }
  return true
}

type BrowserTabShortcutFocusBySource = {
  contentTerminal: boolean
  localTerminal: boolean
}

const browserTabShortcutFocusByWindowId = new Map<number, BrowserTabShortcutFocusBySource>()
const browserTabShortcutFocusCleanupWindowIds = new Set<number>()
const pendingNewTabShortcutBurstCleanupWindowIds = new Set<number>()
const pendingNewTabShortcutBurstsByWindowId = new Map<
  number,
  {
    leadingCommitted: boolean
    settleTimer: NodeJS.Timeout
    warmRefillHoldId: string
  }
>()

type CreateManagedWindowOptions = {
  bounds?: Rectangle
  browserTabSessionWindow?: BrowserShellTabSessionSnapshot
  chromeStyle?: BrowserWindowChromeStyle
  profileId?: string
  spaceId?: string
  show?: boolean
  prewarmSpace?: boolean
  restoreContentPolicy?: BrowserShellTabSessionRestorePolicy
  tabSessionWindowId?: string
  beforeLoad?: (window: BrowserWindow) => void
}

type ExtensionPermissionRequest = {
  extensionId?: string
  extensionName?: string
  permissions?: unknown
  origins?: unknown
  warnings?: unknown
  sourceUrl?: string
  tabId?: number
  windowId?: number
}

type ExtensionPermissionRequestApi = {
  setPermissionRequestHandler?: (
    handler: ((request: ExtensionPermissionRequest, callback: (allowed: boolean) => void) => void) | null,
  ) => void
}

type ExtensionIncognitoAccessEntry = {
  extensionId?: string
  enabled?: boolean
}

type IncognitoOptInExtensionApi = {
  getAllExtensions?: () => Array<{ id?: string; name?: string; path?: string }>
  getAllIncognitoAccess?: () => ExtensionIncognitoAccessEntry[]
  loadExtension?: (
    extensionPath: string,
    options?: { allowFileAccess?: boolean; allowTemporarySession?: boolean },
  ) => Promise<{ id?: string; name?: string } | undefined>
}

const profileRegistry = getProfileRegistry()
const profileWindowManager = getProfileWindowManager()
const externalLinkWindowHistory = new ExternalLinkWindowHistory()
const externalLinkDeliveryQueue = new ExternalLinkDeliveryQueue()
const spaceRegistry = getSpaceRegistry()
const spaceIdsByWindow = new Map<number, string>()
const spaceCreationRequests = new Map<number, number>()
const deletingSpaceIds = new Set<string>()
const changingSpaceProfileIds = new Set<string>()
const createdSpaceDrafts = new Map<string, { input: string; space: BrowserShellSpace; completed?: boolean }>()
// Only never-visited speculative windows are disposable. Claiming one removes
// it from this set before it can receive user input or normal close semantics.
const speculativeSpaceWindows = new Set<number>()
const unpersistedSpaceWindows = new Set<number>()
let spaceSessionRouter: ReturnType<typeof createSpaceSessionRouter> | undefined
function getSpaceSessionRouter() {
  return spaceSessionRouter ??= createSpaceSessionRouter({
    spaces: () => spaceRegistry.list(),
    spaceForSession: (profileId, id) => spaceRegistry.spaceForSession(profileId, id),
    // An unreadable snapshot is not an empty Space. Otherwise a placeholder
    // can claim its durable session ID and overwrite the saved tabs on flush.
    readProfile: profileId => readTabSessionProfile(profileId, true),
    newSessionId: id => spaceRegistry.newWindowSessionId(id),
  })
}
function spaceSessionReference(window: BrowserWindow): SpaceSessionReference | null {
  const space = spaceForWindow(window)
  const sessionId = getTabSessionWindowId(window.id)
  return space && sessionId ? { profileId: space.profileId, spaceId: space.id, sessionId } : null
}
function claimSpaceSession(window: BrowserWindow): void {
  profileSpaces.claim(window)
  speculativeSpaceWindows.delete(window.id)
  const wasUnpersisted = unpersistedSpaceWindows.delete(window.id)
  const reference = spaceSessionReference(window)
  if (reference) getSpaceSessionRouter().remember(reference, { durable: true })
  if (wasUnpersisted) void flushTabSessionForWindow(window)
}
function didPersistWindowTabSession(window: BrowserWindow): void {
  profileSpaces.claim(window)
  if (unpersistedSpaceWindows.delete(window.id)) speculativeSpaceWindows.delete(window.id)
  const reference = spaceSessionReference(window)
  if (reference) getSpaceSessionRouter().remember(reference, { durable: true })
}
function spaceForWindow(window: BrowserWindow): BrowserShellSpace | null {
  const id = spaceIdsByWindow.get(window.id)
  const profileId = profileWindowManager.getWindowProfileId(window.id)
  if (!profileId || !profileRegistry.getProfile(profileId)) return null
  return id ? spaceRegistry.get(id) : spaceRegistry.spaceForSession(profileId, getTabSessionWindowId(window.id))
}
function createSpaceRuntime(spaceId: string, source: BrowserWindow, prewarmSpace = false): BrowserWindow {
  const operation = beginSpaceOperation('restore-runtime', { sourceWindowId: source.id, speculative: prewarmSpace })
  try {
    const space = spaceRegistry.get(spaceId)
    if (!space) throw new Error('The selected Space no longer exists.')
    const profileId = space.profileId
    const sourceSession = spaceSessionReference(source)
    if (!sourceSession) throw new Error('Missing source Space session.')
    const { reference, saved } = getSpaceSessionRouter().select(sourceSession, space)
    const window = createAndRegisterManagedWindow({
      profileId, spaceId, prewarmSpace, tabSessionWindowId: reference.sessionId,
      // Retained and transfer-target runtimes are not foreground content until
      // native presentation selects them, even when they have a local active tab.
      restoreContentPolicy: 'inactive-space',
      show: false, bounds: profileSpaceHost(source).getNormalBounds(),
      beforeLoad: window => {
        try { attachProfileSpacePresentation(source, window) }
        catch (error) { window.destroy(); throw error }
      },
      ...(saved ? {
        tabSessionWindowId: saved.id,
        browserTabSessionWindow: { version: 3, tabs: saved.tabs, groups: saved.groups,
          activeTabId: saved.activeTabId, ...(saved.layout ? { layout: saved.layout } : {}) },
      } : {}),
    })
    operation.finish('succeeded', { targetWindowId: window.id, restored: Boolean(saved),
      tabCount: saved?.tabs.length ?? 0, groupCount: saved?.groups.length ?? 0 })
    return window
  } catch (error) {
    operation.finish('failed')
    throw error
  }
}
const browserSurfaces = new BrowserSurfaceRegistry<BrowserWindow>()
configureProfileSpacePresentation({
  present: (source, target) => {
    refreshNativeProfileSpaces()
    const spaces = spaceRegistry.list()
    const from = spaces.findIndex(space => space.id === spaceForWindow(source)?.id)
    const to = spaces.findIndex(space => space.id === spaceForWindow(target)?.id)
    return presentNativeBrowserShellSpace(source.webContents, target.webContents, to < from ? -1 : 1)
  },
  focus: target => {
    try {
      focusSelectedSpaceTab(target)
    } catch (error) { console.warn('[spaces] Could not focus the selected Space', error) }
  },
}, {
  cancelSwitches: window => profileSpaces.cancelPending(window.id),
  hide: window => window.hide(),
  show: window => showWindowRespectingActivationMode(window),
  ready: async window => {
    if (!browserWindowRuntimes.get(window.id)?.adapter) await waitForSpaceWindow(window)
    await waitForNativeBrowserShell(window.webContents)
  },
  selected: (window, persistSelection) => { profileSpaces.activate(window, { persistSelection }) },
  rehost: window => {
    if (!rehostNativeBrowserShell(window.webContents)) throw new Error('Could not reattach retained Space chrome.')
  },
  reportError: error => console.error('[spaces] Surface lifecycle failed', error),
}, {
  // The close settles as not closed, which cancels a quit or update restart
  // through the ordinary veto path and puts the window back on screen.
  closeStalled: stall => {
    console.error('[spaces] A Space window accepted its close and never finished it', stall)
    reportSpaceWindowAnomaly('close-stalled', { ...stall,
      quitting: appQuitRequested, updateRestart: updateRestartWindowCloseGuarded })
  },
}, browserSurfaces)
const profileSpaces = createProfileSpaces({
  beginOperation: beginSpaceOperation,
  diagnostic: (phase, window, source) => recordStartupReadiness(phase, { windowId: window.id, webContentsId: window.webContents.id, sourceWindowId: source?.id,
    surface: browserSurfaces.snapshot(window) }),
  ...(stableProfileWindowEnabled ? { present: async (source: BrowserWindow, target: BrowserWindow) => {
    presentProfileSpace(source, target)
  } } : {}),
  spaceId: window => spaceForWindow(window)?.id ?? null,
  hasSpace: id => Boolean(spaceRegistry.get(id)),
  ready: window => waitForNativeBrowserSpace(window.webContents),
  documentIndependent: window => Boolean(browserWindowRuntimes.get(window.id)?.adapter),
  prepareTransition: (source, target) => {
    refreshNativeProfileSpaces()
    const spaces = spaceRegistry.list()
    const from = spaces.findIndex(space => space.id === spaceForWindow(source)?.id)
    const to = spaces.findIndex(space => space.id === spaceForWindow(target)?.id)
    transitionNativeBrowserShellSpace(source.webContents, target.webContents, to < from ? -1 : 1)
  },
  create: createSpaceRuntime,
  collection: {
    // Standalone popups/PWAs use React chrome and never attach a native Space
    // sidebar. They must not create sibling runtimes or wait for that sidebar
    // in the managed-window beforeShow gate (including deferred retries).
    canPrepare: window => getWindowContext(window).mode === 'browser' && !hasPendingTabTearOut(window.id),
    ids: () => spaceRegistry.list().filter(space => !deletingSpaceIds.has(space.id)).map(space => space.id),
    create: (id, source) => createSpaceRuntime(id, source, true),
    claimed: claimSpaceSession,
    discard: window => { window.destroy() },
    changed: () => publishNativeProfileSpaces(),
    schedule: work => {
      const pending = setImmediate(work)
      return () => clearImmediate(pending)
    },
  },
  selected: spaceId => {
    const space = spaceRegistry.get(spaceId)
    if (space) profileRegistry.markOpened(space.profileId)
    refreshApplicationMenu()
  },
}, browserSurfaces)

async function selectBrowserSpace(source: BrowserWindow, spaceId: string, signal?: AbortSignal): Promise<OpenProfileWindowResult> {
  if (deletingSpaceIds.size || profileSpaceIsClosing(source)) throw new Error('The browser surface is closing.')
  if (getWindowContext(source).mode !== 'browser') throw new Error('Spaces are only available in browser windows.')
  const space = spaceRegistry.get(spaceId)
  const profile = space && profileRegistry.getProfile(space.profileId)
  if (!space || !profile) throw new Error('The selected Space no longer exists.')
  const result = await profileSpaces.switchTo(source, spaceId, signal)
  return { windowId: result.window.id, created: result.created, profile: withProfileNewtabOverride(profile) ?? profile }
}

async function selectBrowserProfileSpace(source: BrowserWindow, profileId: string): Promise<OpenProfileWindowResult> {
  const spaceId = spaceIdForProfileSelection(spaceRegistry.list(), profileId, spaceForWindow(activeProfileSpaceWindow(source))?.id ?? null)
  if (!spaceId) throw new Error('This Profile has no Space. Choose it for a new or existing Space in Settings.')
  return selectBrowserSpace(source, spaceId)
}

async function createBrowserSpace(source: BrowserWindow, input: CreateSpaceInput, draftId: string, signal?: AbortSignal): Promise<BrowserShellSpace> {
  const operation = beginSpaceOperation('create', { sourceWindowId: source.id })
  let reusedDraft = false, rolledBack = false
  try {
    signal?.throwIfAborted()
    if (!spaceForWindow(source) || getWindowContext(source).mode !== 'browser') throw new Error('Spaces are only available in regular browser windows.')
    const key = `${source.id}:${draftId}`
    const fingerprint = JSON.stringify(input)
    let draft = createdSpaceDrafts.get(key)
    reusedDraft = Boolean(draft)
    if (draft && draft.input !== fingerprint) throw new Error('This Space was already created. Retry without changing the saved details.')
    if (!draft) {
      draft = { input: fingerprint, space: spaceRegistry.create(input) }
      createdSpaceDrafts.set(key, draft)
      refreshNativeProfileSpaces()
    }
    let onAbort: (() => void) | undefined
    const cancelled = signal ? new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
    }) : null
    const wait = <T>(operation: Promise<T>): Promise<T> => cancelled ? Promise.race([operation, cancelled]) : operation
    try {
      signal?.throwIfAborted()
      await wait(profileSpaces.prepareSurface(source))
      signal?.throwIfAborted()
      await wait(selectBrowserSpace(source, draft.space.id, signal))
      draft.completed = true
      operation.finish('succeeded', { reusedDraft })
      return draft.space
    } catch (error) {
      if (signal?.aborted && !draft.completed && (!createdSpaceDrafts.has(key) || createdSpaceDrafts.get(key) === draft)) {
        profileSpaces.cancelPending(source.id, draft.space.id)
        if (spaceRegistry.canRemove(draft.space.id) && profileSpaces.discardUnclaimedSpace(draft.space.id)) {
          spaceRegistry.remove(draft.space.id)
          rolledBack = true
          createdSpaceDrafts.delete(key)
          refreshNativeProfileSpaces()
        }
      }
      throw error
    } finally {
      if (onAbort) signal?.removeEventListener('abort', onAbort)
    }
  } catch (error) {
    operation.finish(signal?.aborted || error instanceof ProfileSpaceSwitchCancelledError ? 'cancelled' : 'failed', { reusedDraft, rolledBack })
    throw error
  }
}

function beginBrowserSpaceCreation(source: BrowserWindow): void {
  if (!spaceForWindow(source) || getWindowContext(source).mode !== 'browser') return
  spaceCreationRequests.set(source.id, (spaceCreationRequests.get(source.id) ?? 0) + 1)
  refreshNativeProfileSpaces()
}
const pwaWindowContexts = new Map<number, Exclude<PwaWindowContext, { mode: 'browser' }>>()
let chatMenuStarted = false
let historyImportsStarted = false
const recentChatMenu = createRecentChatMenuCache(() => chatStorage.listRecent(45), refreshApplicationMenu,
  error => console.warn('[browser-shell:chat-history] failed to refresh recent chats', error))
let refreshExtensionActionSessionListeners: RefreshExtensionActionSessionListeners = () => {}
let refreshNewtabOverrideSessionListeners: () => void = () => {}
let appQuitRequested = false
let cancelAppQuitWindowCloseTransaction: (() => void) | null = null
function beginAppWindowCloseTransaction(): () => void {
  return beginWindowCloseTransaction(BrowserWindow.getAllWindows()
    .filter(window => !window.isDestroyed() && !isProfileSpacePresentationHost(window)))
}
const appQuitLifecycle = new AppQuitLifecycle({
  confirm: async () => {
    if (updateRestartWindowCloseGuarded || keychainRecoveryRestartRequested || quitConfirmationSkipped() || !getNativeSettingsPreferences().warnBeforeQuitting) {
      quitDiagnostics.record('confirmation', { skipped: true, accepted: true })
      return true
    }
    quitDiagnostics.record('confirmation', { skipped: false })
    const result = await duringNativeModal(() => dialog.showMessageBox({ type: 'question', title: 'Quit Radius?', message: 'Quit Radius?',
      detail: 'Your windows will close and running tasks will stop. Your tabs will be restored when you reopen Radius.',
      buttons: ['Cancel', 'Quit'], defaultId: 0, cancelId: 0, noLink: true }))
    quitDiagnostics.record('confirmation', { skipped: false, accepted: result.response === 1 })
    return result.response === 1
  },
  prepare: prepareAppQuit,
  closingWindows: () => {
    quitDiagnostics.setPhase('hiding-windows')
    cancelAppQuitWindowCloseTransaction = beginAppWindowCloseTransaction()
    appQuitPresentation.begin(BrowserWindow.getAllWindows()
      .filter(window => !window.isDestroyed() && getWindowContext(window).mode === 'browser'))
    quitDiagnostics.setPhase('voting')
    void quitDiagnostics.flush()
  },
  cleanup: runAppQuitCleanup,
  requestQuit: () => {
    quitDiagnostics.record('native-quit-request', { lifecyclePhase: appQuitLifecycle.phase })
    app.quit()
  },
  requested: () => {
    if (appQuitLifecycle.phase === 'idle') quitDiagnostics.begin()
    appQuitRequested = true
  },
  cancelled: () => {
    quitDiagnostics.finish('cancelled')
    appQuitRequested = false
    cancelProfileSurfaceClosePasses()
    const cancel = cancelAppQuitWindowCloseTransaction
    cancelAppQuitWindowCloseTransaction = null
    cancel?.()
    appQuitPresentation.cancel()
  },
  failed: (error, phase) => {
    quitDiagnostics.record('failed', { failedPhase: phase }, 'error')
    console.error(`[browser-shell] quit ${phase} failed`, error)
    // Only final cleanup runs after all native unload decisions accepted.
    if (phase === 'cleaning') {
      quitDiagnostics.finish('forced-exit')
      void quitDiagnostics.flush().finally(() => app.exit(0))
    }
  },
})
let updateRestartWindowCloseGuarded = false
// The user pressed "Restart Radius" on the sign-in screen because the saved
// sign-in could not be read. They already chose to restart, so the quit
// warning would only ask the same question again. It stays set until the
// process exits: a quit from the gated window is cancelled once while its
// surface is still starting and then requested again, and that second
// request must not stop on the warning with no window left to show it in.
let keychainRecoveryRestartRequested = false
const updateRestartExitGuard = new UpdateRestartExitGuard({
  readProof: createShipItProofReader({
    targetBundlePath: dirname(dirname(dirname(process.execPath))),
    homeDirectory: app.getPath('home'),
  }),
  requestQuit: () => app.quit(),
  forceExit: () => app.exit(0),
  verificationFailed: () => {
    console.warn('[updates] Relaunch acknowledgement could not be verified; cancelling this restart without forcing exit.')
    cancelBrowserShellUpdateRestart()
  },
})
if (process.platform === 'darwin') {
  nativeAutoUpdater.on('before-quit-for-update', () => updateRestartExitGuard.noteNativeHandoff())
}
let updateRestartCloseGeneration = 0
let startupNativeNuxInProgress = false
let startupNativeNuxAuthOnly = false
let startupNativeNuxCloseRequestedAsCompletion = false
let startupNativeNuxBrowserWindow: BrowserWindow | null = null
let startupNativeNuxCompletionPending = false
let startupNativeNuxGettingStartedSeeded = false
let startupNativeNuxPreparation: {
  host: BrowserWindow
  key: string
  promise: Promise<BrowserWindow | null>
} | null = null
let startupAgentRuntimeProvisioningScheduled = false
let startupRadiusCommandRepairScheduled = false

const nativeNuxAnalytics = createNativeNuxAnalytics({
  capture: captureNuxProductAnalyticsEvent,
  appVersion: app.getVersion(),
  isPackaged: app.isPackaged,
})

const APP_QUIT_CLEANUP_TIMEOUT_MS = 2_500
const NATIVE_NUX_STARTUP_STATE_FILE = 'native-nux-startup-state.json'
const NATIVE_NUX_STARTUP_STATE_VERSION = 1
const SKIP_STARTUP_NUX_ENV = 'BROWSER_SHELL_SKIP_STARTUP_NUX'
const ENABLE_CLI_STARTUP_REPAIR_IN_DEV_ENV = 'RADIUS_ENABLE_CLI_STARTUP_REPAIR_IN_DEV'

type NativeNuxStartupState = {
  version?: number
  startedAtMs?: number
  completedAtMs?: number
  gettingStartedTabsPending?: boolean
  gettingStartedTabsSeededAtMs?: number
}

initSentryMain()
reportInterruptedQuit()
startStartupReadinessDiagnostics()
// Flushes fatal-signal-listener registrations the guard blocked during
// startup (see the fatal-signal-guard-install import at the top of this
// file) and reports any blocked after this point.
installFatalSignalGuardSentryReporter()

// Browser-shell should present as a browser, not as an Electron embedder.
// Some sign-in risk systems reject the Electron product token after submit.
app.userAgentFallback = buildBrowserUserAgent(app.userAgentFallback)
configurePictureInPictureExperience()

function nativeNuxStartupStatePath(): string {
  return join(app.getPath('userData'), NATIVE_NUX_STARTUP_STATE_FILE)
}

function readNativeNuxStartupState(): NativeNuxStartupState | null {
  try {
    const path = nativeNuxStartupStatePath()
    if (!existsSync(path)) return null
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as NativeNuxStartupState | null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed
  } catch {
    return null
  }
}

function nativeNuxStartupTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function hasStartedNativeNuxStartup(state = readNativeNuxStartupState()): boolean {
  return (
    state?.version === NATIVE_NUX_STARTUP_STATE_VERSION &&
    nativeNuxStartupTimestamp(state.startedAtMs) !== null
  )
}

function hasCompletedNativeNuxStartup(state = readNativeNuxStartupState()): boolean {
  return (
    state?.version === NATIVE_NUX_STARTUP_STATE_VERSION &&
    nativeNuxStartupTimestamp(state.completedAtMs) !== null
  )
}

function shouldPlayNativeNuxOnStartup(hasStoredProfilesBeforeBootstrap: boolean): boolean {
  if (process.env[SKIP_STARTUP_NUX_ENV] === '1') return false
  const state = readNativeNuxStartupState()
  if (hasCompletedNativeNuxStartup(state)) return false
  if (hasStartedNativeNuxStartup(state)) return true
  return !hasStoredProfilesBeforeBootstrap
}

function writeNativeNuxStartupState(state: NativeNuxStartupState): void {
  try {
    writeJsonAtomic(
      nativeNuxStartupStatePath(),
      {
        version: NATIVE_NUX_STARTUP_STATE_VERSION,
        ...state,
      },
      { space: 2, trailingNewline: false },
    )
  } catch (error) {
    console.warn('[browser-shell:nux] failed to persist startup NUX state:', error)
  }
}

function markNativeNuxStartupStarted(): void {
  const state = readNativeNuxStartupState()
  if (hasCompletedNativeNuxStartup(state)) return
  writeNativeNuxStartupState({
    ...(state ?? {}),
    startedAtMs: nativeNuxStartupTimestamp(state?.startedAtMs) ?? Date.now(),
  })
}

function markNativeNuxStartupCompleted(): void {
  const state = readNativeNuxStartupState()
  writeNativeNuxStartupState({
    ...(state ?? {}),
    startedAtMs: nativeNuxStartupTimestamp(state?.startedAtMs) ?? Date.now(),
    completedAtMs: Date.now(),
    gettingStartedTabsPending: true,
  })
}

function shouldSeedNativeNuxGettingStartedTabs(
  state = readNativeNuxStartupState(),
): boolean {
  return (
    hasCompletedNativeNuxStartup(state) &&
    state?.gettingStartedTabsPending === true &&
    nativeNuxStartupTimestamp(state.gettingStartedTabsSeededAtMs) === null
  )
}

function markNativeNuxGettingStartedTabsSeeded(): void {
  const state = readNativeNuxStartupState()
  if (!state) return
  writeNativeNuxStartupState({
    ...state,
    gettingStartedTabsPending: false,
    gettingStartedTabsSeededAtMs: Date.now(),
  })
}

function scheduleStartupAgentRuntimeProvisioning(
  trigger: 'nux-initial-animation-complete' | 'initial-window-restore-complete',
): void {
  if (startupAgentRuntimeProvisioningScheduled) return
  startupAgentRuntimeProvisioningScheduled = true
  startupDebug('main:agent-runtime-provisioning:scheduled', { trigger })
  void scheduleAgentRuntimeProvisioning().catch((error) => {
    console.warn('[agent-runtime] startup provisioning failed', error)
  })
}

// The repair probes run a login shell and the bundled launcher. They are
// asynchronous, and they still wait until the first window is restored (or the
// first-run animation finished) so they never compete with the first paint.
function scheduleStartupRadiusCommandRepair(
  trigger: 'nux-initial-animation-complete' | 'initial-window-restore-complete',
): void {
  if (startupRadiusCommandRepairScheduled || process.platform !== 'darwin') return
  if (!app.isPackaged && process.env[ENABLE_CLI_STARTUP_REPAIR_IN_DEV_ENV] !== '1') return
  startupRadiusCommandRepairScheduled = true
  startupDebug('main:radius-command-repair:scheduled', {
    packaged: app.isPackaged,
    trigger,
  })
  setImmediate(() => {
    const startedAt = performance.now()
    const durationMs = () => Math.round(performance.now() - startedAt)
    startupDebug('main:radius-command-repair:started')
    void ensureRadiusCommandForCurrentApp().then((result) => {
      if (result.ok) {
        startupDebug('main:radius-command-repair:ready', { version: result.version, durationMs: durationMs() })
        return
      }
      startupDebug('main:radius-command-repair:failed', { durationMs: durationMs() })
      console.warn('[browser-shell:cli] automatic terminal command repair failed:', result.message)
    }).catch((error) => {
      startupDebug('main:radius-command-repair:failed', { durationMs: durationMs() })
      console.warn('[browser-shell:cli] automatic terminal command repair failed:', error)
    })
  })
}

function resolveProfileId(profileId?: string): string {
  const explicitProfileId = profileId && !isPrivateBrowsingProfileId(profileId)
    ? profileId
    : null
  const focusedProfileId = profileWindowManager.getFocusedWindowProfileId()
  const focusedNormalProfileId = focusedProfileId && !isPrivateBrowsingProfileId(focusedProfileId)
    ? focusedProfileId
    : null
  if (explicitProfileId) return explicitProfileId
  const preferred = focusedNormalProfileId
    ?? profileRegistry.getDefaultProfileId()
    ?? ensureDefaultProfile(profileRegistry).id
  return spaceForInitialBrowserWindow(spaceRegistry.list(), undefined, preferred)?.profileId ?? preferred
}

function profileIdShouldPersistBrowserState(profileId: string | null): boolean {
  return !profileId || !isPrivateBrowsingProfileId(profileId)
}

function resolveProfileForWindow(window: BrowserWindow | null): string {
  const profileId = window ? profileWindowManager.getWindowProfileId(window.id) : null
  return resolveProfileId(profileId ?? undefined)
}

function resolveBrowserShellProfileForWindow(
  window: BrowserWindow | null,
): OpenProfileWindowResult['profile'] | null {
  if (!window || window.isDestroyed()) return null
  const profileId = profileWindowManager.getWindowProfileId(window.id)
  return getPrivateBrowsingProfile(profileId) ?? (profileId ? profileRegistry.getProfile(profileId) : null)
}

function getContentViewKeybindingsPreloadPath(): string {
  return join(__dirname, '../preload/contentview-keybindings.js')
}

function newTabShortcutCause(label: string, count = 1): BrowserWindowNativeTabOperationCause {
  return {
    source: 'radius',
    label,
    operationId: `${label}:${Math.max(1, Math.floor(count))}:${randomUUID()}`,
  }
}

function newTabShortcutCauseJson(cause: BrowserWindowNativeTabOperationCause): string {
  return JSON.stringify(cause)
}

function requestNewTabAddressBarFocus(
  window: BrowserWindow,
  targetTabId: number,
  cause: BrowserWindowNativeTabOperationCause,
): void {
  const operationId = cause.operationId?.trim() ?? ''
  if (
    window.isDestroyed() ||
    window.webContents.isDestroyed() ||
    !Number.isInteger(targetTabId) ||
    targetTabId <= 0 ||
    operationId.length === 0
  ) {
    return
  }
  window.webContents.send(
    NEW_TAB_ADDRESS_BAR_FOCUS_REQUEST_CHANNEL,
    { operationId, targetTabId } satisfies NewTabAddressBarFocusRequest,
  )
}

function setBrowserTabShortcutFocusState(
  window: BrowserWindow,
  state: BrowserTabShortcutFocusState,
): void {
  const current = browserTabShortcutFocusByWindowId.get(window.id) ?? {
    contentTerminal: false,
    localTerminal: false,
  }
  // Local terminal panes and the guest content-terminal relay report focus
  // independently, so track them per source instead of last-write-wins.
  // Calls without a source predate per-source tracking and come from the
  // content-terminal relay.
  if (state.source === 'local-terminal') {
    current.localTerminal = state.terminal === true
  } else {
    current.contentTerminal = state.terminal === true
  }
  browserTabShortcutFocusByWindowId.set(window.id, current)
  if (browserTabShortcutFocusCleanupWindowIds.has(window.id)) return
  browserTabShortcutFocusCleanupWindowIds.add(window.id)
  window.once('closed', () => {
    browserTabShortcutFocusCleanupWindowIds.delete(window.id)
    browserTabShortcutFocusByWindowId.delete(window.id)
  })
}

function isBrowserTabShortcutTerminalFocused(windowId: number): boolean {
  const state = browserTabShortcutFocusByWindowId.get(windowId)
  return state !== undefined && (state.localTerminal || state.contentTerminal)
}

function revealBrowserSpaceWindow(window: BrowserWindow): void {
  if (stableProfileWindowEnabled) {
    // Dock activation can arrive before ready-to-show or name an inactive
    // retained runtime. Reveal its physical host without selecting that
    // runtime in just the JS controller: native chrome/viewport ownership
    // must remain on the already-presented Space.
    const host = profileSpaceHost(window)
    if (host.isDestroyed()) return
    if (host.isMinimized()) host.restore()
    showWindowRespectingActivationMode(host)
    return
  }
  if (window.isMinimized()) window.restore()
  for (const sibling of profileSpaces.activate(window)) sibling.hide()
  showWindowRespectingActivationMode(window)
}

function focusedBrowserShellWindowForShortcut(options: { targetWindow?: BrowserWindow }): BrowserWindow | null {
  if (options.targetWindow && !options.targetWindow.isDestroyed()) {
    return activeProfileSpaceWindow(options.targetWindow)
  }
  const focused = BrowserWindow.getFocusedWindow()
  if (focused && !focused.isDestroyed() && profileWindowManager.getWindowProfileId(focused.id)) {
    return activeProfileSpaceWindow(focused)
  }
  return findHostBrowserShellWindow()
}

// --- Warm newtab surface handoff (opt-in experiment) -------------------------
// Production Cmd+T relies on Chromium's normal WebContents/new-tab path. When
// explicitly enabled for comparison, the shell keeps ONE hidden, detached
// chat surface per window and promotes it on the first press of a Cmd+T burst.
// Every failure mode falls back to the unchanged native immediate-load create.
// Protocol: @shared/tabs/warm-newtab-surface.

type WarmNewtabRendererState = {
  ready: boolean
  webContentsId: number | null
  presentationSeed: NewtabPresentationSeed | null
}

const warmNewtabStateByShellWebContentsId = new Map<number, WarmNewtabRendererState>()
const nativeWindowNewtabServices = new Map<number, {
  surface: import('./browser-runtime/window-warm-surface').WindowWarmSurface
  policy: ReturnType<typeof import('./browser-runtime/window-newtab-policy').createWindowNewtabPolicy>
}>()
observeSettingsPreferenceChanges(payload => {
  for (const service of nativeWindowNewtabServices.values()) {
    service.policy.update(payload)
    service.surface.refresh()
  }
})
const warmNewtabCleanupInstalledShellWebContentsIds = new Set<number>()

function ensureWarmNewtabRendererStateCleanup(sender: WebContents): void {
  if (warmNewtabCleanupInstalledShellWebContentsIds.has(sender.id)) return
  warmNewtabCleanupInstalledShellWebContentsIds.add(sender.id)
  const clear = (): void => {
    warmNewtabStateByShellWebContentsId.delete(sender.id)
  }
  // A destroyed or reloading shell has no keeper listening anymore; a stale
  // ready state or presentation seed must not survive that renderer.
  sender.once('destroyed', () => {
    warmNewtabCleanupInstalledShellWebContentsIds.delete(sender.id)
    clear()
  })
  sender.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) clear()
  })
}

function registerWarmNewtabSurfaceHandlers(): void {
  ipcMain.on(WARM_NEWTAB_AVAILABILITY_CHANNEL, (event, payload: WarmNewtabAvailabilityPayload) => {
    const sender = event.sender
    const window = BrowserWindow.fromWebContents(sender)
    if (window && browserWindowRuntimes.has(window.id)) return
    const existing = warmNewtabStateByShellWebContentsId.get(sender.id)
    const presentationSeed = parseNewtabPresentationSeed(payload?.presentationSeed)
      ?? existing?.presentationSeed
      ?? null
    warmNewtabStateByShellWebContentsId.set(sender.id, {
      ready: payload?.ready === true,
      webContentsId: payload?.ready === true && Number.isInteger(payload?.webContentsId)
        ? Number(payload.webContentsId)
        : null,
      presentationSeed,
    })
    ensureWarmNewtabRendererStateCleanup(sender)
  })

  ipcMain.on(
    WARM_NEWTAB_STAGE_PRESENTATION_SEED_CHANNEL,
    (event, payload: WarmNewtabStagePresentationSeedPayload) => {
      const window = BrowserWindow.fromWebContents(event.sender)
      const service = window && nativeWindowNewtabServices.get(window.id)
      if (service) {
        service.policy.update(getSettingsPreferencesPayload())
        service.surface.refresh()
        event.returnValue = true
        return
      }
      if (window && browserWindowRuntimes.has(window.id)) {
        event.returnValue = false
        return
      }
      const presentationSeed = parseNewtabPresentationSeed(payload?.presentationSeed)
      if (!presentationSeed) {
        event.returnValue = false
        return
      }
      // This sync, memory-only update closes the narrow race where the user
      // changes a default and immediately presses Cmd+T before the ordinary
      // availability IPC reaches main. Retire the old prepared surface at the
      // same time so it cannot present the previous permission/effort value.
      warmNewtabStateByShellWebContentsId.set(event.sender.id, {
        ready: false,
        webContentsId: null,
        presentationSeed,
      })
      ensureWarmNewtabRendererStateCleanup(event.sender)
      event.returnValue = true
    },
  )
}

let newTabShortcutBurstSequence = 0

/**
 * Atomically promote the exact prepared warm WebContents from the main
 * process. Returns true only after native membership/activation committed;
 * false means the caller must synchronously create exactly one cold tab.
 */
function tryPromoteWarmNewtabSurfaceForShortcut(window: BrowserWindow): boolean {
  if (isWarmNewtabSurfaceDisabled()) return false
  if (window.isDestroyed()) return false
  const managed = nativeWindowNewtabServices.get(window.id)
  if (managed) return managed.surface.promote({
    currentWindowCauseJson: newTabShortcutCauseJson(newTabShortcutCause('main.shortcut.tabs.new')),
    highlighted: true,
  })
  if (browserWindowRuntimes.has(window.id)) return false
  const shellWebContents = window.webContents
  const state = warmNewtabStateByShellWebContentsId.get(shellWebContents.id)
  if (state?.ready !== true || !state.webContentsId) return false
  const webContentsId = state.webContentsId
  // Consume optimistically: the keeper re-reports availability after the
  // adopt/refill, so a burst's later presses use the native path.
  warmNewtabStateByShellWebContentsId.set(shellWebContents.id, {
    ...state,
    ready: false,
    webContentsId: null,
  })
  const nativeWindow = window as BrowserWindowWithNativeTabs
  const cause = newTabShortcutCause('main.shortcut.tabs.new')
  let result: ReturnType<NonNullable<BrowserWindowWithNativeTabs['promoteDetachedWebContents']>> | null = null
  try {
    result = nativeWindow.promoteDetachedWebContents?.(webContentsId, {
      currentWindowCauseJson: newTabShortcutCauseJson(cause),
      highlighted: true,
    }) ?? null
  } catch (error) {
    console.warn('[browser-shell:tabs] warm newtab native promotion threw; using cold path', {
      error,
      webContentsId,
      windowId: window.id,
    })
  }
  if (result?.promoted === true) return true

  shellWebContents.send(
    WARM_NEWTAB_PROMOTION_REJECTED_CHANNEL,
    { webContentsId } satisfies WarmNewtabPromotionRejectedPayload,
  )
  console.warn('[browser-shell:tabs] warm newtab native promotion rejected; using cold path', {
    reason: result?.reason ?? 'native-promote-api-unavailable',
    webContentsId,
    windowId: window.id,
  })
  return false
}

function newtabPresentationSeedForWindow(window: BrowserWindow, scope?: import('./browser-runtime/split-url-policy').NewtabSeedScope): NewtabPresentationSeed | null {
  const managed = nativeWindowNewtabServices.get(window.id)
  if (managed) return managed.policy.seed(scope)
  return warmNewtabStateByShellWebContentsId.get(window.webContents.id)?.presentationSeed ?? null
}

function createNativeBlankBrowserTab(
  window: BrowserWindow,
  options: { active?: boolean } = {},
): { cause: BrowserWindowNativeTabOperationCause; targetTabId: number } | null {
  if (window.isDestroyed()) return null
  const profile = resolveBrowserShellProfileForWindow(window)
  if (!profile) return null

  const nativeWindow = window as BrowserWindowWithNativeTabs
  if (typeof nativeWindow.createBrowserTab !== 'function') {
    throw new Error('This Electron build does not expose BrowserWindow.createBrowserTab().')
  }

  const targetUrl = withNewtabPresentationSeed(
    resolveInternalPageAlias(NEWTAB_URL),
    newtabPresentationSeedForWindow(window),
  )
  const active = options.active !== false
  const metadata = metadataWithRadiusCoreSurfaceInstanceForInternalPageUrl(undefined, targetUrl)
  const cause = newTabShortcutCause('main.shortcut.tabs.new')
  // The tab is created at its real newtab URL: the active tab loads
  // immediately at birth (no deferred materialize window), a background tab
  // restores natively with a pending entry that loads on first show.
  const created = nativeWindow.createBrowserTab({
    active,
    allowChromeHistory: profile.allowChromeHistory !== false,
    allowChromeSettings: profile.allowChromeSettings !== false,
    allowChromeWebUI: profile.allowChromeWebUI !== false,
    allowPopups: true,
    autoDiscardable: true,
    cause,
    currentWindowCauseJson: newTabShortcutCauseJson(cause),
    highlighted: active,
    metadata,
    partition: profile.partition,
    preloadPath: getContentViewKeybindingsPreloadPath(),
    resultMode: 'details',
    title: DEFAULT_CHAT_CHROME_TITLE,
    url: targetUrl,
    webPreferences: radiusContentWebPreferencesForNewTab(window),
  })
  const targetTabId = nativeTabHandleId(created ?? undefined)
  return targetTabId > 0 ? { cause, targetTabId } : null
}

function createNativeBlankBrowserTabs(
  window: BrowserWindow,
  count: number,
  options: {
    active?: boolean
    cause?: BrowserWindowNativeTabOperationCause
    index?: number
  } = {},
): number[] {
  if (window.isDestroyed()) return []
  const profile = resolveBrowserShellProfileForWindow(window)
  if (!profile) return []

  const normalizedCount = Math.max(1, Math.floor(count))
  const nativeWindow = window as BrowserWindowWithNativeTabs
  if (typeof nativeWindow.createBrowserTabs !== 'function') {
    throw new Error('This Electron build does not expose BrowserWindow.createBrowserTabs().')
  }

  const targetUrl = withNewtabPresentationSeed(
    resolveInternalPageAlias(NEWTAB_URL),
    newtabPresentationSeedForWindow(window),
  )
  const metadata = metadataWithRadiusCoreSurfaceInstanceForInternalPageUrl(undefined, targetUrl)
  const cause = options.cause ?? newTabShortcutCause('main.shortcut.tabs.new-burst', normalizedCount)
  const active = options.active !== false
  // Every burst tab is created at its real newtab URL. The ACTIVE tab loads
  // immediately at birth (native load_immediately = active). Burst BACKGROUND
  // tabs stay deferred: lazyBrowserTabs keeps them as real holder/model tabs
  // with deferred navigation, which load natively when first shown.
  const created = nativeWindow.createBrowserTabs({
    active,
    activeIndex: active ? normalizedCount - 1 : -1,
    allowChromeHistory: profile.allowChromeHistory !== false,
    allowChromeSettings: profile.allowChromeSettings !== false,
    allowChromeWebUI: profile.allowChromeWebUI !== false,
    allowPopups: true,
    autoDiscardable: true,
    cause,
    count: normalizedCount,
    currentWindowCauseJson: newTabShortcutCauseJson(cause),
    deferCurrentWindowNotification: true,
    emitCreatedEvents: false,
    highlighted: false,
    ...(typeof options.index === 'number' ? { index: options.index } : {}),
    lazyBrowserTabs: true,
    metadata,
    partition: profile.partition,
    preloadPath: getContentViewKeybindingsPreloadPath(),
    resultMode: 'webContentsHandleIds',
    title: DEFAULT_CHAT_CHROME_TITLE,
    url: targetUrl,
    webPreferences: radiusContentWebPreferencesForNewTab(window),
  })
  const createdTabIds = Array.isArray(created)
    ? created.filter((id): id is number => Number.isInteger(id) && id > 0)
    : []
  return createdTabIds
}

function populateNativeGettingStartedTabGroup(window: BrowserWindow): boolean {
  if (window.isDestroyed()) return false
  const profile = resolveBrowserShellProfileForWindow(window)
  if (!profile) return false

  const nativeWindow = window as BrowserWindowWithNativeTabs
  if (
    typeof nativeWindow.createBrowserTab !== 'function' ||
    typeof nativeWindow.groupBrowserTabs !== 'function' ||
    typeof nativeWindow.updateBrowserTabGroup !== 'function' ||
    typeof nativeWindow.setBrowserTabHighlighted !== 'function'
  ) {
    throw new Error('This Electron build does not expose the native tab-group APIs.')
  }

  const cause = newTabShortcutCause(
    'main.dev.populate-new-user-education-tabs',
    GETTING_STARTED_TAB_URLS.length,
  )
  const createTab = nativeWindow.createBrowserTab.bind(nativeWindow)
  return ensureGettingStartedTabGroup(window, (url) => createTab({
    active: false,
    allowChromeHistory: profile.allowChromeHistory !== false,
    allowChromeSettings: profile.allowChromeSettings !== false,
    allowChromeWebUI: profile.allowChromeWebUI !== false,
    allowPopups: true,
    autoDiscardable: true,
    cause,
    currentWindowCauseJson: newTabShortcutCauseJson(cause),
    highlighted: false,
    partition: profile.partition,
    preloadPath: getContentViewKeybindingsPreloadPath(),
    resultMode: 'details',
    url,
    webPreferences: radiusContentWebPreferencesForNewTab(window),
  }))
}

// Bringing a browser in again adds a Space's new source tabs through the
// window that has the Space open: that window saves over anything written to
// the Space's stored tabs underneath it.
setLiveSpaceTabAdder((sessionIdPrefix, tabs) => {
  const windows = BrowserWindow.getAllWindows().filter(window => !window.isDestroyed() &&
    getTabSessionWindowId(window.id)?.startsWith(sessionIdPrefix)) as BrowserWindowWithNativeTabs[]
  const target = windows[0]
  const profile = resolveBrowserShellProfileForWindow(target ?? null)
  if (!target || !profile || typeof target.createBrowserTab !== 'function' ||
    windows.some(window => typeof window.getBrowserTabs !== 'function')) return null
  const createTab = target.createBrowserTab.bind(target)
  const cause = newTabShortcutCause('main.import.add-missing-tabs', tabs.length)
  return addMissingTabsToLiveWindow(
    windows.flatMap(window => window.getBrowserTabs?.().map(tab => tab.url) ?? []),
    tabs,
    (tab) => {
      const created = createTab({
        active: false,
        allowChromeHistory: profile.allowChromeHistory !== false,
        allowChromeSettings: profile.allowChromeSettings !== false,
        allowChromeWebUI: profile.allowChromeWebUI !== false,
        allowPopups: true,
        autoDiscardable: true,
        cause,
        currentWindowCauseJson: newTabShortcutCauseJson(cause),
        highlighted: false,
        partition: profile.partition,
        ...(tab.pinned ? { pinned: true } : {}),
        preloadPath: getContentViewKeybindingsPreloadPath(),
        resultMode: 'details',
        ...(tab.title ? { title: tab.title } : {}),
        url: tab.url,
        webPreferences: radiusContentWebPreferencesForNewTab(target),
      })
      return Number.isInteger(created?.id) && Number(created?.id) > 0
    },
  )
})

let nativeNewTabShortcutFallbackLogged = false

function dispatchNewTabShortcutFallback(
  window: BrowserWindow,
  count: number,
  error: unknown,
): void {
  if (!nativeNewTabShortcutFallbackLogged) {
    nativeNewTabShortcutFallbackLogged = true
    console.warn(
      '[browser-shell:tabs] native new-tab shortcut failed; dispatching tabs.new to the renderer:',
      error,
    )
  }
  for (let i = 0; i < count; i += 1) {
    dispatchBrowserShortcut('tabs.new', {
      source: 'keyboard',
      targetWindow: window,
    })
  }
}

function settlePendingNewTabShortcutBurst(windowId: number): void {
  const pending = pendingNewTabShortcutBurstsByWindowId.get(windowId)
  if (!pending) return
  pendingNewTabShortcutBurstsByWindowId.delete(windowId)
  const window = BrowserWindow.fromId(windowId)
  if (!window || window.isDestroyed()) return
  nativeWindowNewtabServices.get(window.id)?.surface.release(pending.warmRefillHoldId)
  window.webContents.send(
    WARM_NEWTAB_BURST_SETTLED_CHANNEL,
    { requestId: pending.warmRefillHoldId } satisfies WarmNewtabBurstSettledPayload,
  )
}

function scheduleNativeBlankBrowserTabShortcut(window: BrowserWindow): void {
  let pending = pendingNewTabShortcutBurstsByWindowId.get(window.id)
  if (pending) {
    clearTimeout(pending.settleTimer)
    pending.settleTimer = setTimeout(
      () => settlePendingNewTabShortcutBurst(window.id),
      NEW_TAB_SHORTCUT_REFILL_SETTLE_MS,
    )
  } else {
    newTabShortcutBurstSequence += 1
    const warmRefillHoldId =
      `warm-newtab-burst:${window.id}:${newTabShortcutBurstSequence}:${Date.now()}`
    pending = {
      leadingCommitted: false,
      settleTimer: setTimeout(
        () => settlePendingNewTabShortcutBurst(window.id),
        NEW_TAB_SHORTCUT_REFILL_SETTLE_MS,
      ),
      warmRefillHoldId,
    }
    pendingNewTabShortcutBurstsByWindowId.set(window.id, pending)
    nativeWindowNewtabServices.get(window.id)?.surface.hold(warmRefillHoldId)
    window.webContents.send(
      WARM_NEWTAB_BURST_STARTED_CHANNEL,
      { requestId: warmRefillHoldId } satisfies WarmNewtabBurstStartedPayload,
    )
  }

  // Every keypress is a user-visible native mutation and owns the active-tab
  // focus handoff. Keeping repeats active prevents input from remaining owned
  // by an older omnibar while a newer tab is being created.
  const isLeadingPress = !pending.leadingCommitted
  if (isLeadingPress && tryPromoteWarmNewtabSurfaceForShortcut(window)) {
    pending.leadingCommitted = true
  } else {
    try {
      const cause = newTabShortcutCause('main.shortcut.tabs.new')
      const createdTabIds = createNativeBlankBrowserTabs(window, 1, {
        active: true,
        cause,
      })
      if (createdTabIds.length === 0) {
        throw new Error('Native new-tab create returned no tab.')
      }
      if (isLeadingPress) pending.leadingCommitted = true
      requestNewTabAddressBarFocus(window, createdTabIds[0], cause)
    } catch (error) {
      if (isLeadingPress) pending.leadingCommitted = true
      dispatchNewTabShortcutFallback(window, 1, error)
    }
  }

  if (!pendingNewTabShortcutBurstCleanupWindowIds.has(window.id)) {
    pendingNewTabShortcutBurstCleanupWindowIds.add(window.id)
    window.once('closed', () => {
      const closingPending = pendingNewTabShortcutBurstsByWindowId.get(window.id)
      if (closingPending) clearTimeout(closingPending.settleTimer)
      pendingNewTabShortcutBurstsByWindowId.delete(window.id)
      pendingNewTabShortcutBurstCleanupWindowIds.delete(window.id)
    })
  }
}

function resolveDownloadScopeForWindow(window: BrowserWindow | null): string | null {
  return resolveBrowserShellProfileForWindow(window)?.partition ?? null
}

function extensionAccessAllowedForWindow(window: BrowserWindow | null): boolean {
  const profile = resolveBrowserShellProfileForWindow(window)
    ?? profileRegistry.getProfile(resolveProfileForWindow(window))
  return profileAllowsExtensionAccess(profile)
}

function uniqueExtensionIds(extensionIds: readonly string[]): string[] {
  return [...new Set(extensionIds
    .map((entry) => String(entry || '').trim())
    .filter(Boolean))]
}

function readIncognitoOptInExtensionIds(profile: OpenProfileWindowResult['profile'] | null): string[] {
  if (!profile || isPrivateBrowsingProfileId(profile.id)) return []
  const extensions = (session.fromPartition(profile.partition).extensions ?? {}) as IncognitoOptInExtensionApi
  if (!extensions.getAllIncognitoAccess) return []
  try {
    return uniqueExtensionIds(extensions.getAllIncognitoAccess()
      .filter((entry) => entry?.enabled === true && typeof entry.extensionId === 'string')
      .map((entry) => String(entry.extensionId || '').trim()))
  } catch (error) {
    console.warn('[browser-shell:private-browsing] failed to read incognito extension access', {
      profileId: profile.id,
      error: error instanceof Error ? error.message : String(error),
    })
    return []
  }
}

function privateAllowedExtensionIdsForIncognitoWindow(
  incognitoOptInExtensionIds: readonly string[],
): string[] {
  return uniqueExtensionIds([RADIUS_CORE_EXTENSION_ID, ...incognitoOptInExtensionIds])
}

function incognitoOptInExtensionIdsForPrivateLoad(
  incognitoOptInExtensionIds: readonly string[],
): string[] {
  return uniqueExtensionIds(incognitoOptInExtensionIds)
    .filter((extensionId) => extensionId !== RADIUS_CORE_EXTENSION_ID)
}

async function loadIncognitoOptInExtensionsForPrivateProfile(
  sourceProfile: OpenProfileWindowResult['profile'] | null,
  privateProfile: OpenProfileWindowResult['profile'],
  allowedExtensionIds: string[],
): Promise<void> {
  if (!sourceProfile || allowedExtensionIds.length === 0) return

  const sourceExtensions = (session.fromPartition(sourceProfile.partition).extensions ?? {}) as IncognitoOptInExtensionApi
  const privateExtensions = (session.fromPartition(privateProfile.partition).extensions ?? {}) as IncognitoOptInExtensionApi
  if (!sourceExtensions.getAllExtensions || !privateExtensions.loadExtension) return

  const installed = new Map(sourceExtensions.getAllExtensions()
    .map((extension) => [String(extension.id || '').trim(), extension] as const)
    .filter(([extensionId, extension]) => Boolean(extensionId && extension?.path)))
  for (const extensionId of allowedExtensionIds) {
    const extension = installed.get(extensionId)
    const extensionPath = typeof extension?.path === 'string' ? extension.path : ''
    if (!extensionPath) continue
    try {
      await privateExtensions.loadExtension(extensionPath, {
        allowFileAccess: true,
        allowTemporarySession: true,
      })
      console.info('[browser-shell:private-browsing] loaded incognito extension opt-in', {
        sourceProfileId: sourceProfile.id,
        privateProfileId: privateProfile.id,
        extensionId,
      })
    } catch (error) {
      console.warn('[browser-shell:private-browsing] incognito extension opt-in failed', {
        sourceProfileId: sourceProfile.id,
        privateProfileId: privateProfile.id,
        extensionId,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

let publishNativeProfileSpaces = () => {}
function refreshNativeProfileSpaces(): void {
  for (const runtime of browserWindowRuntimes.values()) runtime.refreshPresentation()
  publishNativeProfileSpaces()
  if (appQuitRequested) return
  const surfaces = new Set(BrowserWindow.getAllWindows().filter(window =>
    !window.isDestroyed() && spaceForWindow(window) && getWindowContext(window).mode === 'browser')
    .map(window => profileSpaces.activeWindowFor(window)))
  for (const source of surfaces) {
    if (profileSpaceIsClosing(source)) continue
    void profileSpaces.prepareAllSpaces(source).catch(error => {
      console.error('[spaces] Could not prepare the Space catalog', error)
    })
  }
}
function broadcastProfilesUpdated(): void {
  refreshNativeProfileSpaces()
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue
    window.webContents.send(PROFILES_UPDATED_EVENT)
  }
}

function refreshNewtabOverrideSessionRefreshListeners(): void {
  refreshNewtabOverrideSessionListeners()
  refreshNewtabOverrideSessionListeners = registerNewtabOverrideProfileRefreshHandlers({
    listProfiles: () => profileRegistry.listProfiles(),
    onChanged: () => {
      registerExtensionWindowCreateHandlers()
      broadcastProfilesUpdated()
    },
  })
}

function syncMainRadiusLanguage(): boolean {
  const previousLocale = getRadiusLocale()
  const nextLocale = syncRadiusLanguage(
    getNativeSettingsPreferences().language,
    getPreferredSystemLocale(),
  )
  return nextLocale !== previousLocale
}

let sidebarPreferences: Pick<NativeSettingsPreferences, 'spaceSwipeHaptics' | 'stackSplitTabFavicons' | 'sidebarOnRight'> | undefined
function nativeSidebarPreferences() {
  return sidebarPreferences ??= getNativeSettingsPreferences()
}

function handleSettingsPreferenceSideEffects(updates: Partial<NativeSettingsPreferences>): void {
  applyGeneralRuntimeSettings(updates)
  if ('language' in updates) {
    if (syncMainRadiusLanguage()) {
      refreshApplicationMenu()
    }
    refreshSettingsWindow()
  }
  if ('appIcon' in updates) applySelectedAppIcon()
  if ('sidebarOnRight' in updates || 'spaceSwipeHaptics' in updates || 'stackSplitTabFavicons' in updates) {
    sidebarPreferences = undefined
    publishNativeProfileSpaces()
  }
  if ('updateAutomatically' in updates) refreshAutomaticUpdateSettings()
  if ('disableExtensionNewtabOverrides' in updates) {
    registerExtensionWindowCreateHandlers()
    broadcastProfilesUpdated()
  }
  if ('addCoAuthorTrailer' in updates) {
    resetIdlePiSessions()
  }
}

function broadcastKeybindingsUpdated(): void {
  const snapshot = getBrowserKeybindingsSnapshot()
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue
    window.webContents.send(BROWSER_KEYBINDINGS_UPDATED_CHANNEL, snapshot)
  }
}

function resolveBrowserShellAssetPath(relativePath: string): string {
  const packagedResourcesPath = (process as typeof process & { resourcesPath?: string }).resourcesPath
  const assetsRoot = app.isPackaged
    ? join(packagedResourcesPath ?? app.getAppPath(), 'assets')
    : join(app.getAppPath(), 'assets')

  return join(assetsRoot, relativePath)
}

function resolveNativeNuxBrandFontPath(relativePath: string): string {
  if (app.isPackaged) return resolveBrowserShellAssetPath(join('brand/fonts', relativePath))
  return join(app.getAppPath(), '../packages/brand/src/fonts', relativePath)
}

function resolveNativeNuxOrnamentPath(relativePath: string): string {
  if (app.isPackaged) {
    return resolveBrowserShellAssetPath(join('brand/ornaments', relativePath))
  }
  return join(app.getAppPath(), '../packages/brand/src/assets/ornaments', relativePath)
}

function resolveNativeNuxBrandLogoPath(fileName: string): string {
  if (app.isPackaged) return resolveBrowserShellAssetPath(join('auth/logos', fileName))
  return join(app.getAppPath(), '../packages/brand/src/assets/logos', fileName)
}

function isAllowedNativeNuxExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function nativeNuxAssets(): NonNullable<NativeNuxWindowData['assets']> {
  return {
    sansRegularFontPath: resolveNativeNuxBrandFontPath('fk/FKGroteskTrial-Regular.otf'),
    sansMediumFontPath: resolveNativeNuxBrandFontPath('fk/FKGroteskTrial-Medium.otf'),
    accentFontPath: resolveNativeNuxBrandFontPath('fk/FKRasterRomanCompactTrial-Blended.otf'),
    monoRegularFontPath: resolveNativeNuxBrandFontPath('dm-mono/dm-mono-400.ttf'),
    monoMediumFontPath: resolveNativeNuxBrandFontPath('dm-mono/dm-mono-500.ttf'),
    splashLogoImagePath: resolveNativeNuxBrandLogoPath('logomark.png'),
    authLogoImagePath: resolveNativeNuxBrandLogoPath('logomark-solid.png'),
    cardOpeningFramePaths: Array.from({ length: 35 }, (_value, index) =>
      resolveNativeNuxOrnamentPath(join('card-opening', `frame_${index + 1}.png`)),
    ),
    subscriptionHeroImagePath: resolveBrowserShellAssetPath('settings/nux/connect-agents-hero.png'),
    privacyHeroImagePath: resolveBrowserShellAssetPath('settings/nux/privacy-hero.png'),
    defaultBrowserHeroImagePath: resolveBrowserShellAssetPath('settings/nux/default-browser-hero.png'),
    ghosttyLogoImagePath: resolveBrowserShellAssetPath('settings/editor-icons/ghostty.svg'),
    stampPageBackgroundImagePath: resolveBrowserShellAssetPath('settings/nux/stamp_page_background.png'),
  }
}

function nativeNuxCanShowCredentialTypeAsAuthOption(
  credentialType: BrowserShellAgentCredentialType | undefined,
): credentialType is Extract<BrowserShellAgentCredentialType, 'ambient' | 'api-key' | 'oauth'> {
  return credentialType === 'ambient' || credentialType === 'api-key' || credentialType === 'oauth'
}

function nativeNuxAgentHarnesses(): NonNullable<NativeNuxWindowData['agentHarnesses']> {
  return parseAgentHarnessSettingsConfigSources(listAgentHarnessSettingsConfigSources())
    .filter((config) => config.runtimeProvider)
    .map((config) => ({
      id: config.id,
      label: config.shortLabel ?? config.label,
      logo: config.logo,
      ...(config.overview ? { overview: config.overview } : {}),
      ...(config.defaultSetupLane ? { defaultSetupLane: config.defaultSetupLane } : {}),
      setupLanes: config.setupLanes
        .filter((lane) => nativeNuxCanShowCredentialTypeAsAuthOption(lane.credentialType))
        .map((lane) => {
          const apiKeyField = lane.fields?.find((field) => field.id === 'apiKey')
          return {
            id: lane.id,
            credentialType: lane.credentialType as Extract<BrowserShellAgentCredentialType, 'ambient' | 'api-key' | 'oauth'>,
            label: lane.label,
            ...(lane.description ? { description: lane.description } : {}),
            ...(lane.primaryActionLabel ? { primaryActionLabel: lane.primaryActionLabel } : {}),
            ...(apiKeyField?.placeholder ? { apiKeyPlaceholder: apiKeyField.placeholder } : {}),
          }
        }),
      ...(config.advancedSetup?.description ? { helpDescription: config.advancedSetup.description } : {}),
      ...(config.advancedSetup?.docsUrl ? { docsUrl: config.advancedSetup.docsUrl } : {}),
    }))
    .filter((config) => config.setupLanes.length > 0)
}

function nativeNuxHasUsableHarnessAuth(status: {
  connected?: boolean
  credentialType?: BrowserShellAgentCredentialType
} | null | undefined): boolean {
  return status?.connected === true
    && (
      status.credentialType === 'oauth'
      || status.credentialType === 'api-key'
      || status.credentialType === 'ambient'
    )
}

async function nativeNuxAuthenticatedHarnesses(): Promise<string[]> {
  const configs = parseAgentHarnessSettingsConfigSources(listAgentHarnessSettingsConfigSources())
  const authenticated = await Promise.all(configs.map(async (config) => {
    const runtimeProvider = config.runtimeProvider
    if (!runtimeProvider) return null
    try {
      const statuses = await Promise.all(config.setupLanes
        .filter((lane) => nativeNuxCanShowCredentialTypeAsAuthOption(lane.credentialType))
        .map((lane) => getRuntimeManagedAgentSettingsStatus(runtimeProvider, { setupLaneId: lane.id })))
      return statuses.some(nativeNuxHasUsableHarnessAuth) ? config.id : null
    } catch (error) {
      console.warn('[browser-shell:nux] failed to resolve harness authentication:', {
        harnessId: config.id,
        error,
      })
      return null
    }
  }))
  return authenticated.filter((harnessId): harnessId is string => Boolean(harnessId))
}

type NativeNuxContentBlockingPrefsPatch = {
  enabled?: boolean
  blockAds?: boolean
  blockTrackers?: boolean
}

type NativeNuxContentBlockingSession = ReturnType<typeof session.fromPartition> & {
  setContentBlockingPrefs?: (prefs: NativeNuxContentBlockingPrefsPatch) => boolean
}

type NativeNuxContentBlockingReloadWindow = BrowserWindow & {
  getBrowserTabs?: () => Array<{ id?: number; active?: boolean }>
  reloadBrowserTab?: (tabId: number, options?: Record<string, unknown>) => unknown
}

function reloadActiveTabsForNativeNuxContentBlockingChoice(): void {
  for (const window of BrowserWindow.getAllWindows() as NativeNuxContentBlockingReloadWindow[]) {
    if (window.isDestroyed()) continue
    for (const tab of window.getBrowserTabs?.() ?? []) {
      if (!tab.active || !Number.isFinite(tab.id)) continue
      window.reloadBrowserTab?.(Number(tab.id), { ignoreCache: true })
    }
  }
}

function applyNativeNuxContentBlockingChoice(enabled: boolean): void {
  const prefs: NativeNuxContentBlockingPrefsPatch = enabled
    ? { enabled: true, blockAds: true, blockTrackers: true }
    : { enabled: false }
  const browserSessions = new Map<string, NativeNuxContentBlockingSession>()
  browserSessions.set('default', session.defaultSession as NativeNuxContentBlockingSession)
  for (const profile of profileRegistry.listProfiles()) {
    if (!profile.partition) continue
    browserSessions.set(profile.partition, session.fromPartition(profile.partition) as NativeNuxContentBlockingSession)
  }
  for (const browserSession of browserSessions.values()) {
    const profile = profileRegistry.listProfiles().find(profile => session.fromPartition(profile.partition) === browserSession)
    setConfiguredContentBlocking(profile?.id ?? 'default', browserSession, prefs)
  }
  reloadActiveTabsForNativeNuxContentBlockingChoice()
}

// Eval workers run fresh profiles that never went through onboarding, so the
// fork's ad/tracker blocker is off and every ad request competes with the
// agent for the page and the machine. The harness runner opts each worker in;
// the flag is only honoured in harness mode so a normal session is unaffected.
function applyHarnessContentBlockingIfRequested(): void {
  if (process.env.INSPECTOR_AGENT_HARNESS !== '1' || process.env.INSPECTOR_HARNESS_CONTENT_BLOCKING !== '1') return
  applyNativeNuxContentBlockingChoice(true)
  console.info('[agent-harness] content blocking enabled for this profile (ads + trackers)')
}

// EXPERIMENT (Sep 25 2026): Chrome sends the low-entropy UA client hints on every
// request; Electron does not (ElectronBrowserContext::GetClientHintsControllerDelegate
// returns nullptr), which leaves a "Chrome UA without Sec-CH-UA" fingerprint that
// AWS WAF / Cloudflare challenged on fresh profiles. Inject headers consistent with
// navigator.userAgentData so the effect can be measured before the fork fix lands.
function applyClientHintHeaderExperimentIfRequested(): void {
  if (process.env.RADIUS_EXPERIMENT_UA_CH_HEADERS !== '1') return
  const major = (process.versions.chrome ?? '').split('.')[0] || '152'
  const brands = `"Chromium";v="${major}", "Not?A_Brand";v="24", "Google Chrome";v="${major}"`
  const platform = process.platform === 'darwin' ? '"macOS"' : process.platform === 'win32' ? '"Windows"' : '"Linux"'
  const sessions = new Map<string, Electron.Session>()
  sessions.set('default', session.defaultSession)
  for (const profile of profileRegistry.listProfiles()) {
    if (profile.partition) sessions.set(profile.partition, session.fromPartition(profile.partition))
  }
  for (const browserSession of sessions.values()) {
    // Chrome expands the UI locale into "en-US,en;q=0.9" for Accept-Language and
    // navigator.languages; Electron sends the bare locale ("en-US"), a
    // single-entry language list being another Electron tell.
    if (process.env.RADIUS_EXPERIMENT_ACCEPT_LANGUAGE !== '0') {
      const locale = app.getLocale() || 'en-US'
      const base = locale.split('-')[0]
      browserSession.setUserAgent(browserSession.getUserAgent(), base && base !== locale ? `${locale},${base};q=0.9` : locale)
    }
    browserSession.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = { ...details.requestHeaders }
      const has = (name: string) => Object.keys(headers).some((key) => key.toLowerCase() === name)
      if (/^https?:/.test(details.url)) {
        if (!has('sec-ch-ua')) headers['sec-ch-ua'] = brands
        if (!has('sec-ch-ua-mobile')) headers['sec-ch-ua-mobile'] = '?0'
        if (!has('sec-ch-ua-platform')) headers['sec-ch-ua-platform'] = platform
      }
      callback({ requestHeaders: headers })
    })
  }
  console.info('[experiment] UA client-hint headers injected on', sessions.size, 'sessions')
}

let devForceChromeImportAccess = false

const nativeNuxBrowserImportDiscovery = createNuxBrowserImportDiscovery(async () => {
  const startedAt = performance.now()
  startupDebug('main:nux-browser-import-discovery:start')
  const discovery = await discoverBrowserImportsInBackground()
  startupDebug('main:nux-browser-import-discovery:ready', {
    elapsedMs: Math.round(performance.now() - startedAt),
    profileCount: discovery.profiles.length,
    warningCount: discovery.warnings.length,
  })
  return discovery
})

function nativeNuxFirstName(session: BrowserShellWorkOSAuthSession): string {
  const displayName = getWorkOSAuthUserDisplayName(session.user).trim()
  if (!displayName) return 'there'
  return displayName.split(/\s+/)[0]?.trim() || 'there'
}

function nativeNuxLastName(session: BrowserShellWorkOSAuthSession): string {
  return session.user?.lastName?.trim() || ''
}

function getNativeNuxPasswordAuthErrorMessage(
  result: BrowserShellWorkOSAuthPasswordResult,
  mode: 'signup' | 'signin',
  email: string,
): string {
  if (result.success) return ''
  if (result.reason === 'email-verification-required') {
    return result.error || 'Check your email for the verification code to finish creating your account.'
  }

  const rawError = result.error.trim()
  const lower = rawError.toLowerCase()
  if (mode === 'signup') {
    if (lower.includes('account already exists')) return rawError
    if (lower.includes('invalid credentials')) {
      return `An account already exists for ${email}. Sign in instead, or use the Google or GitHub button if that is how you created the account.`
    }
    if (lower.includes('stronger password') || lower.includes('strength')) {
      return 'That password is too weak. Use at least 10 characters — easily guessed or previously breached passwords are rejected.'
    }
    if (lower.includes('password')) {
      return rawError || 'Use a stronger password and try again.'
    }
    return rawError || 'Radius could not create that account. Check your details and try again.'
  }

  if (lower.includes('invalid credentials') || lower.includes('invalid email or password')) {
    return 'That email and password do not match. Check your password, or use the provider you used to create the account.'
  }

  return rawError || 'Radius could not sign in with those credentials.'
}

function showNativeNuxAgentAfterAuth(
  bridge: MacNativeSettingsBridge,
  session: BrowserShellWorkOSAuthSession,
): void {
  if (session.authenticated !== true) return
  if (startupNativeNuxAuthOnly) {
    void completeStartupNativeNuxInBrowserWindow(bridge)
    return
  }
  if (nativeNuxSkip.requested()) {
    // Auth handlers clear their in-flight latch in finally after this callback.
    void Promise.resolve().then(() => nativeNuxSkip.request())
    return
  }
  const updated = bridge.updateNuxWindow({
    phase: 'subscription',
    accountAuthenticated: true,
    firstName: nativeNuxFirstName(session),
    lastName: nativeNuxLastName(session),
    agentHarnesses: nativeNuxAgentHarnesses(),
    busy: false,
  })
  if (updated) {
    bridge.focusNuxWindow()
  }
}

function broadcastSettingsPreferencesUpdated(): void {
  const payload = getSettingsPreferencesPayload()
  notifySettingsPreferenceChanges(payload)
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(SETTINGS_PREFERENCES_UPDATED_EVENT, payload)
    }
  }
}

type NativeNuxHarnessSetup = {
  config: AgentHarnessSettingsConfig
  lane: AgentHarnessSettingsConfig['setupLanes'][number]
  provider: NonNullable<AgentHarnessSettingsConfig['runtimeProvider']>
}

function nativeNuxHarnessSetup(harnessId: string, setupLaneId: string): NativeNuxHarnessSetup | null {
  const config = parseAgentHarnessSettingsConfigSources(listAgentHarnessSettingsConfigSources())
    .find((candidate) => candidate.id === harnessId)
  if (!config?.runtimeProvider) return null
  const lane = config.setupLanes.find((candidate) => candidate.id === setupLaneId)
  return lane ? { config, lane, provider: config.runtimeProvider } : null
}

function nativeNuxDefaultChatModelForHarness(harnessSetup: NativeNuxHarnessSetup): string | null {
  const catalog = listRuntimeManagedAgentRuntimeCatalogs({
    preferences: getNativeSettingsPreferences(),
  })[harnessSetup.provider]
  return catalog?.defaultModel?.trim() || null
}

function setNativeNuxHarnessActiveSetupLane(harnessId: string, setupLaneId: string): void {
  if (!harnessId || !setupLaneId) return
  updateNativeSettingsPreferences({
    agentHarnessActiveSetupLanes: {
      ...getNativeSettingsPreferences().agentHarnessActiveSetupLanes,
      [harnessId]: setupLaneId,
    },
  })
  broadcastSettingsPreferencesUpdated()
}

function focusNativeNuxWindowAfterProviderConnection(bridge: MacNativeSettingsBridge): void {
  bridge.focusNuxWindow()
  setTimeout(() => {
    bridge.focusNuxWindow()
  }, 250)
}

function finishNativeNuxHarnessConnection(harnessSetup: NativeNuxHarnessSetup): void {
  const defaultChatModel = nativeNuxDefaultChatModelForHarness(harnessSetup)
  if (defaultChatModel) {
    setNativeDefaultChatModel(defaultChatModel)
  } else {
    broadcastSettingsPreferencesUpdated()
  }
  resetIdlePiSessions()
  emitAgentAuthChanged()

  const bridge = createMacNativeSettingsBridge()
  const updated = bridge.updateNuxWindow({
    phase: 'subscription',
    authenticatedHarnesses: [harnessSetup.config.id],
    assets: nativeNuxAssets(),
  })
  if (updated) {
    focusNativeNuxWindowAfterProviderConnection(bridge)
  }
}

function showNativeNuxHarnessConnectionError(
  harnessSetup: NativeNuxHarnessSetup | null,
  message?: string,
): void {
  const label = harnessSetup?.config.shortLabel ?? harnessSetup?.config.label ?? 'provider'
  const bridge = createMacNativeSettingsBridge()
  bridge.updateNuxWindow({
    harnessConnectionBusy: false,
    harnessConnectionError: message || `Could not connect ${label}. Try again or configure it later in Settings.`,
  })
  bridge.focusNuxWindow()
}

const nativeNuxImportLifecycle = createNuxImportLifecycle()
const nativeNuxImportDrain = createNuxImportDrain()
const nativeNuxSkip = createNuxSkipController({
  authBusy: () => nativeNuxAuthInFlight,
  getSession: () => getWorkOSAuthSession({ rejectIfUnavailable: true }),
  showAuth: () => {
    const pending = nativeNuxPendingEmailVerification
    createMacNativeSettingsBridge().updateNuxWindow({
      phase: 'auth',
      ...(pending ? { authMode: pending.mode, email: pending.email } : {}),
      authStep: pending ? 'verify-email' : 'credentials',
      busy: false,
    })
  },
  settleOptionalSetup: async () => {
    nativeNuxPendingHarnessConnection?.controller?.abort()
    nativeNuxPendingHarnessConnection = null
    // The wizard cancels only its owned modal and drains at safe boundaries.
    // Keep isCurrent intact so committed profiles and cleanup remain owned.
    await nativeNuxImportDrain.skip()
  },
  complete: async () => {
    nativeNuxAnalytics.markSkipped()
    await handleNativeNuxAction({ type: 'close' }, { skipped: true })
  },
  showError: () => {
    createMacNativeSettingsBridge().showNuxConfirmation({
      title: 'Couldn’t finish setup yet',
      detail: 'Your account or optional setup could not be finished safely. Try Skip onboarding again.',
      primaryLabel: 'OK',
    })
  },
})
const nativeNuxImportResultPage = createNuxImportResultPage()
function nativeNuxApplePasswordsEnabled(): boolean {
  return process.env.RADIUS_NUX_APPLE_PASSWORDS === '1'
}
let nativeNuxPasswordSetup: NuxPasswordSetup | null = null
let nativeNuxPasswordSetupAvailable = false

function disposeNativeNuxPasswordSetup(): void {
  nativeNuxImportResultPage.cancel()
  nativeNuxPasswordSetup?.dispose()
  nativeNuxPasswordSetup = null
  nativeNuxPasswordSetupAvailable = false
}

function createNativeNuxPasswordSetup(importOutcome?: BrowserImportOutcome, capabilities?: NuxPasswordCapabilities): NuxPasswordSetup {
  disposeNativeNuxPasswordSetup()
  // Safe defaults only. A verified registry may later supply read-only
  // getSnapshot/subscribe here; do not attach provider commands or probes.
  const setup = new NuxPasswordSetup({ importOutcome, capabilities, onChange: () => {
    if (nativeNuxApplePasswordsEnabled() && nativeNuxPasswordSetup === setup && nativeNuxPasswordSetupAvailable) {
      createMacNativeSettingsBridge().updateNuxWindow({ phase: 'password-setup', passwordSetup: setup.snapshot() })
    }
  } })
  nativeNuxPasswordSetup = setup
  return setup
}

async function handleNativeNuxPasswordSetupAction(action: Extract<NativeNuxAction, { type: 'password-setup' }>): Promise<void> {
  const setup = nativeNuxPasswordSetup
  if (!setup || !nativeNuxPasswordSetupAvailable) return
  if (!nativeNuxApplePasswordsEnabled()) {
    // Keep session ownership, but never enter the hidden page or execute one
    // of its stale actions. Color Continue/Not now request only `show`.
    if (action.sessionId !== setup.sessionId) return
    if (action.operation === 'show') createMacNativeSettingsBridge().updateNuxWindow({ phase: 'default-browser' })
    return
  }
  const transition = setup.handle(action)
  if (transition.kind === 'ignored') return
  if (action.operation !== 'show') {
    const actions = {
      'choose-file': 'password_setup_import_requested',
      'confirm-import': 'password_setup_import_confirm_selected',
      'cancel-import': 'password_setup_import_cancelled',
      'show-choices': 'password_setup_choices_selected',
      continue: 'password_setup_continue_selected',
      back: 'password_setup_back_selected',
      later: 'password_setup_skipped',
      skip: 'password_setup_skipped',
    } as const satisfies Record<typeof action.operation, ProductAnalyticsNuxAction>
    nativeNuxAnalytics.interaction(actions[action.operation])
  }
  const bridge = createMacNativeSettingsBridge()
  if (action.operation === 'back') {
    bridge.updateNuxWindow({ phase: 'appearance', nuxColor: nativeNuxInitialColor(), nuxLook: nativeNuxInitialLook(), nuxWorkspace: nativeNuxWorkspace() })
    return
  }
  if (!bridge.updateNuxWindow({ phase: 'password-setup', passwordSetup: setup.snapshot() })) {
    if (nativeNuxPasswordSetup === setup) disposeNativeNuxPasswordSetup()
    return
  }
  if (transition.kind !== 'continue') return
  try {
    const authenticatedHarnesses = await nativeNuxAuthenticatedHarnesses()
    if (nativeNuxPasswordSetup !== setup || !transition.finish()) return
    bridge.updateNuxWindow({
      phase: 'default-browser',
      agentHarnesses: nativeNuxAgentHarnesses(),
      authenticatedHarnesses,
      assets: nativeNuxAssets(),
    })
  } catch {
    if (nativeNuxPasswordSetup === setup && transition.fail()) {
      nativeNuxAnalytics.stepFailed('password_setup_skipped', 'password_setup_handoff_failed')
      bridge.updateNuxWindow({ phase: 'password-setup', passwordSetup: setup.snapshot() })
    }
  }
}
let nativeNuxAuthInFlight = false
let nativeNuxExternalOAuthRequestId: string | undefined
let nativeNuxPendingHarnessConnection: {
  harnessId: string
  setupLaneId: string
  controller?: AbortController
} | null = null
let nativeNuxPendingEmailVerification: {
  pendingAuthenticationToken: string
  email: string
  mode: 'signup' | 'signin'
} | null = null

async function handleNativeNuxPasswordAuth(action: Extract<NativeNuxAction, { type: 'auth-password' }>): Promise<void> {
  const bridge = createMacNativeSettingsBridge()
  if (nativeNuxAuthInFlight) return
  nativeNuxExternalOAuthRequestId = undefined
  nativeNuxPendingEmailVerification = null
  nativeNuxAuthInFlight = true
  bridge.updateNuxWindow({
    phase: 'auth',
    authMode: action.mode,
    authStep: 'credentials',
    email: action.email,
    busy: true,
    error: '',
  })

  try {
    const request = {
      email: action.email,
      password: action.password,
    }
    const result = action.mode === 'signup'
      ? await passwordSignUpToWorkOSAuth(request)
      : await passwordSignInToWorkOSAuth(request)

    if (result.success) {
      nativeNuxPendingEmailVerification = null
      nativeNuxAnalytics.markAuthenticated()
      nativeNuxAnalytics.interaction('auth_succeeded', {
        auth_mode: action.mode,
        auth_method: 'password',
      })
      showNativeNuxAgentAfterAuth(bridge, result.session)
      return
    }

    if (result.reason === 'email-verification-required') {
      nativeNuxAnalytics.interaction('auth_verification_required', {
        auth_mode: action.mode,
        auth_method: 'password',
      })
      const verificationEmail = result.email || action.email
      nativeNuxPendingEmailVerification = {
        pendingAuthenticationToken: result.pendingAuthenticationToken,
        email: verificationEmail,
        mode: action.mode,
      }
      bridge.updateNuxWindow({
        phase: 'auth',
        authMode: action.mode,
        authStep: 'verify-email',
        email: verificationEmail,
        busy: false,
        error: '',
      })
      return
    }

    nativeNuxPendingEmailVerification = null
    nativeNuxAnalytics.stepFailed('auth_submitted', result.reason, {
      auth_mode: action.mode,
      auth_method: 'password',
    })
    bridge.updateNuxWindow({
      phase: 'auth',
      authMode: action.mode,
      authStep: 'credentials',
      email: action.email,
      busy: false,
      error: getNativeNuxPasswordAuthErrorMessage(result, action.mode, action.email),
    })
  } catch (error) {
    nativeNuxPendingEmailVerification = null
    nativeNuxAnalytics.stepFailed('auth_submitted', 'exception', {
      auth_mode: action.mode,
      auth_method: 'password',
    })
    bridge.updateNuxWindow({
      phase: 'auth',
      authMode: action.mode,
      authStep: 'credentials',
      email: action.email,
      busy: false,
      error: error instanceof Error ? error.message : 'Radius could not finish that sign in.',
    })
  } finally {
    nativeNuxAuthInFlight = false
  }
}

async function handleNativeNuxVerifyEmail(action: Extract<NativeNuxAction, { type: 'auth-verify-email' }>): Promise<void> {
  const bridge = createMacNativeSettingsBridge()
  if (nativeNuxAuthInFlight) return

  const pendingVerification = nativeNuxPendingEmailVerification
  if (!pendingVerification) {
    nativeNuxAnalytics.stepFailed('auth_verification_submitted', 'missing_verification_session', {
      auth_method: 'email_verification',
    })
    bridge.updateNuxWindow({
      phase: 'auth',
      authMode: 'signup',
      authStep: 'credentials',
      busy: false,
      error: 'Start sign in again to request a new verification code.',
    })
    return
  }

  nativeNuxAuthInFlight = true
  bridge.updateNuxWindow({
    phase: 'auth',
    authMode: pendingVerification.mode,
    authStep: 'verify-email',
    email: pendingVerification.email,
    busy: true,
    error: '',
  })

  try {
    const result = await verifyWorkOSAuthEmail({
      pendingAuthenticationToken: pendingVerification.pendingAuthenticationToken,
      code: action.code,
    })

    if (result.success) {
      nativeNuxPendingEmailVerification = null
      nativeNuxAnalytics.markAuthenticated()
      nativeNuxAnalytics.interaction('auth_succeeded', {
        auth_mode: pendingVerification.mode,
        auth_method: 'email_verification',
      })
      showNativeNuxAgentAfterAuth(bridge, result.session)
      return
    }

    nativeNuxAnalytics.stepFailed('auth_verification_submitted', 'verification_failed', {
      auth_mode: pendingVerification.mode,
      auth_method: 'email_verification',
    })
    bridge.updateNuxWindow({
      phase: 'auth',
      authMode: pendingVerification.mode,
      authStep: 'verify-email',
      email: pendingVerification.email,
      busy: false,
      error: result.error || 'Radius could not verify that code. Check the email and try again.',
    })
  } catch (error) {
    nativeNuxAnalytics.stepFailed('auth_verification_submitted', 'exception', {
      auth_mode: pendingVerification.mode,
      auth_method: 'email_verification',
    })
    bridge.updateNuxWindow({
      phase: 'auth',
      authMode: pendingVerification.mode,
      authStep: 'verify-email',
      email: pendingVerification.email,
      busy: false,
      error: error instanceof Error ? error.message : 'Radius could not verify that code.',
    })
  } finally {
    nativeNuxAuthInFlight = false
  }
}

function handleNativeNuxEmailVerificationBack(): void {
  const bridge = createMacNativeSettingsBridge()
  const mode = nativeNuxPendingEmailVerification?.mode ?? 'signup'
  const email = nativeNuxPendingEmailVerification?.email ?? ''
  nativeNuxPendingEmailVerification = null
  bridge.updateNuxWindow({
    phase: 'auth',
    authMode: mode,
    authStep: 'credentials',
    email,
    busy: false,
    error: '',
  })
}

function showNativeNuxOAuthEmailVerification(
  bridge: MacNativeSettingsBridge,
  verification: BrowserShellWorkOSAuthPendingEmailVerification,
  mode: 'signup' | 'signin',
  loginHint?: string,
): void {
  const email = verification.email || loginHint?.trim() || ''
  nativeNuxPendingEmailVerification = {
    pendingAuthenticationToken: verification.pendingAuthenticationToken,
    email,
    mode,
  }
  bridge.updateNuxWindow({
    phase: 'auth',
    authMode: mode,
    authStep: 'verify-email',
    email,
    busy: false,
    error: '',
  })
  bridge.focusNuxWindow()
}

function restoreNativeNuxOAuthCallback(result: WorkOSAuthCallbackResult): boolean {
  if (!startupNativeNuxInProgress || !startupNativeNuxBrowserWindow || startupNativeNuxBrowserWindow.isDestroyed()) {
    return false
  }

  const bridge = createMacNativeSettingsBridge()
  if (result.success) {
    nativeNuxAnalytics.markAuthenticated()
    showNativeNuxAgentAfterAuth(bridge, result.session)
    return true
  }
  if (result.pendingEmailVerification) {
    const mode = startupNativeNuxAuthOnly ? 'signin' : 'signup'
    showNativeNuxOAuthEmailVerification(bridge, result.pendingEmailVerification, mode)
    return true
  }
  return false
}

function applyNativeNuxOAuthResult(
  bridge: MacNativeSettingsBridge,
  action: Extract<NativeNuxAction, { type: 'auth-oauth' }>,
  result: BrowserShellWorkOSAuthActionResult,
): void {
  if (result.success && result.session) {
    nativeNuxAnalytics.markAuthenticated()
    nativeNuxAnalytics.interaction('auth_succeeded', {
      auth_mode: action.mode,
      auth_method: 'oauth',
      provider: action.provider === 'GoogleOAuth' ? 'google' : 'github',
    })
    showNativeNuxAgentAfterAuth(bridge, result.session)
    return
  }

  if (!result.success && result.pendingEmailVerification) {
    nativeNuxAnalytics.interaction('auth_verification_required', {
      auth_mode: action.mode,
      auth_method: 'oauth',
      provider: action.provider === 'GoogleOAuth' ? 'google' : 'github',
    })
    showNativeNuxOAuthEmailVerification(bridge, result.pendingEmailVerification, action.mode, action.email)
    return
  }

  if (result.success) {
    nativeNuxAnalytics.interaction('auth_pending_external', {
      auth_mode: action.mode,
      auth_method: 'oauth',
      provider: action.provider === 'GoogleOAuth' ? 'google' : 'github',
    })
  } else {
    nativeNuxAnalytics.stepFailed('auth_submitted', 'oauth_failed', {
      auth_mode: action.mode,
      auth_method: 'oauth',
      provider: action.provider === 'GoogleOAuth' ? 'google' : 'github',
    })
  }

  bridge.updateNuxWindow({
    phase: 'auth',
    authMode: action.mode,
    authStep: 'credentials',
    email: action.email ?? '',
    busy: false,
    error: result.success
      ? 'Finish signing in in your browser to continue.'
      : result.error,
  })
}

async function handleNativeNuxOAuthAuth(action: Extract<NativeNuxAction, { type: 'auth-oauth' }>): Promise<void> {
  const bridge = createMacNativeSettingsBridge()
  if (nativeNuxAuthInFlight) return
  const debugRequestId = `oauth-nux-${randomUUID()}`
  nativeNuxExternalOAuthRequestId = debugRequestId
  const startedAt = Date.now()
  nativeNuxAuthInFlight = true
  nativeNuxPendingEmailVerification = null
  workOSAuthDebug('nux:start', {
    mode: action.mode,
    hasLoginHint: Boolean(action.email?.trim()),
    windows: workOSAuthPopupWindowSnapshot(),
  }, {
    attemptId: debugRequestId,
    provider: action.provider,
    surface: 'nux',
  })
  bridge.updateNuxWindow({
    phase: 'auth',
    authMode: action.mode,
    authStep: 'credentials',
    email: action.email ?? '',
    busy: true,
    error: '',
  })

  try {
    const result = await signInToWorkOSAuth(
      {
        debugRequestId,
        provider: action.provider,
        loginHint: action.email?.trim() || undefined,
        screenHint: action.mode === 'signin' ? 'sign-in' : 'sign-up',
      },
      {
        focusFirstWindowOnCallback: false,
        surface: 'nux',
        openInDefaultBrowser: true,
        onExternalCallback: (callbackResult) => {
          if (nativeNuxExternalOAuthRequestId !== debugRequestId) return
          nativeNuxExternalOAuthRequestId = undefined
          applyNativeNuxOAuthResult(bridge, action, callbackResult)
          if (!callbackResult.success && !callbackResult.pendingEmailVerification) bridge.focusNuxWindow()
        },
      },
    )
    workOSAuthDebug('nux:result', {
      success: result.success,
      authenticated: result.success ? result.session?.authenticated === true : false,
      pendingExternalBrowser: result.success ? result.pendingExternalBrowser === true : false,
      error: result.success ? undefined : result.error,
      elapsedMs: Date.now() - startedAt,
      windows: workOSAuthPopupWindowSnapshot(),
    }, {
      attemptId: debugRequestId,
      provider: action.provider,
      surface: 'nux',
    })
    if (nativeNuxExternalOAuthRequestId !== debugRequestId) return
    if (!result.success || !result.pendingExternalBrowser) {
      nativeNuxExternalOAuthRequestId = undefined
    }
    applyNativeNuxOAuthResult(bridge, action, result)
  } catch (error) {
    if (nativeNuxExternalOAuthRequestId !== debugRequestId) return
    nativeNuxExternalOAuthRequestId = undefined
    nativeNuxAnalytics.stepFailed('auth_submitted', 'exception', {
      auth_mode: action.mode,
      auth_method: 'oauth',
      provider: action.provider === 'GoogleOAuth' ? 'google' : 'github',
    })
    workOSAuthDebug('nux:failed', {
      elapsedMs: Date.now() - startedAt,
      error: error instanceof Error
        ? { name: error.name, message: error.message, stack: error.stack }
        : { message: String(error) },
      windows: workOSAuthPopupWindowSnapshot(),
    }, {
      attemptId: debugRequestId,
      provider: action.provider,
      surface: 'nux',
    })
    bridge.updateNuxWindow({
      phase: 'auth',
      authMode: action.mode,
      authStep: 'credentials',
      email: action.email ?? '',
      busy: false,
      error: error instanceof Error ? error.message : 'Radius could not open that sign in.',
    })
  } finally {
    workOSAuthDebug('nux:finally', {
      elapsedMs: Date.now() - startedAt,
      windows: workOSAuthPopupWindowSnapshot(),
    }, {
      attemptId: debugRequestId,
      provider: action.provider,
      surface: 'nux',
    })
    nativeNuxAuthInFlight = false
  }
}

async function handleNativeNuxHarnessConnect(
  action: Extract<NativeNuxAction, { type: 'connect-harness' }>,
): Promise<void> {
  const harnessSetup = nativeNuxHarnessSetup(action.harnessId, action.setupLaneId)
  if (!harnessSetup || !nativeNuxCanShowCredentialTypeAsAuthOption(harnessSetup.lane.credentialType)) {
    nativeNuxAnalytics.stepFailed('harness_connect_started', 'unsupported_auth_method', {
      harness: action.harnessId,
      setup_lane: action.setupLaneId,
    })
    showNativeNuxHarnessConnectionError(harnessSetup, 'That authentication method is no longer available.')
    return
  }

  nativeNuxPendingHarnessConnection?.controller?.abort()
  const pendingConnection: NonNullable<typeof nativeNuxPendingHarnessConnection> = {
    harnessId: action.harnessId,
    setupLaneId: action.setupLaneId,
  }
  nativeNuxPendingHarnessConnection = pendingConnection

  try {
    let result
    if (harnessSetup.lane.credentialType === 'api-key') {
      const apiKey = action.apiKey?.trim()
      if (!apiKey) throw new Error('Paste an API key to continue.')
      result = await submitRuntimeManagedAgentSettings(harnessSetup.provider, {
        setupLaneId: harnessSetup.lane.id,
        values: { apiKey },
      })
    } else {
      const actionId = harnessSetup.lane.primaryActionId
      if (!actionId) throw new Error(`${harnessSetup.config.label} does not provide a sign-in action.`)
      const controller = new AbortController()
      pendingConnection.controller = controller
      result = await executeRuntimeManagedAgentSettingsAction(harnessSetup.provider, {
        setupLaneId: harnessSetup.lane.id,
        actionId,
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
    }

    if (nativeNuxPendingHarnessConnection !== pendingConnection) return
    nativeNuxPendingHarnessConnection = null
    console.info('[browser-shell:nux] harness connected', {
      provider: harnessSetup.provider,
      harnessId: harnessSetup.config.id,
      setupLaneId: harnessSetup.lane.id,
      credentialType: harnessSetup.lane.credentialType,
      hasModelCatalog: Boolean(result?.modelCatalog),
    })
    nativeNuxAnalytics.interaction('harness_connected', {
      harness: harnessSetup.config.id,
      setup_lane: harnessSetup.lane.id,
    })
    setNativeNuxHarnessActiveSetupLane(harnessSetup.config.id, harnessSetup.lane.id)
    cacheHarnessModelCatalog(result?.modelCatalog)
    finishNativeNuxHarnessConnection(harnessSetup)
  } catch (error) {
    if (nativeNuxPendingHarnessConnection !== pendingConnection) return
    nativeNuxPendingHarnessConnection = null
    if (error instanceof Error && error.name === 'AbortError') return
    nativeNuxAnalytics.stepFailed('harness_connect_started', 'connection_failed', {
      harness: action.harnessId,
      setup_lane: action.setupLaneId,
    })
    showNativeNuxHarnessConnectionError(
      harnessSetup,
      error instanceof Error ? error.message : String(error),
    )
  }
}

function handleNativeNuxHarnessCancel(
  action: Extract<NativeNuxAction, { type: 'cancel-harness-connect' }>,
): void {
  const pendingConnection = nativeNuxPendingHarnessConnection
  if (
    pendingConnection?.harnessId !== action.harnessId
    || pendingConnection.setupLaneId !== action.setupLaneId
  ) return
  nativeNuxPendingHarnessConnection = null
  pendingConnection.controller?.abort()
  console.info('[browser-shell:nux] canceled harness connection', {
    harnessId: action.harnessId,
    setupLaneId: action.setupLaneId,
  })
}

function trackNativeNuxInteraction(action: Exclude<
  NativeNuxAction,
  { type: 'analytics-step-viewed' | 'analytics-interaction' | 'analytics-ignored' }
>): void {
  // Legal documents are informational links, not onboarding funnel choices.
  if (action.type === 'open-legal-document') return
  if (action.type === 'password-setup' || action.type === 'set-nux-color' || action.type === 'import-result' || action.type === 'skip-onboarding') return
  if (action.type === 'auth-password') {
    nativeNuxAnalytics.interaction('auth_submitted', {
      auth_mode: action.mode,
      auth_method: 'password',
    })
    return
  }
  if (action.type === 'auth-verify-email') {
    nativeNuxAnalytics.interaction('auth_verification_submitted', {
      auth_method: 'email_verification',
    })
    return
  }
  if (action.type === 'auth-oauth') {
    nativeNuxAnalytics.interaction('auth_submitted', {
      auth_mode: action.mode,
      auth_method: 'oauth',
      provider: action.provider === 'GoogleOAuth' ? 'google' : 'github',
    })
    return
  }
  if (action.type === 'connect-harness' || action.type === 'cancel-harness-connect') {
    nativeNuxAnalytics.interaction(
      action.type === 'connect-harness' ? 'harness_connect_started' : 'harness_connect_cancelled',
      { harness: action.harnessId, setup_lane: action.setupLaneId },
    )
    return
  }
  if (action.type === 'subscription-continued') {
    nativeNuxAnalytics.interaction('subscription_continued', { harness: action.harnessId })
    return
  }
  if (action.type === 'set-content-blocking') {
    // Retired NUX action: do not report a preference selection that was ignored.
    return
  }

  const actionNames = {
    'startup-animation-complete': 'startup_animation_completed',
    'start-auth': 'auth_started',
    'auth-verification-back': 'auth_verification_back',
    'start-import': 'import_started',
    'open-harness-docs': 'harness_docs_opened',
    'open-device-code-url': 'device_code_url_opened',
    'subscription-skipped': 'subscription_skipped',
    'set-default-browser': 'default_browser_selected_yes',
    'show-stamp': 'default_browser_selected_no',
    'reroll-stamp': 'stamp_rerolled',
    close: 'finish_selected',
  } as const satisfies Record<typeof action.type, ProductAnalyticsNuxAction>
  nativeNuxAnalytics.interaction(actionNames[action.type])
}

async function handleNativeNuxAction(action: NativeNuxAction, options: { skipped?: boolean } = {}): Promise<void> {
  const bridge = createMacNativeSettingsBridge()
  if (action.type === 'skip-onboarding') {
    nativeNuxAnalytics.interaction('skip_onboarding_selected')
    // Break only the owned optional native wait before async auth can yield.
    // Neither this cancellation nor the import signal grants browser access.
    nativeNuxImportDrain.cancel()
    await nativeNuxSkip.request()
    return
  }
  if (action.type === 'open-legal-document') {
    const url = nuxLegalDocumentUrl(action.document)
    if (url) {
      try { await shell.openExternal(url) }
      catch (error) { console.warn('[browser-shell:nux] could not open legal document', error) }
    }
    return
  }
  if (action.type === 'import-result') {
    if (nativeNuxImportResultPage.choose(action.resultId, action.decision)) {
      nativeNuxAnalytics.interaction(action.decision === 'continue' ? 'import_result_continued' : 'import_result_choose_source')
    }
    return
  }
  if (action.type === 'set-nux-color') {
    // Selection is a native draft until Continue. Use the same durable Space
    // appearance record as Settings; preserve customizations outside this editor.
    if (!/^#[\da-f]{6}$/i.test(action.color)) return
    const setup = nativeNuxPasswordSetup
    if (!setup || !nativeNuxPasswordSetupAvailable) return
    try {
      const space = nativeNuxAppearanceSpace()
      if (!space) throw new Error('The selected Space is unavailable.')
      const profileId = space.profileId
      const look = action.look === undefined ? null : parseSpaceLook(action.look)
      if (action.look !== undefined && !look) return
      const previous = space.look ?? defaultSpaceLook(space.color)
      if (action.spaceLooks !== undefined) {
        const allowed = new Set(nativeNuxAppearanceSpaces().map(item => item.id))
        if (Object.keys(action.spaceLooks).some(id => !allowed.has(id))) throw new Error('A Space is no longer available.')
        // NUX edits colors and material. Keep each Space's other customizations.
        const looks = Object.fromEntries(Object.entries(action.spaceLooks).map(([id, draft]) => {
          const parsed = parseSpaceLook(draft)
          const current = spaceRegistry.get(id)
          if (!parsed || !current) throw new Error('Invalid Space colors.')
          return [id, { ...(current.look ?? defaultSpaceLook(current.color)), colors: parsed.colors,
            glass: parsed.glass, transparency: parsed.transparency, grain: parsed.grain }]
        }))
        spaceRegistry.updateLooks(looks)
      } else {
        spaceRegistry.update(space.id, { look: look ?? { ...previous, colors: [{ hex: action.color.toUpperCase(), x: 0.38, y: 0.25 }] } })
      }
      refreshNativeProfileSpaces()
      refreshSettingsWindow({ profileId })
      prewarmStartupNativeNuxBrowser()
      nativeNuxAnalytics.interaction('appearance_applied')
      await handleNativeNuxPasswordSetupAction({ type: 'password-setup', operation: 'show', sessionId: setup.sessionId })
    } catch (error) {
      nativeNuxAnalytics.stepFailed('appearance_applied', 'appearance_save_failed')
      console.warn('[browser-shell:nux] could not save Space color', error)
      if (nativeNuxPasswordSetup === setup) bridge.updateNuxWindow({
        phase: 'appearance', nuxColor: action.color, ...(action.look ? { nuxLook: action.look } : {}), nuxColorError: 'Couldn’t save this color. Try again.',
      })
    }
    return
  }
  if (action.type === 'password-setup') {
    await handleNativeNuxPasswordSetupAction(action)
    return
  }
  if (action.type === 'analytics-step-viewed') {
    nativeNuxAnalytics.stepViewed(action.step)
    return
  }
  if (action.type === 'analytics-interaction') {
    nativeNuxAnalytics.interaction(action.action, {
      ...(action.authMode ? { auth_mode: action.authMode } : {}),
      ...(action.authMethod ? { auth_method: action.authMethod } : {}),
      ...(action.provider ? { provider: action.provider } : {}),
      ...(action.harnessId ? { harness: action.harnessId } : {}),
      ...(action.setupLaneId ? { setup_lane: action.setupLaneId } : {}),
      ...(action.source ? { source: action.source } : {}),
      ...(typeof action.enabled === 'boolean' ? { enabled: action.enabled } : {}),
    })
    return
  }
  if (action.type === 'analytics-ignored') return
  if (!options.skipped) trackNativeNuxInteraction(action)
  if (action.type === 'startup-animation-complete') {
    if (startupNativeNuxInProgress) {
      scheduleStartupAgentRuntimeProvisioning('nux-initial-animation-complete')
      scheduleStartupRadiusCommandRepair('nux-initial-animation-complete')
    }
    return
  }

  if (action.type === 'start-auth') {
    nativeNuxExternalOAuthRequestId = undefined
    nativeNuxPendingEmailVerification = null
    if (!isWorkOSAuthConfigured()) {
      bridge.updateNuxWindow({
        phase: 'subscription',
        accountAuthenticated: true,
        firstName: '',
        lastName: '',
        agentHarnesses: nativeNuxAgentHarnesses(),
        busy: false,
        error: '',
      })
      return
    }
    bridge.updateNuxWindow({
      phase: 'auth',
      authMode: 'signup',
      authStep: 'credentials',
      busy: false,
      error: '',
    })
    return
  }

  if (action.type === 'auth-password') {
    await handleNativeNuxPasswordAuth(action)
    return
  }

  if (action.type === 'auth-verify-email') {
    await handleNativeNuxVerifyEmail(action)
    return
  }

  if (action.type === 'auth-verification-back') {
    handleNativeNuxEmailVerificationBack()
    return
  }

  if (action.type === 'auth-oauth') {
    await handleNativeNuxOAuthAuth(action)
    return
  }

  if (action.type === 'start-import') {
    startupNativeNuxPreparation = null
    nuxProfileDebug('import:start-request', () => ({ importedProfileIds: nativeNuxImportedProfileIds,
      record: nativeNuxBootstrapStore().read() }))
    const run = await nativeNuxImportLifecycle.begin()
    if (!run) return
    const drain = nativeNuxImportDrain.begin()
    nativeNuxImportedProfileIds = []
    nativeNuxPreparedWorkspace = undefined
    const isCurrent = run.isCurrent
    try {
      if (!isCurrent()) return
      // Native close clears its panel; focus returns false instead of creating
      // one. Reject missing hosts before updating a scene or starting discovery.
      if (!bridge.focusNuxWindow()) {
        nativeNuxImportLifecycle.invalidate()
        return
      }
      nativeNuxBootstrapStore().imported([])
      // Discovery begins when the app launches, while the tutorial/account
      // screens are in use. Do not insert a separate discovery/loading page.
      const discovered = await nativeNuxBrowserImportDiscovery.consume()
      if (!isCurrent() || nativeNuxSkip.requested()) return
      const { runNuxImportAttempt } = await import('./features/nux/nux-import-coordinator')
      if (!isCurrent()) return
      const { nuxImportResultMessage } = await import('./features/nux/nux-import-outcome')
      if (!isCurrent()) return
      const { runBrowserImportWizardWithOutcome } = await import('./features/profiles/import/browser-import-dialog')
      if (!isCurrent()) return
      let nextDiscovery = discovered
      let importOutcome: BrowserImportOutcome | undefined
      for (;;) {
        if (nativeNuxSkip.requested()) return
        nativeNuxImportedProfileIds = []
        nativeNuxPreparedWorkspace = undefined
        const attempt = await runNuxImportAttempt({
          isCurrent,
          runWizard: () => runBrowserImportWizardWithOutcome({
            presentationMode: 'nux',
            discovered: nextDiscovery,
            isCurrent,
            skipSignal: drain.signal,
            forceChromeAccess: devForceChromeImportAccess,
            onPreparedWorkspace: workspace => { if (isCurrent()) nativeNuxPreparedWorkspace = workspace },
          }),
          prepareProfiles: async (profiles) => {
            nuxProfileDebug('import:prepare-profiles', () => ({ current: isCurrent(),
              profiles: profiles.map(profile => ({ id: profile.id, createdAtMs: profile.createdAtMs })) }))
            if (!isCurrent()) return
            if (profiles.some(profile => !profileRegistry.getProfile(profile.id) ||
              !spaceRegistry.list().some(space => space.profileId === profile.id))) {
              throw new Error('The imported profiles have no published Spaces.')
            }
            await runBrowserImportLaunch({ mode: 'nux' }, {
              runBrowserImportWizard: async () => profiles,
              setDefaultProfile: (profileId) => {
                if (isCurrent() && !profileRegistry.setDefaultProfile(profileId)) {
                  throw new Error('The imported profile could not be selected.')
                }
              },
              openProfileWindow,
              refreshApplicationMenu: () => { if (isCurrent()) refreshApplicationMenu() },
              // NUX owns this window. Building the separate Settings snapshot
              // here probes unrelated preferences before the appearance page
              // can paint; opening Settings later reads the committed catalog.
              refreshSettingsWindow: () => {},
            })
            if (isCurrent()) {
              nativeNuxBootstrapStore().imported(profiles)
              nativeNuxImportedProfileIds = [...new Set(profiles.map(profile => profile.id))]
            }
            nuxProfileDebug('import:prepared', () => ({ current: isCurrent(),
              importedProfileIds: nativeNuxImportedProfileIds, defaultProfileId: profileRegistry.getDefaultProfileId() }))
          },
          analytics: nativeNuxAnalytics,
          acknowledge: async (outcome) => {
            const message = nuxImportResultMessage(outcome)
            return nativeNuxImportResultPage.show((id) => {
              if (!isCurrent()) return false
              const shown = bridge.updateNuxWindow({ phase: 'import-result', importResult: {
                id, title: message.message, detail: message.detail, status: outcome.status,
              } })
              if (!shown) nativeNuxImportLifecycle.invalidate()
              return shown
            })
          },
        })
        if (!isCurrent() || attempt.abandoned) return
        if (nativeNuxSkip.requested()) {
          // The coordinator normalizes thrown cleanup/setup errors to failed.
          // Do not turn that failure into successful Skip/browser handoff.
          if (attempt.outcome.status === 'failed') throw new Error('Optional browser import did not drain safely')
          return
        }
        importOutcome = attempt.outcome
        nuxProfileDebug('import:attempt-result', () => ({ current: isCurrent(), advance: attempt.advance,
          status: attempt.outcome?.status, importedProfileIds: nativeNuxImportedProfileIds }))
        if (attempt.advance) break
        // This reopens selection only; every import still requires fresh consent.
        nextDiscovery = await nativeNuxBrowserImportDiscovery.consume()
        if (!isCurrent()) return
      }
      if (!isCurrent()) return
      const passwordSetup = createNativeNuxPasswordSetup(importOutcome)
      passwordSetup.handle({ type: 'password-setup', operation: 'show', sessionId: passwordSetup.sessionId })
      nativeNuxPasswordSetupAvailable = true
      prewarmStartupNativeNuxBrowser()
      bridge.updateNuxWindow({
        phase: 'appearance',
        nuxColor: nativeNuxInitialColor(),
        nuxLook: nativeNuxInitialLook(),
        nuxWorkspace: nativeNuxWorkspace(),
        nuxColorError: '',
        passwordSetup: passwordSetup.snapshot(),
        assets: nativeNuxAssets(),
      })
    } catch (error) {
      drain.fail(error)
      throw error
    } finally {
      run.finish()
      drain.finish()
    }
    return
  }

  if (action.type === 'connect-harness') {
    await handleNativeNuxHarnessConnect(action)
    return
  }

  if (action.type === 'cancel-harness-connect') {
    handleNativeNuxHarnessCancel(action)
    return
  }

  if (action.type === 'subscription-skipped' || action.type === 'subscription-continued') {
    return
  }

  if (action.type === 'open-harness-docs') {
    if (!isAllowedNativeNuxExternalUrl(action.url)) {
      console.warn('[browser-shell:nux] refusing to open non-HTTPS harness docs URL', {
        url: action.url,
      })
      return
    }
    await shell.openExternal(action.url)
    return
  }

  if (action.type === 'open-device-code-url') {
    if (!isAllowedNativeNuxExternalUrl(action.url)) {
      console.warn('[browser-shell:nux] refusing to open non-HTTPS device-code URL', {
        url: action.url,
      })
      return
    }
    await shell.openExternal(action.url)
    return
  }

  if (action.type === 'reroll-stamp') {
    // Retired page: ignore callbacks from older native builds.
    return
  }

  if (action.type === 'set-content-blocking') {
    // Retired onboarding action. Ignore stale callbacks without changing the
    // user's blocker preferences or navigating from a newer screen.
    return
  }

  if (action.type === 'set-default-browser') {
    if (startupNativeNuxCompletionPending) return
    setDefaultBrowser()
    refreshApplicationMenu()
  }

  // Both final choices open the prepared browser directly. Keep accepting the
  // old "show-stamp" decline callback from native builds predating this change.
  if (action.type === 'close' || action.type === 'set-default-browser' || action.type === 'show-stamp') {
    if (startupNativeNuxBrowserWindow) {
      await completeStartupNativeNuxInBrowserWindow(bridge)
      return
    }
    disposeNativeNuxPasswordSetup()
    nativeNuxImportLifecycle.invalidate()
    startupNativeNuxCloseRequestedAsCompletion = nativeNuxAnalytics.isActive()
    nativeNuxPendingHarnessConnection?.controller?.abort()
    nativeNuxPendingHarnessConnection = null
    if (!bridge.completeNuxInBrowserWindow()) bridge.closeNuxWindow()
  }
}

function replayNuxFromDevMenu(section: DevNuxReplaySection): void {
  const isCurrentImportSession = nativeNuxImportLifecycle.startSession()
  nativeNuxSkip.reset()
  const passwordSetup = createNativeNuxPasswordSetup()
  nativeNuxPasswordSetupAvailable = ['subscription', 'default-browser', 'stamp'].includes(section)
  const bridge = createMacNativeSettingsBridge()
  nativeNuxBrowserImportDiscovery.reset()
  nativeNuxBrowserImportDiscovery.prewarm()
  const replayWindow = focusedBrowserShellWindowForShortcut({})
    ?? findHostBrowserShellWindow()
    ?? createAndRegisterManagedWindow({ show: false })
  const replayHost = profileSpaceHost(replayWindow)
  const releaseBrowserPrompts = suppressBrowserPrompts(replayHost)
  let opened = false
  try {
    opened = bridge.showNuxInBrowserWindow(
      replayHost.getNativeWindowHandle(),
      {
        phase: section,
        nuxColor: nativeNuxInitialColor(),
        nuxLook: nativeNuxInitialLook(),
        nuxWorkspace: nativeNuxWorkspace(),
        passwordSetup: passwordSetup.snapshot(),
        firstName: 'there',
        agentHarnesses: nativeNuxAgentHarnesses(),
        assets: nativeNuxAssets(),
      },
      {
        onAction: (action) => {
          if (!isCurrentImportSession()) return
          void handleNativeNuxAction(action)
        },
        onClose: () => {
          releaseBrowserPrompts()
          if (isCurrentImportSession()) {
            nativeNuxExternalOAuthRequestId = undefined
            nativeNuxImportLifecycle.invalidate()
            disposeNativeNuxPasswordSetup()
            nativeNuxSkip.reset()
          }
        },
      },
    )
  } finally {
    if (!opened) releaseBrowserPrompts()
  }
  if (!opened) {
    if (nativeNuxPasswordSetup === passwordSetup) disposeNativeNuxPasswordSetup()
    if (isCurrentImportSession()) nativeNuxImportLifecycle.invalidate()
    console.warn('[browser-shell:nux] native replay window unavailable')
    return
  }
  bridge.focusNuxWindow()
  if (section === 'import') {
    void handleNativeNuxAction({ type: 'start-import' })
  }
}

function unboxNuxFromDevMenu(): void {
  const bridge = createMacNativeSettingsBridge()
  bridge.closeNuxWindow()
  replayNuxFromDevMenu('splash')
}

function populateNewUserEducationTabsFromDevMenu(): void {
  const window = focusedBrowserShellWindowForShortcut({})
  if (!window) {
    console.warn('[browser-shell:nux] no focused browser window for New User Education tabs')
    return
  }
  try {
    populateNativeGettingStartedTabGroup(window)
  } catch (error) {
    console.warn('[browser-shell:nux] failed to populate New User Education tabs', error)
  }
}

function openFileViewerLabFromDevMenu(): void {
  const window = focusedBrowserShellWindowForShortcut({})
  if (!window) {
    console.warn('[file-viewer-lab] no focused browser window')
    return
  }
  try {
    const fixtures = prepareDevFileViewerLabFixtures(app.getPath('userData'))
    sendOpenUrlInTab(window, { url: fixtures.url })
  } catch (error) {
    console.warn('[file-viewer-lab] failed to prepare fixtures', error)
  }
}

function openJavaScriptDialogPlaygroundFromDevMenu(): void {
  const window = focusedBrowserShellWindowForShortcut({})
    ?? findHostBrowserShellWindow()
    ?? createAndRegisterManagedWindow({
      profileId: profileWindowManager.getFocusedWindowProfileId() ?? undefined,
    })
  sendOpenUrlInTab(window, { url: DIALOG_PLAYGROUND_URL })
}

let nativeNuxImportedProfileIds: string[] = []
let nativeNuxPreparedWorkspace: ReturnType<typeof nuxAppearancePreview> | undefined
function nativeNuxBootstrapStore(): NuxBootstrapStore {
  return new NuxBootstrapStore(join(app.getPath('userData'), 'nux-bootstrap-profile.json'))
}
let nativeNuxBootstrapRetirement: Promise<void> | null = null

function retireCompletedNuxBootstrapProfile(host?: BrowserWindow): Promise<void> {
  nuxProfileDebug('cleanup:requested', () => ({ hostId: host?.id, pending: !!nativeNuxBootstrapRetirement }))
  if (nativeNuxBootstrapRetirement) return nativeNuxBootstrapRetirement
  const pending = (async () => {
    const store = nativeNuxBootstrapStore()
    const record = store.read()
    if (!record || deletingSpaceIds.size || (host && host.isDestroyed())) {
      nuxProfileDebug('cleanup:skipped', () => ({ record, deletingSpaceIds: [...deletingSpaceIds], hostDestroyed: host?.isDestroyed() }))
      return
    }
    const active = host ? activeProfileSpaceWindow(host) : null
    if (active?.isDestroyed()) return
    // Without a live host this runs before startup window restoration. Only a
    // recorded, surviving imported Profile may replace the temporary default.
    const activeProfileId = active ? spaceForWindow(active)?.profileId ?? null
      : [profileRegistry.getDefaultProfileId(), ...record.imports.map(item => item.id)]
        .find(id => id && record.imports.some(item => item.id === id) && profileRegistry.getProfile(id) &&
          spaceRegistry.list().some(space => space.profileId === id)) ?? null
    const candidateWindows = () => BrowserWindow.getAllWindows().filter(window => !window.isDestroyed() &&
      profileWindowManager.getWindowProfileId(window.id) === record.owner.id)
    nuxProfileDebug('cleanup:context', () => ({ record, hostId: host?.id, activeWindowId: active?.id, activeProfileId,
      defaultProfileId: profileRegistry.getDefaultProfileId(),
      windows: BrowserWindow.getAllWindows().filter(window => !window.isDestroyed()).map(window => ({
        id: window.id, profileId: profileWindowManager.getWindowProfileId(window.id),
        spaceId: spaceForWindow(window)?.id, spaceProfileId: spaceForWindow(window)?.profileId })),
      spaces: spaceRegistry.snapshotForImport().map(space => ({ id: space.id, profileId: space.profileId,
        createdAtMs: space.createdAtMs, defaultName: space.name === 'Default', look: !!space.look, icon: !!space.icon })),
    }))
    deletingSpaceIds.add(record.owner.id)
    try {
      const outcome = await recoverNuxBootstrapProfile(store, activeProfileId, {
        profile: id => profileRegistry.getProfile(id),
        spaces: () => spaceRegistry.snapshotForImport(),
        sessions: id => readTabSessionProfile(id, true),
        canClose: () => {
          nuxProfileDebug('cleanup:window-guard', () => ({ hostId: host?.id, activeId: active?.id,
            activeDestroyed: active?.isDestroyed(), activeProfileId,
            currentActiveProfileId: active && !active.isDestroyed() ? spaceForWindow(active)?.profileId : null,
            currentActiveWindowId: host && !host.isDestroyed() ? activeProfileSpaceWindow(host)?.id : null,
            candidateWindowIds: candidateWindows().map(window => window.id) }))
          if (active && (active.isDestroyed() || spaceForWindow(active)?.profileId !== activeProfileId)) return false
          if (host && !host.isDestroyed() && activeProfileSpaceWindow(host) !== active) return false
          const windows = candidateWindows()
          return windows.length === 0 || (windows.length === 1 && host !== undefined
            && profileSpaceHost(windows[0]) === host && active !== windows[0])
        },
        close: async () => {
          const windows = candidateWindows()
          return windows.length === 0 || (windows.length === 1 && host !== undefined
            && profileSpaceHost(windows[0]) === host && active !== windows[0]
            && await closeProfileSpaceMember(windows[0]))
        },
        selectDefault: id => { profileRegistry.setDefaultProfile(id) },
        removeProfile: id => { profileRegistry.removeProfile(id) },
        removeSpace: id => spaceRegistry.removeImportEntries([id], space => space.profileId === id &&
          space.createdAtMs === record.owner.createdAtMs),
      })
      startupDebug('main:startup-nux:bootstrap-cleanup', { outcome })
      nuxProfileDebug('cleanup:result', () => ({ outcome, record: store.read(),
        defaultProfileId: profileRegistry.getDefaultProfileId(), profileIds: profileRegistry.listProfiles().map(profile => profile.id) }))
      if (outcome === 'retired' && activeProfileId) {
        refreshApplicationMenu()
        refreshSettingsWindow({ profileId: activeProfileId, section: 'profiles' })
        broadcastProfilesUpdated()
      }
    } finally { deletingSpaceIds.delete(record.owner.id) }
  })()
  nativeNuxBootstrapRetirement = pending
  void pending.finally(() => { if (nativeNuxBootstrapRetirement === pending) nativeNuxBootstrapRetirement = null }).catch(() => {})
  return pending
}

function nativeNuxAppearanceSpaces() {
  const all = spaceRegistry.list()
  if (nativeNuxImportedProfileIds.length) return nativeNuxImportedProfileIds.flatMap(id => all.filter(space => space.profileId === id))
  const profileId = profileRegistry.getDefaultProfileId() ?? resolveProfileId()
  return all.filter(space => space.profileId === profileId)
}

function nativeNuxAppearanceSpace() {
  const spaces = nativeNuxAppearanceSpaces()
  // The retained onboarding window may still belong to the pre-import Profile.
  // Choose from committed import destinations, not that window's old Profile.
  return spaces.find(space => space.id === readLastActiveSpace()) ?? spaces[0]
}

function nativeNuxWorkspace() {
  const prepared = refreshNuxAppearancePreview(nativeNuxPreparedWorkspace, nativeNuxAppearanceSpaces(), nativeNuxAppearanceSpace()?.id)
  if (prepared) return prepared
  const sessions = new Map<string, ReturnType<typeof readTabSessionProfile>>()
  const icons = new Map<string, ReturnType<typeof loadFaviconMaps>>()
  return nuxAppearancePreview(nativeNuxAppearanceSpaces(), nativeNuxAppearanceSpace()?.id, space => {
    if (!sessions.has(space.profileId)) sessions.set(space.profileId, readTabSessionProfile(space.profileId))
    return (sessions.get(space.profileId)?.windows ?? [])
      .filter(window => spaceRegistry.spaceForSession(space.profileId, window.id)?.id === space.id)
  }, (space, url) => {
    if (!icons.has(space.profileId)) {
      const profile = profileRegistry.getProfile(space.profileId)
      const path = profile ? session.fromPartition(profile.partition).getStoragePath() : null
      icons.set(space.profileId, loadFaviconMaps(path ?? undefined))
    }
    const cached = icons.get(space.profileId)
    return cached ? faviconForUrl(cached, url) : undefined
  }, { hideBlankBootstrapTabs: nativeNuxImportedProfileIds.length === 0 })
}

function nativeNuxInitialLook() {
  const space = nativeNuxAppearanceSpace()
  return space?.look ?? defaultSpaceLook(space?.color)
}

function nativeNuxInitialColor(): string {
  return spaceLookAccent(nativeNuxInitialLook())
}

function prepareStartupNativeNuxBrowser(): Promise<BrowserWindow | null> {
  const host = startupNativeNuxBrowserWindow
  if (!host || host.isDestroyed() || !startupNativeNuxInProgress) return Promise.resolve(null)
  const selectedSpace = startupNativeNuxAuthOnly
    ? spaceForWindow(activeProfileSpaceWindow(host))
    : nativeNuxAppearanceSpace() ?? spaceForWindow(activeProfileSpaceWindow(host))
  const key = JSON.stringify([selectedSpace?.id, selectedSpace?.look, selectedSpace?.color])
  const previous = startupNativeNuxPreparation
  if (previous?.host === host && previous.key === key) return previous.promise
  const preparation = { host, key, promise: Promise.resolve<BrowserWindow | null>(null) }
  startupNativeNuxPreparation = preparation
  const isCurrent = () => startupNativeNuxPreparation === preparation && startupNativeNuxInProgress
    && startupNativeNuxBrowserWindow === host && !host.isDestroyed()
  preparation.promise = (async () => {
    // Serialize changes of destination; an older preparation must never win
    // a race against a more recent selection/theme or a new import session.
    await previous?.promise.catch(() => null)
    if (!isCurrent()) return null
    let target = activeProfileSpaceWindow(host)
    const activeSpace = spaceForWindow(target)
    if (selectedSpace && activeSpace?.id !== selectedSpace.id) {
      if (!stableProfileWindowEnabled) throw new Error('Same-window NUX requires the native Space host.')
      // Native presentation hands off between the current and selected sidebars.
      await waitForNativeBrowserShell(target.webContents)
      if (!isCurrent()) return null
      target = (await profileSpaces.switchTo(target, selectedSpace.id)).window
    } else {
      if (!activeSpace) throw new Error('The browser has no active Space.')
      await profileSpaces.prepareSpace(target, activeSpace.id)
    }
    // Both paths wait for the selected Space's native chrome and content.
    // Other Spaces may still be loading or waiting for sign-in.
    if (!isCurrent()) return null
    if (profileSpaceHost(target) !== host) throw new Error('The browser no longer belongs to the NUX window.')
    return target
  })().catch(error => {
    if (startupNativeNuxPreparation === preparation) startupNativeNuxPreparation = null
    throw error
  })
  return preparation.promise
}

function prewarmStartupNativeNuxBrowser(): void {
  void prepareStartupNativeNuxBrowser().catch(error => {
    // Prewarming is speculative: the final action retries, without interrupting
    // the user with an error while they are still choosing their preferences.
    console.warn('[browser-shell:nux] browser prewarm deferred until completion', error)
  })
}

async function completeStartupNativeNuxInBrowserWindow(bridge: MacNativeSettingsBridge): Promise<void> {
  const host = startupNativeNuxBrowserWindow
  if (!host || host.isDestroyed() || startupNativeNuxCompletionPending) return
  startupNativeNuxCompletionPending = true
  if (startupNativeNuxAuthOnly) bridge.updateNuxWindow({ phase: 'auth', authHandoffReady: true, busy: true })
  const isCurrent = () => startupNativeNuxInProgress && startupNativeNuxBrowserWindow === host && !host.isDestroyed()
  try {
    const target = await prepareStartupNativeNuxBrowser()
    if (!isCurrent()) return
    if (!target || target.isDestroyed() || profileSpaceHost(target) !== host)
      throw new Error('The prepared browser is no longer available.')
    if (!startupNativeNuxAuthOnly && !startupNativeNuxGettingStartedSeeded) {
      startupNativeNuxGettingStartedSeeded = populateNativeGettingStartedTabGroup(target)
    }
    // Native close callback is delivered after the overlay has detached. Only
    // then persist completion; cancelled/failed preparations remain resumable.
    startupNativeNuxCloseRequestedAsCompletion = true
    // Content and chrome are already committed behind the actual NUX overlay.
    // Detach it on the same native host; never substitute a screenshot/window.
    if (!bridge.completeNuxInBrowserWindow()) {
      startupNativeNuxCloseRequestedAsCompletion = false
      throw new Error('The NUX overlay could not finish in its browser window.')
    }
    disposeNativeNuxPasswordSetup()
    nativeNuxImportLifecycle.invalidate()
    nativeNuxPendingHarnessConnection?.controller?.abort()
    nativeNuxPendingHarnessConnection = null
  } catch (error) {
    startupNativeNuxPreparation = null
    if (!isCurrent()) return
    startupNativeNuxCloseRequestedAsCompletion = false
    console.warn('[browser-shell:nux] browser preparation failed; leaving NUX available to retry', error)
    nativeNuxAnalytics.stepFailed('nux_window_open', 'browser_handoff_failed')
    if (startupNativeNuxAuthOnly) {
      bridge.updateNuxWindow({ phase: 'auth', authHandoffReady: true, busy: false,
        error: 'You’re signed in. Try Open Radius again.' })
    }
    bridge.showNuxConfirmation({
      title: 'Couldn’t open your browser yet',
      detail: startupNativeNuxAuthOnly ? 'You’re signed in. Try Open Radius again.' : 'Your setup is saved. Try Open Radius again.', primaryLabel: 'OK',
    })
    if (isCurrent()) bridge.focusNuxWindow()
  } finally {
    if (startupNativeNuxBrowserWindow === host && !startupNativeNuxCloseRequestedAsCompletion) startupNativeNuxCompletionPending = false
  }
}

async function playStartupNativeNux(
  mode: 'onboarding' | 'reauth' = 'onboarding',
  onBrowserCreated?: (window: BrowserWindow) => void,
): Promise<boolean> {
  nativeNuxSkip.reset()
  const bridge = createMacNativeSettingsBridge()
  if (!bridge.isAvailable()) {
    console.warn('[browser-shell:nux] startup NUX skipped because the native host is unavailable')
    return false
  }

  const isCurrentImportSession = nativeNuxImportLifecycle.startSession()
  const passwordSetup = createNativeNuxPasswordSetup()
  const authOnly = mode === 'reauth'
  startupNativeNuxAuthOnly = authOnly
  if (!authOnly) markNativeNuxStartupStarted()
  startupNativeNuxInProgress = true
  startupNativeNuxCloseRequestedAsCompletion = false
  startupNativeNuxCompletionPending = false
  startupNativeNuxGettingStartedSeeded = false
  startupNativeNuxPreparation = null
  nativeNuxAnalytics.start(authOnly ? 'reauth' : 'startup')
  // Only an actual onboarding session speculates on source-browser discovery.
  // Returning browser startup must not create this optional utility process.
  if (!authOnly) nativeNuxBrowserImportDiscovery.prewarm()
  return new Promise<boolean>((resolve) => {
    let settled = false
    let browserWindow: BrowserWindow | null = null
    let releaseBrowserPrompts = () => {}
    const finish = (completed: boolean): void => {
      nuxProfileDebug('nux:finish', () => ({ completed, settled, hostId: browserWindow?.id,
        hostDestroyed: browserWindow?.isDestroyed(), seeded: startupNativeNuxGettingStartedSeeded,
        record: nativeNuxBootstrapStore().read() }))
      if (settled) return
      settled = true
      nativeNuxSkip.reset()
      releaseBrowserPrompts()
      nativeNuxPendingHarnessConnection?.controller?.abort()
      nativeNuxPendingHarnessConnection = null
      nativeNuxPendingEmailVerification = null
      nativeNuxExternalOAuthRequestId = undefined
      if (isCurrentImportSession()) {
        nativeNuxImportLifecycle.invalidate()
        disposeNativeNuxPasswordSetup()
      }
      startupNativeNuxInProgress = false
      startupNativeNuxAuthOnly = false
      startupNativeNuxBrowserWindow = null
      startupNativeNuxCompletionPending = false
      startupNativeNuxPreparation = null
      nativeNuxBrowserImportDiscovery.reset()
      if (completed) {
        // The native overlay restores its prior responder while detaching.
        // Return keyboard ownership to the selected runtime only AFTER that.
        if (browserWindow && !browserWindow.isDestroyed()) {
          try { focusActiveProfileSpace(browserWindow) }
          catch (error) { console.warn('[browser-shell:nux] Could not restore browser focus', error) }
          profileSpaces.schedulePrewarm(activeProfileSpaceWindow(browserWindow))
        }
        if (!authOnly) {
          markNativeNuxStartupCompleted()
          try { nativeNuxBootstrapStore().complete() }
          catch (error) { console.warn('[browser-shell:nux] temporary Profile cleanup record retained', error) }
          if (startupNativeNuxGettingStartedSeeded) markNativeNuxGettingStartedTabsSeeded()
          // Only the inactive bootstrap runtime is retired. The presentation
          // window has no Profile and outlives every individual Space runtime.
          if (browserWindow) void retireCompletedNuxBootstrapProfile(browserWindow).catch(error => {
            console.warn('[browser-shell:nux] temporary Profile retained after cleanup failure', error)
          })
        }
      }
      resolve(completed)
    }

    const data: NativeNuxWindowData =
      {
        phase: authOnly ? 'auth' : 'splash',
        showBrandedUnboxing: !authOnly,
        authenticationOnly: authOnly,
        ...(authOnly ? { authMode: 'signin' as const } : {}),
        nuxColor: nativeNuxInitialColor(),
        nuxLook: nativeNuxInitialLook(),
        nuxWorkspace: nativeNuxWorkspace(),
        passwordSetup: passwordSetup.snapshot(),
        firstName: 'there',
        agentHarnesses: nativeNuxAgentHarnesses(),
        assets: nativeNuxAssets(),
      }
    const callbacks = {
        onAction: (action: NativeNuxAction) => {
          nuxProfileDebug('nux:action', () => ({ type: action.type, current: isCurrentImportSession() }))
          if (!isCurrentImportSession()) return
          void handleNativeNuxAction(action)
        },
        onClose: (nativeCompleted: boolean) => {
          nuxProfileDebug('nux:close', () => ({ nativeCompleted,
            requestedCompletion: startupNativeNuxCloseRequestedAsCompletion }))
          const completed = nativeCompleted && startupNativeNuxCloseRequestedAsCompletion
          nativeNuxAnalytics.finish(completed)
          startupNativeNuxCloseRequestedAsCompletion = false
          finish(completed)
        },
      }
    let opened = false
    try {
      const lastSpace = readLastActiveSpace()
      const selectedSpace = (lastSpace ? spaceRegistry.get(lastSpace) : null) ?? spaceRegistry.get(resolveProfileId())
      if (!selectedSpace) throw new Error('No initial Space is available.')
      const saved = readTabSessionWindows(selectedSpace.profileId)
        .find(window => spaceRegistry.spaceForSession(selectedSpace.profileId, window.id)?.id === selectedSpace.id)
      if (!stableProfileWindowEnabled) throw new Error('Same-window NUX requires the native Space host.')
      const host = createPresentationWindow()
      releaseBrowserPrompts = suppressBrowserPrompts(host)
      browserWindow = host
      startupNativeNuxBrowserWindow = host
      installProfileSurfaceCloseHandler(host, () => true,
        () => appQuitRequested || updateRestartWindowCloseGuarded,
        error => console.error('[nux] Presentation close failed', error))
      externalLinkWindowHistory.observe(host)
      host.once('closed', () => {
        forgetProfileSpacePresentation(host.id)
        if (!settled) { nativeNuxAnalytics.finish(false); finish(false) }
      })
      const initialBrowser = createAndRegisterManagedWindow({
        profileId: selectedSpace.profileId, spaceId: selectedSpace.id, show: false,
        ...(saved ? { tabSessionWindowId: saved.id } : {}),
        browserTabSessionWindow: nuxInitialBrowserSession(saved ? {
          version: 3, tabs: saved.tabs, groups: saved.groups, activeTabId: saved.activeTabId,
          ...(saved.layout ? { layout: saved.layout } : {}),
        } : undefined, nativeNuxBootstrapStore().read()?.owner, profileRegistry.getProfile(selectedSpace.profileId)),
        beforeLoad: (window) => {
          // Install the opaque native layer before browser chrome/ContentsViews
          // are allowed to load. No browser frame can flash before the NUX.
          try { createProfileSpaceSurface(host, window) }
          catch (error) { window.destroy(); throw error }
          opened = bridge.showNuxInBrowserWindow(host.getNativeWindowHandle(), data, callbacks)
        },
      })
      onBrowserCreated?.(initialBrowser)
    } catch (error) {
      console.warn('[browser-shell:nux] same-window startup could not attach', error)
      opened = false
      bridge.closeNuxWindow()
      // A failed initial lease has no browser behind it. Do not leave an
      // empty presentation window visible or mistake it for a restored shell.
      if (browserWindow && !browserWindow.isDestroyed() && !isProfileSpacePresentationHost(browserWindow)) {
        browserWindow.destroy()
      }
    }
    if (!opened) {
      console.warn('[browser-shell:nux] startup NUX skipped because the native window did not open')
      nativeNuxAnalytics.stepFailed('nux_window_open', 'native_window_unavailable')
      nativeNuxAnalytics.finish(false)
      finish(false)
      // Failed attachment never creates a substitute NUX window. Keep a real
      // browser reachable and allow the next launch to resume setup.
      if (browserWindow && !browserWindow.isDestroyed()) showWindowRespectingActivationMode(browserWindow)
      return
    }

    bridge.focusNuxWindow()
    startWorkOSAuthCallbackRouting()
  })
}

async function restoreStartupNuxOrInitialBrowserWindows(
  hasStoredProfilesBeforeBootstrap: boolean,
): Promise<void> {
  try {
    // Also finishes an interrupted profile/catalog cleanup before a stale Space
    // can be restored. Missing/corrupt ownership never authorizes deletion.
    if (hasCompletedNativeNuxStartup()) nativeNuxBootstrapStore().complete()
    await retireCompletedNuxBootstrapProfile()
  } catch (error) {
    console.warn('[browser-shell:nux] temporary Profile cleanup deferred until next startup', error)
  }
  if (process.env[SKIP_STARTUP_NUX_ENV] === '1') {
    startupDebug('main:startup-nux:skipped-env', {
      env: SKIP_STARTUP_NUX_ENV,
      hasStoredProfilesBeforeBootstrap,
    })
  }
  let mode: 'onboarding' | 'reauth' | null = null
  try {
    mode = await startupNativeAuthMode({
      skip: process.env[SKIP_STARTUP_NUX_ENV] === '1',
      onboarding: shouldPlayNativeNuxOnStartup(hasStoredProfilesBeforeBootstrap),
      session: getWorkOSAuthSession,
    })
  } catch (error) {
    // Do not mistake a temporarily unavailable Keychain for confirmed sign-out.
    // The renderer remains auth-gated and can retry its existing session read.
    console.warn('[browser-shell:nux] account state unavailable at startup', error)
  }
  if (mode) {
    startupDebug('main:startup-nux:start', {
      hasStoredProfilesBeforeBootstrap,
    })
    const reauthBrowser: { current?: BrowserWindow } = {}
    const completed = await playStartupNativeNux(mode, window => { reauthBrowser.current = window })
    startupDebug('main:startup-nux:end', {
      completed,
      windowCount: BrowserWindow.getAllWindows().length,
    })
    if (appQuitRequested) return
    if (mode === 'reauth') {
      // Reauthentication owns one existing session root, not the complete
      // saved-window catalog. Continue the ordinary restart/restore path and
      // exclude only that exact live root to avoid duplicating its auth host.
      const window = reauthBrowser.current
      const profileId = window && !window.isDestroyed() ? profileWindowManager.getWindowProfileId(window.id) : null
      const sessionId = window && !window.isDestroyed() ? getTabSessionWindowId(window.id) : null
      await restoreInitialBrowserWindows({ seedGettingStartedTabs: false,
        ...(profileId && sessionId ? { alreadyRestored: { profileId, sessionId } } : {}),
      })
      return
    }
    // The NUX already owns an actual browser, including retained Space runtimes.
    // Do not restore a second visible window after fading out its native view.
    if (BrowserWindow.getAllWindows().some(window => !window.isDestroyed() && getWindowContext(window).mode === 'browser')) return
  }

  const shouldSeedGettingStartedTabs = shouldSeedNativeNuxGettingStartedTabs()
  const seededGettingStartedTabs = await restoreInitialBrowserWindows({
    seedGettingStartedTabs: shouldSeedGettingStartedTabs,
  })
  if (seededGettingStartedTabs) {
    markNativeNuxGettingStartedTabsSeeded()
  }
}

function refreshApplicationMenu(): void {
  installApplicationMenu({
    createWindow: (profileId) => {
      if (deletingProfileId === resolveProfileId(profileId)) return
      createAndRegisterManagedWindow({ profileId })
    },
    createPrivateWindow: () => {
      void openPrivateBrowsingWindow()
    },
    openSettings: (options) => {
      openSettingsWindow(options)
    },
    getUpdateState: getBrowserShellUpdateState,
    runUpdateAction: () => {
      void runBrowserShellNativeUpdateAction().catch((error) => {
        console.warn('[updates] Application menu update action failed:', error)
      })
    },
    openProfileWindow: (profileId) => {
      const source = focusedBrowserShellWindowForShortcut({})
      if (source && spaceForWindow(source)) {
        void selectBrowserProfileSpace(source, profileId).catch(error => console.error('[spaces] Profile switch failed', error))
      } else openProfileWindow(profileId)
    },
    createSpace: () => {
      const focused = focusedBrowserShellWindowForShortcut({})
      const window = focused && spaceForWindow(focused) && getWindowContext(focused).mode === 'browser'
        ? focused : createAndRegisterManagedWindow()
      beginBrowserSpaceCreation(window)
    },
    setDefaultBrowser: () => {
      setDefaultBrowser()
      refreshApplicationMenu()
    },
    keepInDock: keepRadiusInDock,
    isDefaultBrowser: () => getDefaultBrowserStatus().isDefault,
    listProfiles: () => {
      const usedProfiles = new Set(spaceRegistry.list().map(space => space.profileId))
      return profileRegistry.listProfiles().filter(profile => usedProfiles.has(profile.id))
    },
    getFocusedProfileId: () => profileWindowManager.getFocusedWindowProfileId(),
    listRecentChats: recentChatMenu.get,
    openRecentChat: openRecentChatFromApplicationMenu,
    dev: {
      showDevMenu: !app.isPackaged,
      forceUpdateButtonVisible: getBrowserShellDevUpdateButtonOverride(),
      setForceUpdateButtonVisible: (enabled) => {
        setBrowserShellDevUpdateButtonOverride(enabled)
        refreshApplicationMenu()
      },
      showUpdateProgressWindowPreview: () => {
        showBrowserShellDevUpdateProgressWindowPreview()
      },
      downloadsPreviewVisible: isDevNativeDownloadsPreviewVisible(),
      setDownloadsPreviewVisible: (enabled) => {
        if (enabled) {
          showDevNativeDownloadsPreview()
        } else {
          closeDevNativeDownloadsPreview()
        }
        refreshApplicationMenu()
      },
      openJavaScriptDialogPlayground: openJavaScriptDialogPlaygroundFromDevMenu,
      worktreeCreationDebugScenario: getWorktreeCreationDebugScenario(),
      setWorktreeCreationDebugScenario: (scenario) => {
        setWorktreeCreationDebugScenario(scenario)
        refreshApplicationMenu()
      },
      populateNewUserEducationTabs: populateNewUserEducationTabsFromDevMenu,
      openFileViewerLab: openFileViewerLabFromDevMenu,
      unboxNux: unboxNuxFromDevMenu,
      replayNux: replayNuxFromDevMenu,
      forceChromeImportAccess: devForceChromeImportAccess,
      setForceChromeImportAccess: (enabled) => {
        devForceChromeImportAccess = enabled
        refreshApplicationMenu()
      },
    },
  })
}

function installBrowserShellWindowOpenRouting(window: BrowserWindow, profileId: string): void {
  window.webContents.setWindowOpenHandler(createBrowserShellWindowOpenHandler({
    openTab: (url, active) => {
      sendOpenUrlInTab(window, { url, active })
    },
    openWindow: (url) => {
      const privateProfile = getPrivateBrowsingProfile(profileId)
      if (privateProfile) {
        createPrivateBrowsingWindowForProfile(privateProfile, { url })
        return
      }
      const targetWindow = createAndRegisterManagedWindow({ profileId })
      sendOpenUrlInTab(targetWindow, { url })
    },
    onDenied: (details, reason) => {
      console.warn('[browser-shell] blocked unmanaged shell window open', {
        disposition: details.disposition,
        profileId,
        reason,
        windowId: window.id,
      })
    },
  }))
}

function installWindowQuitCancellationHandler(window: BrowserWindow): void {
  const cancelled = () => {
    quitDiagnostics.record('window-veto', { windowId: window.id, lifecyclePhase: appQuitLifecycle.phase,
      appQuitRequested, updateRestartWindowCloseGuarded })
    const cancelledQuit = appQuitLifecycle.cancel()
    if (!cancelledQuit && !updateRestartWindowCloseGuarded) return
    if (updateRestartWindowCloseGuarded) cancelBrowserShellUpdateRestart()
    // Private/utility windows have no Space to reactivate. Quit presentation
    // already restores any of them that were visible before the cancelled quit.
    if (!spaceIdsByWindow.has(window.id)) return
    // Native app quit may have closed the physical host before a retained
    // Space vetoes. Its leases/chrome have returned home.
    const host = profileSpaceHost(window)
    if (host.isDestroyed()) return
    // A transaction broadcasts cancellation to earlier yes voters too. Their
    // retained, inactive Spaces must not steal presentation from the active
    // Space merely because their cancellation notification arrived first.
    const active = activeProfileSpaceWindow(window)
    if (active.isDestroyed()) return
    profileSpaces.activate(active)
    if (!host.isVisible()) showWindowRespectingActivationMode(host)
  }
  observeWindowQuitCancellation(window, cancelled, () => {
    const generation = updateRestartCloseGeneration
    const cancel = appQuitLifecycle.guardCurrentAttempt(cancelled)
    return () => { if (generation === updateRestartCloseGeneration) cancel() }
  })
}

function installLastBrowserSurfaceCloseHandler(window: BrowserWindow): void {
  window.on('close', event => {
    if (event.defaultPrevented || appQuitRequested || updateRestartWindowCloseGuarded || startupNativeNuxInProgress) return
    const spaceId = spaceIdsByWindow.get(window.id)
    // Retiring a Space's backing runtime is not a request to quit the app.
    if (spaceId && (deletingSpaceIds.has(spaceId) || changingSpaceProfileIds.has(spaceId))) return
    const host = profileSpaceHost(window)
    if (window !== host || host.isDestroyed()) return
    // Count every registered user surface, including PWAs and page popups.
    // The controller owns logical collections even when native presentation
    // is disabled; hidden Space runtimes are not independent user windows.
    const surfaces = new Set(BrowserWindow.getAllWindows()
      .filter(candidate => !candidate.isDestroyed() && profileWindowManager.getWindowProfileId(candidate.id))
      .map(candidate => profileSpaceHost(profileSpaces.activeWindowFor(candidate)))
      .filter(candidate => !candidate.isDestroyed()))
    if (surfaces.size !== 1 || !surfaces.has(host)) return
    // window-all-closed is too late: onClosed has already removed each Space's
    // saved session and the renderers can no longer flush pending mutations.
    // Reuse normal quit confirmation, session flush and native unload voting
    // while every runtime is still alive. Other browser surfaces close normally.
    event.preventDefault()
    quitDiagnostics.begin('last-browser-surface')
    app.quit()
  })
}

const browserWindowRuntimes = new Map<number, RadiusWindowRuntime>()
const nativeWindowPersistence = new Map<number, NativeWindowSessionPersistence>()
const persistNativeWindow = createProfileSessionWriter(undoLedgerStorage)

function startNativeWindowPersistence(window: BrowserWindow, profileId: string): void {
  const native = window as BrowserWindow & import('./browser-runtime/electron-window-driver').NativeSessionWindow & {
    captureBrowserTabSession(): Promise<NativeSessionCapture>
    isBrowserTabSessionCaptureCurrent(capture: Pick<NativeSessionCapture, 'windowId' | 'modelRevision' | 'layoutRevision' | 'presentationRevision'>): boolean
  }
  const writeContext = () => {
    const profile = profileRegistry.getProfile(profileId)
    return {
      ...tabSessionWindowWriteContext(profileId, window),
      skipPreparedEmpty: unpersistedSpaceWindows.has(window.id),
      newtabOverride: profile ? withProfileNewtabOverride(profile)?.newtabOverride?.url ?? undefined : undefined,
    }
  }
  const persistence = new NativeWindowSessionPersistence({
    capture: () => native.captureBrowserTabSession(),
    policy: () => {
      if (window.isDestroyed() || profileWindowManager.getWindowProfileId(window.id) !== profileId
        || !profileIdShouldPersistBrowserState(profileId) || !shouldPersistWindowTabSession(window)) {
        throw new Error('Native session persistence policy is unavailable')
      }
      return { revision: nativeAgentTabOwnership.getVersion(), excludedBrowserTabIds: nativeAgentTabOwnership.ownedTabIds() }
    },
    persist: async (capture, excluded, current) => {
      const context = writeContext()
      const fingerprint = JSON.stringify(context)
      const { windowId, modelRevision, layoutRevision, presentationRevision } = capture
      const fence = { windowId, modelRevision, layoutRevision, presentationRevision }
      const result = await persistNativeWindow({ ...context, capture, excludedTabIds: [...excluded] }, () =>
        current() && native.isBrowserTabSessionCaptureCurrent(fence) && JSON.stringify(writeContext()) === fingerprint)
      if (result === 'written' && !window.isDestroyed()
        && profileWindowManager.getWindowProfileId(window.id) === profileId) didPersistWindowTabSession(window)
      return result
    },
    observe: (changed, closed) => {
      native.on('browser-tab-model-changed', changed)
      window.on('resize', changed)
      window.on('move', changed)
      const offClosed = onWindowClosed(window, closed)
      const off = nativeAgentTabOwnership.subscribe(changed)
      return () => {
        off()
        native.removeListener('browser-tab-model-changed', changed)
        window.removeListener('resize', changed)
        window.removeListener('move', changed)
        offClosed()
      }
    },
    schedule: callback => setTimeout(callback, 350),
    cancel: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
    yield: () => new Promise(resolve => setImmediate(resolve)),
    report: error => console.error('[browser-shell] Native session persistence failed', error),
  })
  nativeWindowPersistence.set(window.id, persistence)
  onWindowClosed(window, () => { nativeWindowPersistence.delete(window.id); persistence.dispose() })
  persistence.start()
}

function startBrowserWindowRuntime(createdWindow: BrowserWindow, profileId: string,
  chromeStyle: BrowserWindowChromeStyle, nativeReady: () => void, initialUrl?: string): void {
  const nativeWindow = createdWindow as BrowserWindow & import('./browser-runtime/electron-window-driver').NativeSessionWindow
  const currentProfile = () => {
    const value = resolveBrowserShellProfileForWindow(createdWindow)
    if (!value) throw Error('Browser window has no profile')
    return value
  }
  const confirmBeforeUnload = async (_tabId: number, isReload: boolean) => {
    if (createdWindow.isDestroyed()) return false
    const result = await dialog.showMessageBox(profileSpaceHost(createdWindow), {
      type: 'warning', message: isReload ? 'Reload this page?' : 'Leave this page?',
      detail: 'Changes you made may not be saved.', buttons: ['Stay', isReload ? 'Reload' : 'Leave'],
      defaultId: 0, cancelId: 0, noLink: true,
    })
    return !createdWindow.isDestroyed() && result.response === 1
  }
  let undo: Promise<import('./features/tabs/native-recently-closed-service').NativeRecentlyClosedService> | undefined
  const loadUndo = () => undo ??= import('./features/tabs/native-recently-closed-service').then(({ NativeRecentlyClosedService, requireNativeUndoWindow }) =>
    new NativeRecentlyClosedService({
      window: requireNativeUndoWindow(createdWindow),
      policy: () => {
        const id = createdWindow.isDestroyed() ? null : profileWindowManager.getWindowProfileId(createdWindow.id)
        const persistent = profileIdShouldPersistBrowserState(id)
        if (!id || (persistent && !profileRegistry.hasProfile(id))) {
          throw Error('Browser window has no profile')
        }
        return { profileId: id, persistent, isTabExcluded: tabId => nativeAgentTabOwnership.isOwned(tabId) }
      },
      authorization: () => runtime.captureAuthorization(), store: nativeRecentlyClosedStore,
      restoreOptions: () => ({ preloadPath: getContentViewKeybindingsPreloadPath(), allowPopups: true,
        allowChromeHistory: currentProfile().allowChromeHistory !== false,
        allowChromeSettings: currentProfile().allowChromeSettings !== false,
        allowChromeWebUI: currentProfile().allowChromeWebUI !== false,
        webPreferences: radiusContentWebPreferencesForNewTab(createdWindow) }),
      confirmBeforeUnload, restoreWindow: entry => Boolean(restoreRecentlyClosedWindowEntry(currentProfile().id, entry)),
      changed: refreshApplicationMenu, report: error => console.error('[native-undo]', error),
    }))
  const newTabOptions: import('./browser-runtime/electron-window-driver').WindowSessionPolicy['newTabOptions'] = (requestedUrl, placement, model) => {
      const profile = currentProfile()
      const url = requestedUrl ?? withNewtabPresentationSeed(
        resolveInternalPageAlias(withProfileNewtabOverride(profile)?.newtabOverride?.url ?? NEWTAB_URL),
        newtabPresentationSeedForWindow(createdWindow))
      const baseMetadata = metadataWithRadiusCoreSurfaceInstanceForInternalPageUrl(undefined, url)
      const metadata = placement ? metadataForNativeTabCreation(
        model ?? (nativeWindow as import('./browser-runtime/electron-window-driver').NativeSessionWindow).getBrowserTabModelSnapshot(),
        placement, baseMetadata) : baseMetadata
      return { active: true, highlighted: true, resultMode: 'details', url,
        partition: profile.partition, preloadPath: getContentViewKeybindingsPreloadPath(),
        allowChromeHistory: profile.allowChromeHistory !== false,
        allowChromeSettings: profile.allowChromeSettings !== false,
        allowChromeWebUI: profile.allowChromeWebUI !== false, allowPopups: true, autoDiscardable: true,
        metadata,
        webPreferences: radiusContentWebPreferencesForNewTab(createdWindow) }
  }
  const loadWindowNewtabServices = async (): Promise<void> => {
    if (appQuitRequested || createdWindow.isDestroyed()) throw Error('New-tab window retired')
    const authorized = runtime.captureAuthorization()
    if (!authorized()) throw Error('New-tab window is not authorized')
    if (nativeWindowNewtabServices.has(createdWindow.id)) return
    const [{ WindowWarmSurface, requireNativeWarmSurfaceWindow }, { createWindowNewtabPolicy }, { prepareWindowCreationUrl }] = await Promise.all([
      import('./browser-runtime/window-warm-surface'), import('./browser-runtime/window-newtab-policy'),
      import('./browser-runtime/split-url-policy'),
    ])
    if (appQuitRequested || createdWindow.isDestroyed() || !authorized()) throw Error('New-tab window retired')
    // Different creation capabilities can demand policy concurrently. Imports
    // share their promise, and this synchronous commit creates one owner.
    if (nativeWindowNewtabServices.has(createdWindow.id)) return
    const policy = createWindowNewtabPolicy(currentProfile, getSettingsPreferencesPayload())
    const target = () => resolveInternalPageAlias(withProfileNewtabOverride(currentProfile())?.newtabOverride?.url ?? NEWTAB_URL)
    const surface = new WindowWarmSurface({
      window: requireNativeWarmSurfaceWindow(nativeWindow),
      enabled: () => !isWarmNewtabSurfaceDisabled() && parseRadiusCoreSurfaceUrl(target())?.surfaceName === 'chat',
      authorized: () => !appQuitRequested && runtime.isAuthorized(), target, seed: policy.seed,
      ...(process.platform === 'darwin' ? {
        observePresentation: (presented: () => void) => subscribeNativeBrowserShellViewportPresented(createdWindow.webContents, id => {
          if (!createdWindow.isDestroyed() && nativeWindow.getBrowserTab(id)?.focused === true) presented()
        }),
      } : {}),
      options: url => {
        const snapshot = runtime.session.getSnapshot().model
        const prepared = prepareWindowCreationUrl(snapshot, undefined, url,
          undefined, currentProfile().id, policy.seed())
        const options = newTabOptions(prepared.url)
        return { ...options, metadata: browserShellMetadataWithTabExtras(options.metadata,
          browserShellTabExtrasFromMetadata(prepared.metadata), false) }
      },
    })
    nativeWindowNewtabServices.set(createdWindow.id, { surface, policy })
    onWindowClosed(createdWindow, () => { surface.dispose(); nativeWindowNewtabServices.delete(createdWindow.id) })
    const burst = pendingNewTabShortcutBurstsByWindowId.get(createdWindow.id)
    if (burst) surface.hold(burst.warmRefillHoldId)
    surface.refresh()
  }
  const groupNameProgress = new Map<string, { loading: boolean; generation: number }>()
  const requestWindowSelectionFocus =
    (tabId: number, focus: 'default' | 'content' | 'preserve', removedHandleId?: number) => {
      const current = runtime.captureAuthorization()
      const complete = () => {
        if (focus === 'content' || !current() || createdWindow.isDestroyed()) return
        const tab = nativeWindow.getBrowserTab(tabId) as { webContents?: WebContents } | null
        if (tab?.webContents) restoreNativeComposerFocus(tab.webContents,
          () => current() && !createdWindow.isDestroyed() && nativeWindow.getBrowserTab(tabId)?.focused === true, true)
      }
      if (process.platform === 'darwin') {
        requestNativeBrowserShellSelectionFocus(createdWindow, focus === 'preserve' ? null : tabId, current, complete, removedHandleId)
      } else if (focus !== 'preserve' && current() && nativeWindow.focusBrowserTabViewport(tabId)) complete()
    }
  const runtime = new RadiusWindowRuntime(createdWindow, {
    nativeChrome: process.platform === 'darwin',
    authorizationChanged: () => { nativeWindowNewtabServices.get(createdWindow.id)?.surface.refresh() },
    requestFocus: requestWindowSelectionFocus,
    requestCloseFocus: (tabId, removedHandleId) => requestWindowSelectionFocus(tabId, 'default', removedHandleId),
    didActivate: (tabId, focus) => {
      if (focus === 'content' || !runtime.isAuthorized() || createdWindow.isDestroyed()) return
      const tab = nativeWindow.getBrowserTab(tabId) as { webContents?: WebContents } | null
      if (tab?.webContents) restoreNativeComposerFocus(tab.webContents,
        () => runtime.isAuthorized() && !createdWindow.isDestroyed()
          && nativeWindow.getBrowserTab(tabId)?.focused === true, true)
    },
    initializeEmptyWindow: chromeStyle === 'browser' && !hasPendingTabTearOut(createdWindow.id),
    initialUrl: initialUrl ? resolveInternalPageAlias(initialUrl) : undefined,
    lastTabDisposition: chromeStyle === 'page-popup' ? 'close-window' : 'none',
    readyCapabilities: chromeStyle === 'browser' ? ['omnibox'] : [],
    capabilities: [{ descriptor: { id: 'recently-closed', title: 'Recently closed',
      commands: [{ id: 'restore', title: 'Reopen closed tab or window' }] }, load: loadUndo },
      { descriptor: { id: 'omnibox', title: 'Navigation', commands: [
        { id: 'new-tab', title: 'New tab' }, { id: 'focus-address', title: 'Edit address' },
        { id: 'focus-split', title: 'Choose split destination' },
        { id: 'actions', title: 'Actions' }, { id: 'search-tabs', title: 'Search tabs' },
        { id: 'files', title: 'Open file picker' }, { id: 'perform-action', title: 'Run action' },
      ] }, load: async () => {
        const [{ createWindowOmnibox }, { mainOmnibarPresenter }, { createWindowFind }, { WindowOmniboxFavicons }] = await Promise.all([
          import('./browser-runtime/window-omnibox'), import('./features/navigation/omnibar-overlay'),
          import('./browser-runtime/window-find'),
          import('./browser-runtime/window-omnibox-favicons'),
        ])
        let emptySource: WebContents | undefined
        let emptyPartition: string | undefined
        const contentsFor = (id: number) => {
          const tab = nativeWindow.getBrowserTab(id) as { webContents?: WebContents } | null
          if (!tab?.webContents || tab.webContents.isDestroyed()) throw Error('Native omnibox target is unavailable')
          return tab.webContents
        }
        const find = createWindowFind(createdWindow, contentsFor,
          id => runtime.isAuthorized() && runtime.session.getSnapshot().model.activeTabId === id,
          changed => runtime.session.subscribe(changed))
        const favicons = new WindowOmniboxFavicons(() => {
          const profile = currentProfile()
          return { key: JSON.stringify([profile.id, profile.partition, profile.offTheRecord]), authorized: runtime.captureAuthorization() }
        }, value => runtime.session.getSnapshot().model.states.find(tab => tab.url === value)?.favicons?.[0])
        let observedSiteTabs = new Set<number>()
        const observeSites = () => {
          if (createdWindow.isDestroyed() || !runtime.isAuthorized() || currentProfile().offTheRecord) return
          const ids = runtime.session.getSnapshot().model.ids
          const next = new Set<number>()
          for (const id of ids) {
            if (observedSiteTabs.has(id)) { next.add(id); continue }
            const page = nativeWindow.getBrowserTab(id)?.webContents as WebContents | undefined
            if (!page || page.isDestroyed()) continue
            watchSearchSite(page)
            next.add(id)
          }
          observedSiteTabs = next
        }
        observeSites()
        const stopObservingSites = runtime.session.subscribe(observeSites)
        const presenter = mainOmnibarPresenter(createdWindow)
        const service = createWindowOmnibox({
          ...presenter,
          show: (...args) => {
            // A newer chrome-input intent supersedes an earlier selection's
            // pending viewport handoff, even when the selected tab is unchanged.
            if (process.platform === 'darwin') requestNativeBrowserShellSelectionFocus(createdWindow, null, () => false, () => {})
            return presenter.show(...args)
          },
          read: () => runtime.session.getSnapshot().model,
          readForCommand: () => (nativeWindow as import('./browser-runtime/electron-window-driver').NativeSessionWindow).getBrowserTabModelSnapshot(),
          siteIconDirectory: resolveBrowserShellAssetPath('settings/search-sites'),
          siteSearch: () => {
            const profile = currentProfile()
            return siteSearchStore(profile.offTheRecord ? null : session.fromPartition(profile.partition).storagePath)
          },
          profile: currentProfile, authorize: () => runtime.captureAuthorization(),
          observe: changed => runtime.session.subscribe(changed),
          execute: command => runtime.session.execute(command),
          source: tabId => {
            let contents: WebContents
            if (tabId !== null) contents = contentsFor(tabId)
            else {
              const partition = currentProfile().partition
              if (!partition) throw Error('Autocomplete requires a browsing profile')
              if (!emptySource || emptySource.isDestroyed() || partition !== emptyPartition) {
                if (emptySource && !emptySource.isDestroyed()) emptySource.close()
                emptySource = (webContentsModule as typeof webContentsModule & {
                  create(options: { session: Electron.Session }): WebContents
                }).create({ session: session.fromPartition(partition) })
                emptyPartition = partition
              }
              contents = emptySource
            }
            return { id: contents.id, get isDestroyed() { return contents.isDestroyed() },
              omnibox: (contents as WebContents & { omnibox: import('@shared/navigation/omnibox/chromium-session-service').OmniboxContentSource['omnibox'] }).omnibox }
          },
          focus: id => { if (!nativeWindow.focusBrowserTabViewport(id)) throw Error('Native focus target is unavailable') },
          find: (id, query) => find.show(id, query),
          favicons,
          report: error => console.error('[main-omnibox]', error),
          actions: {
            settings: () => ({ configuration: getRadiusConfig().read().actions ?? {}, bindings: getBrowserKeybindingsSnapshot() }),
            observe: onKeybindingsChanged, listFiles: listBrowserShellWorkspaceFiles,
            presentedTabs: () => runtime.adapter?.presentedTabs ?? [],
            recentlyClosed: async () => {
              const profile = currentProfile(), authorized = runtime.captureAuthorization()
              if (!authorized() || profile.offTheRecord) return []
              const [{ listRecentlyClosedTabs }, { recentlyClosedSearchEntries }] = await Promise.all([
                import('./features/tabs/recently-closed-store'), import('@shared/navigation/omnibox/tab-search'),
              ])
              if (!authorized()) return []
              const snapshot = await listRecentlyClosedTabs(profile.id, { maxEntries: 14 })
              return authorized() ? recentlyClosedSearchEntries(snapshot) : []
            },
            mainCommands: ['app.open-settings', 'help.shortcuts', 'app.open-config', 'sidebar.toggle'],
            runMainCommand: (id, targetTabId) => runBrowserShortcut(id, { targetWindow: createdWindow, targetTabId, source: 'menu' }),
            profileCount: () => profileRegistry.listProfiles().length,
            spaceCount: () => spaceRegistry.project(spaceForWindow(createdWindow)?.id ?? null).length,
          },
        })
        return { execute: (command: string, argument?: unknown) => {
          // Native observers may still be queued after a just-committed close
          // or transfer. Publish that state before AppKit checks the target.
          runtime.session.synchronize()
          if (command === 'perform-action') return service.performAction(argument)
          return service.execute(command, argument)
        },
          dispose: () => { stopObservingSites(); service.dispose(); find.dispose(); if (emptySource && !emptySource.isDestroyed()) emptySource.close() } }
      } },
      { descriptor: { id: 'tabs', title: 'Tabs', commands: [{ id: 'clear', title: 'Clear unpinned tabs' }] },
        load: async () => {
          const { NativeClearTabsService, requireNativeClearTabsWindow } = await import('./features/tabs/native-clear-tabs-service')
          return new NativeClearTabsService(requireNativeClearTabsWindow(createdWindow), command => runtime.session.execute(command))
        } },
      { descriptor: { id: 'splits', title: 'Split panes', commands: [
        { id: 'show', title: 'Split with tab' }, { id: 'split', title: 'Split existing tabs' }, { id: 'drop', title: 'Drop split pane' },
        { id: 'open', title: 'New split pane' }, { id: 'open-url', title: 'Open URL in split' }, { id: 'move', title: 'Move split pane' },
        { id: 'focus-adjacent', title: 'Focus adjacent split pane' },
        { id: 'open-picker', title: 'Choose new split pane' },
        { id: 'separate', title: 'Separate split pane' },
      ] }, load: async () => {
        await loadWindowNewtabServices()
        const [{ WindowSplitService }, { mainSplitWithTabPresenter }, { windowSplitUrlCreator }] = await Promise.all([
          import('./browser-runtime/window-splits'), import('./features/tabs/split-with-tab'), import('./browser-runtime/window-split-url'),
        ])
        const splitWindow = nativeWindow as import('./browser-runtime/electron-window-driver').NativeSessionWindow
        return new WindowSplitService({ ...mainSplitWithTabPresenter(createdWindow),
          openUrl: windowSplitUrlCreator(splitWindow, { newTabOptions, confirmBeforeUnload, requestFocus: requestWindowSelectionFocus },
            () => currentProfile().id, scope => newtabPresentationSeedForWindow(createdWindow, scope)),
          read: () => splitWindow.getBrowserTabModelSnapshot(),
          authorize: () => runtime.captureAuthorization(),
          observe: changed => runtime.session.subscribe(changed),
          execute: command => runtime.session.execute(command),
        })
      } },
      { descriptor: { id: 'tear-out', title: 'Native tab dragging', commands: [{ id: 'intent', title: 'Drag native tab' }] },
        load: async () => {
          const [{ WindowTearOutService }, { getMainTabTearOutPreviewPort }] = await Promise.all([
            import('./browser-runtime/window-tear-out'), import('./features/tabs/tab-tearout'),
          ])
          return new WindowTearOutService({
            read: () => (nativeWindow as import('./browser-runtime/electron-window-driver').NativeSessionWindow).getBrowserTabModelSnapshot(),
            authorize: () => runtime.captureAuthorization(), preview: getMainTabTearOutPreviewPort(createdWindow),
          })
        } },
      { descriptor: { id: 'transfers', title: 'Window transfers', commands: [
        { id: 'transfer', title: 'Move tabs to another window' }, { id: 'receive', title: 'Receive native tabs' },
      ] }, load: async () => {
        const { WindowTransferService } = await import('./browser-runtime/window-transfers')
        const owner = (window: BrowserWindow): import('./browser-runtime/window-transfers').WindowTransferOwner | null => {
          const activeRuntime = browserWindowRuntimes.get(window.id)
          if (!activeRuntime || window.isDestroyed()) return null
          const native = requireNativeTransferWindow(window)
          return { id: window.id, profileId: () => profileWindowManager.getWindowProfileId(window.id) ?? '',
            read: () => native.getBrowserTabModelSnapshot(), authorize: () => activeRuntime.captureAuthorization(),
            transfer: command => native.transferBrowserTabs(command) }
        }
        const source = owner(createdWindow)
        if (!source) throw Error('The native transfer source is unavailable')
        return new WindowTransferService({ source,
          target: id => { const window = BrowserWindow.fromId(id); return window ? owner(window) : null },
          excludedTabIds: () => new Set(nativeAgentTabOwnership.ownedTabIds()),
        })
      } },
      { descriptor: { id: 'tab-creation', title: 'Tab creation', commands: [{ id: 'open', title: 'Open tab' }] }, load: async () => {
        await loadWindowNewtabServices()
        const { WindowTabCreationService } = await import('./browser-runtime/window-tab-creation')
        return new WindowTabCreationService({ window: nativeWindow, policy: { newTabOptions, confirmBeforeUnload },
          authorize: () => runtime.captureAuthorization(), profileId: () => currentProfile().id,
          seed: scope => newtabPresentationSeedForWindow(createdWindow, scope),
          promoteWarm: url => {
            const service = nativeWindowNewtabServices.get(createdWindow.id)
            if (!service) return null
            const target = resolveInternalPageAlias(withProfileNewtabOverride(currentProfile())?.newtabOverride?.url ?? NEWTAB_URL)
            if (stripNewtabPresentationSeedFromUrl(resolveInternalPageAlias(url)) !== stripNewtabPresentationSeedFromUrl(target)) return null
            return service.surface.promoteTab({ highlighted: true })
          },
          workspace: async request => (await import('./browser-runtime/window-workspace-policy')).resolveWindowWorkspace(request),
          focus: async (tabId, mode) => {
            if (mode === 'address') {
              const openAddress = () => runtime.session.execute({ type: 'capability', capability: 'omnibox', command: 'focus-address',
                argument: { tabId, requireActive: true } })
              if (process.platform === 'darwin') {
                // Creation can be committed while its seeded chat document is
                // still preparing the first frame. AppKit's toolbar must own
                // that tab before its revision-fenced editor can open. Reuse
                // the native input handoff so newer input cancels this request.
                runtime.session.synchronize()
                requestNativeBrowserShellSelectionFocus(createdWindow, tabId, runtime.captureAuthorization(), () => {
                  void openAddress().catch(error => console.error('[main-tab-creation] Address handoff failed', error))
                })
              } else await openAddress()
            }
            else await runtime.session.execute({ type: 'select', target: { kind: 'tab', tabId },
              focus: mode === 'page' ? 'content' : mode === 'preserve' ? 'preserve' : 'default' })
          },
          report: error => console.error('[main-tab-creation] Focus handoff failed after creation', error),
        })
      } },
      { descriptor: { id: 'tab-metadata', title: 'Tab annotations', commands: [
        { id: 'set-title', title: 'Set tab title' }, { id: 'sync-context', title: 'Update tab context' },
      ] }, load: async () => {
        const { WindowTabMetadataService } = await import('./browser-runtime/window-tab-metadata')
        const window = nativeWindow as import('./browser-runtime/electron-window-driver').NativeSessionWindow
        return new WindowTabMetadataService({ read: () => window.getBrowserTabModelSnapshot(),
          authorize: () => runtime.captureAuthorization(), profileId: () => currentProfile().id,
          transaction: plan => window.applyBrowserTabModelTransaction(plan) })
      } },
      { descriptor: { id: 'group-creation', title: 'Grouped tabs', commands: [
        { id: 'open', title: 'Open tab in group' },
      ] }, load: async () => {
        await loadWindowNewtabServices()
        const [{ WindowGroupCreationService }, { nativeGroupProject }, { workspaceTabExtras }] = await Promise.all([
          import('./browser-runtime/window-group-creation'), import('./browser-runtime/tab-creation-policy'),
          import('@shared/tabs/workspace-tab-descriptor'),
        ])
        return new WindowGroupCreationService({
          promoteWarm: commit => nativeWindowNewtabServices.get(createdWindow.id)?.surface.promoteTabWith(commit) ?? null,
          window: nativeWindow, policy: { newTabOptions, confirmBeforeUnload },
          authorize: () => runtime.captureAuthorization(), profileId: () => currentProfile().id,
          seed: scope => newtabPresentationSeedForWindow(createdWindow, scope),
          excludedTabIds: () => new Set(nativeAgentTabOwnership.ownedTabIds()),
          workspace: (group, model) => {
            const scope = nativeGroupProject(model, group)
            if (group.workspaceKind !== 'worktree') return scope
            if (!scope) throw Error('The native worktree group has no canonical workspace')
            return import('./features/worktrees/worktree-service').then(({ listRadiusWorktrees }) => {
              const records = listRadiusWorktrees().worktrees.filter(record => record.rootPath === scope.projectPath)
              if (records.length !== 1) throw Error('The native worktree group has no unique durable workspace')
              return workspaceTabExtras(records[0])
            })
          },
          // Creation already selected the exact native tab. Request its input
          // handoff without another selection command/session publication.
          focus: async tabId => { requestWindowSelectionFocus(tabId, 'default') },
          report: error => console.error('[main-group-creation] Focus handoff failed after creation', error),
        })
      } },
      { descriptor: { id: 'workspace-detachment', title: 'Detach workspace', commands: [{ id: 'detach', title: 'Detach workspace' }] }, load: async () => {
        const { WindowWorkspaceDetachmentService } = await import('./browser-runtime/window-workspace-detachment')
        const workspaceWindow = nativeWindow as import('./browser-runtime/electron-window-driver').NativeSessionWindow
        return new WindowWorkspaceDetachmentService({
          read: () => workspaceWindow.getBrowserTabModelSnapshot(), authorize: () => runtime.captureAuthorization(),
          profileId: () => currentProfile().id, excludedTabIds: () => new Set(nativeAgentTabOwnership.ownedTabIds()),
          transaction: plan => workspaceWindow.applyBrowserTabModelTransaction(plan),
        })
      } },
      { descriptor: { id: 'workspace-creation', title: 'Open workspace', commands: [{ id: 'open', title: 'Open workspace' }] }, load: async () => {
        await loadWindowNewtabServices()
        const [{ WindowWorkspaceCreationService }, { resolveWindowWorkspace }, recent] = await Promise.all([
          import('./browser-runtime/window-workspace-creation'), import('./browser-runtime/window-workspace-policy'),
          import('./features/workspaces/recent-workspaces-service'),
        ])
        return new WindowWorkspaceCreationService({
          window: nativeWindow, policy: { newTabOptions, confirmBeforeUnload },
          authorize: () => runtime.captureAuthorization(), profileId: () => currentProfile().id,
          seed: scope => newtabPresentationSeedForWindow(createdWindow, scope),
          excludedTabIds: () => new Set(nativeAgentTabOwnership.ownedTabIds()),
          workspace: resolveWindowWorkspace,
          focus: async tabId => { await runtime.session.execute({ type: 'select', target: { kind: 'tab', tabId } }) },
          record: workspace => { recent.recordRecentWorkspaceOpen({ path: workspace.rootPath, name: workspace.label,
            kind: workspace.kind, workspaceId: workspace.workspaceId, sourceProjectPath: workspace.sourceProjectPath }) },
        })
      } },
      { descriptor: { id: 'worktree-creation', title: 'Create worktree', commands: [{ id: 'create', title: 'Create worktree' }] }, load: async () => {
        const [{ WindowWorktreeCreationService }, { WindowWorktreeLifecycle }, { createWindowWorktree },
          worktrees, { resolveWindowWorkspace }, { browserShellWorktreeSetupService }] = await Promise.all([
          import('./browser-runtime/window-worktree-creation'), import('./browser-runtime/window-worktree-lifecycle'),
          import('./features/worktrees/worktree-ipc'), import('./features/worktrees/worktree-service'),
          import('./browser-runtime/window-workspace-policy'), import('./features/worktrees/worktree-setup-service'),
        ])
        const window = nativeWindow as import('./browser-runtime/electron-window-driver').NativeSessionWindow
        const lifecycle = new WindowWorktreeLifecycle({
          read: () => window.getBrowserTabModelSnapshot(), excludedTabIds: () => new Set(nativeAgentTabOwnership.ownedTabIds()),
          transaction: plan => window.applyBrowserTabModelTransaction(plan),
        })
        return new WindowWorktreeCreationService({
          read: () => window.getBrowserTabModelSnapshot(), authorize: () => runtime.captureAuthorization(),
          profileId: () => currentProfile().id, lifecycle,
          resolveSource: async rootPath => {
            const workspace = await resolveWindowWorkspace({ rootPath, label: '' })
            if (workspace.worktreeStatus === 'deleting') throw Error('The source workspace is being deleted')
            return { rootPath: workspace.rootPath, label: workspace.label }
          },
          list: () => worktrees.listRadiusWorktrees().worktrees,
          create: (request, prompt, authorized, prepared) => createWindowWorktree(createdWindow, request, prompt, authorized, prepared,
            { openUrlInTab: sendOpenUrlInTab }),
          open: async (command, argument) => await runtime.session.execute({ type: 'capability', capability: 'workspace-creation',
            command, argument }) as Awaited<ReturnType<import('./browser-runtime/window-workspace-creation').WindowWorkspaceCreationService['execute']>>,
          close: async owner => {
            const target = lifecycle.target(owner)
            if (target?.group.nativeGroupId) await runtime.session.execute({ type: 'close-group', groupId: target.group.nativeGroupId })
          },
          setup: async request => {
            const { encodeWindowId } = await import('@sandbox-technologies/radius-cli/protocol')
            const { getWorktreeCreationDebugScenario } = await import('./features/worktrees/worktree-debug-state')
            return browserShellWorktreeSetupService.run({ ...request,
              debugForceFailure: !app.isPackaged && getWorktreeCreationDebugScenario() === 'fail-setup',
              automationContext: { ...request.automationContext, windowId: encodeWindowId(createdWindow.id) } })
          },
        })
      } },
      { descriptor: { id: 'workspace-attachment', title: 'Workspace tabs', commands: [{ id: 'attach', title: 'Attach workspace' }] }, load: async () => {
        const [{ WindowWorkspaceAttachmentService }, { resolveWindowWorkspace }, recent] = await Promise.all([
          import('./browser-runtime/window-workspace-attachment'), import('./browser-runtime/window-workspace-policy'),
          import('./features/workspaces/recent-workspaces-service'),
        ])
        const workspaceWindow = nativeWindow as import('./browser-runtime/electron-window-driver').NativeSessionWindow
        return new WindowWorkspaceAttachmentService({
          read: () => workspaceWindow.getBrowserTabModelSnapshot(), authorize: () => runtime.captureAuthorization(),
          profileId: () => currentProfile().id, excludedTabIds: () => new Set(nativeAgentTabOwnership.ownedTabIds()),
          workspace: resolveWindowWorkspace,
          transaction: plan => workspaceWindow.applyBrowserTabModelTransaction(plan),
          record: workspace => { recent.recordRecentWorkspaceOpen({ path: workspace.rootPath, name: workspace.label,
            kind: workspace.kind, workspaceId: workspace.workspaceId, sourceProjectPath: workspace.sourceProjectPath }) },
        })
      } },
      { descriptor: { id: 'tab-moves', title: 'Tab placement', commands: [
        { id: 'move', title: 'Move tab collections' }, { id: 'move-group', title: 'Move group' },
      ] }, load: async () => {
        const { WindowTabMoveService } = await import('./browser-runtime/window-tab-moves')
        const moveWindow = nativeWindow as import('./browser-runtime/electron-window-driver').NativeSessionWindow
        return new WindowTabMoveService({
          read: () => moveWindow.getBrowserTabModelSnapshot(), authorize: () => runtime.isAuthorized(),
          excludedTabIds: () => new Set(nativeAgentTabOwnership.ownedTabIds()),
          transaction: plan => moveWindow.applyBrowserTabModelTransaction(plan),
        })
      } },
      { descriptor: { id: 'tab-groups', title: 'Tab groups', commands: [
        { id: 'create', title: 'Create group' }, { id: 'rename', title: 'Rename group' },
        { id: 'ungroup', title: 'Ungroup tabs' }, { id: 'set-pinned', title: 'Pin group' },
        { id: 'ungroup-tab', title: 'Remove tab collection from group' },
        { id: 'join', title: 'Move tab collection into group' },
        { id: 'pin-tab', title: 'Pin or place a tab collection' },
      ] }, load: async () => {
        const { WindowGroupService } = await import('./browser-runtime/window-groups')
        const [{ WindowGroupTitles }, { nativeGroupTitleGenerator }] = await Promise.all([
          import('./browser-runtime/window-group-titles'), import('./browser-runtime/window-group-title-generation'),
        ])
        const groupWindow = nativeWindow as import('./browser-runtime/electron-window-driver').NativeSessionWindow
        const titles = new WindowGroupTitles({
          read: () => runtime.session.getSnapshot().model,
          readFresh: () => runtime.session.synchronize().model,
          subscribe: listener => runtime.session.subscribe(() => listener()),
          authorize: () => runtime.captureAuthorization(),
          privateWindow: () => currentProfile().offTheRecord === true,
          excludedTabIds: () => new Set(nativeAgentTabOwnership.ownedTabIds()),
          transaction: plan => groupWindow.applyBrowserTabModelTransaction(plan),
          generate: nativeGroupTitleGenerator(createdWindow, () => runtime.captureAuthorization()),
          progress: (id, loading, generation) => {
            groupNameProgress.set(id, { loading, generation })
            queueMicrotask(() => { if (!createdWindow.isDestroyed()) runtime.refreshPresentation() })
          },
        })
        return new WindowGroupService({
          titles,
          read: () => groupWindow.getBrowserTabModelSnapshot(),
          authorize: () => runtime.captureAuthorization(),
          excludedTabIds: () => new Set(nativeAgentTabOwnership.ownedTabIds()),
          transaction: plan => groupWindow.applyBrowserTabModelTransaction(plan),
          ungroup: id => groupWindow.deleteBrowserTabGroup?.(id) === true,
          renameWorktree: async (group, name, authorized) => {
            const [{ renameRadiusWorktree }, { nativeGroupProject, nativeProductGroups }] = await Promise.all([
              import('./features/worktrees/worktree-service'), import('./browser-runtime/tab-creation-policy'),
            ])
            if (!authorized()) throw Error('Worktree rename is no longer authorized')
            const currentModel = groupWindow.getBrowserTabModelSnapshot()
            const current = nativeProductGroups(currentModel).find(item => item.nativeGroupId === group.nativeGroupId)
            if (!current || current.id !== group.id || current.projectId !== group.projectId || current.workspaceKind !== 'worktree') {
              throw Error('The original worktree group changed')
            }
            const owned = new Set(nativeAgentTabOwnership.ownedTabIds())
            if (current.tabIds.some(id => owned.has(id))) throw Error('The worktree group became agent-owned')
            const project = nativeGroupProject(currentModel, current)
            if (!project) throw Error('The native worktree group has no canonical workspace identity')
            const response = renameRadiusWorktree({ rootPath: project.projectPath, label: name })
            if (!response.success) throw Error(response.error)
            return response.workspace
          },
        })
      } }],
    closeTab: async (tabId, authorized, recordRecentlyClosed) => (await loadUndo()).close(tabId, authorized, recordRecentlyClosed),
    closeTabs: async (tabIds, authorized, expectedRevision, expectedModelRevision, expectedLayoutRevision, expectedGroupMetadata, closeGroupId) => (await loadUndo()).closeTabs(tabIds, authorized, expectedRevision, expectedModelRevision, expectedLayoutRevision, expectedGroupMetadata, closeGroupId),
    authorize: async () => {
      const session = await getWorkOSAuthSession({ rejectIfUnavailable: true })
      return session.authenticated === true || session.authDisabled === true
    },
    presentation: () => {
      const profile = currentProfile()
      return { shellId: `browser-window:${createdWindow.id}`, profileName: profile.name,
        groupNameProgress,
        accentColor: resolveProfileColor(profile).hex,
        dark: profile.offTheRecord === true || nativeTheme.shouldUseDarkColors,
        privateWindow: profile.offTheRecord === true, pagePopup: chromeStyle === 'page-popup' }
    },
    newTabOptions,
    confirmBeforeUnload,
    ready: () => {
      if (process.platform === 'darwin') nativeReady()
      // Prewarming is an explicit opt-in. Without it, even the model catalog
      // waits for a creation capability instead of loading at native startup.
      if (!isWarmNewtabSurfaceDisabled()) setImmediate(() => {
        void loadWindowNewtabServices().catch(error => console.error('[warm-newtab] Deferred window service failed', error))
      })
      setImmediate(() => { if (!appQuitRequested) browserSync.start() })
      setImmediate(() => { if (!appQuitRequested) void warmCloudVmRuntime() })
      setImmediate(() => { if (!appQuitRequested) startAmikaAccess() })
      if (!historyImportsStarted) {
        historyImportsStarted = true
        setImmediate(() => {
          if (appQuitRequested) return
          void import('./features/settings/import-data/history-runtime').then(module => {
            if (!appQuitRequested) module.startHistoryImports()
          }).catch(error => console.error('[imports] Deferred history startup failed', error))
        })
      }
      if (!chatMenuStarted) {
        chatMenuStarted = true
        // Window/session readiness does not await menu hydration. A single
        // worker owns the database/schema work, off the browser's UI thread.
        setImmediate(() => { void recentChatMenu.refresh() })
      }
    },
  })
  browserWindowRuntimes.set(createdWindow.id, runtime)
  onWindowClosed(createdWindow, () => { void undo?.then(service => service.dispose(), () => {}) })
  const agents = new NativeAgentTabsService({
    read: () => (nativeWindow as import('./browser-runtime/electron-window-driver').NativeSessionWindow).getBrowserTabModelSnapshot(), execute: command => runtime.session.execute(command),
    transaction: plan => nativeWindow.applyBrowserTabModelTransaction(plan),
  }, nativeAgentTabOwnership)
  registerNativeAgentTabsWindow(nativeWindow, agents)
  registerNativePopupWindowRouting(nativeWindow, request => runtime.isAuthorized()
    ? openPagePopupWindow(createdWindow, request, true)
    : { opened: false, error: 'window-session-not-authorized' })
  registerNativePictureInPictureRouting(nativeWindow, tabId => {
    const space = spaceForWindow(createdWindow), authorized = runtime.captureAuthorization()
    if (!space || !authorized() || nativeAgentTabOwnership.get(tabId)) return null
    const isCurrent = () => authorized() && !createdWindow.isDestroyed()
      && !appQuitRequested && !profileSpaceIsClosing(createdWindow)
      && spaceForWindow(createdWindow)?.id === space.id
      && !deletingSpaceIds.has(space.id) && !nativeAgentTabOwnership.get(tabId)
    return {
      isCurrent,
      observeInvalidation: changed => {
        const offSession = runtime.session.subscribe(changed)
        const offAuthorization = runtime.subscribeAuthorization(changed)
        return () => { offSession(); offAuthorization() }
      },
      reveal: async (signal, current) => {
        if (!current()) return
        await selectBrowserSpace(activeProfileSpaceWindow(createdWindow), space.id, signal)
        if (!current() || activeProfileSpaceWindow(createdWindow) !== createdWindow) return
        await runtime.session.execute({ type: 'select', target: { kind: 'tab', tabId } })
        if (current() && activeProfileSpaceWindow(createdWindow) === createdWindow
          && nativeWindow.getBrowserTabModelSnapshot().activeTabId === tabId) {
          showWindowRespectingActivationMode(profileSpaceHost(createdWindow))
        }
      },
    }
  })
  const releaseAgents = agentTabsController.registerWindow(createdWindow.webContents, agents,
    () => !createdWindow.isDestroyed() && isBrowserWindowHostDocument(createdWindow.webContents.getURL()))
  onWindowClosed(createdWindow, releaseAgents)
  if (profileIdShouldPersistBrowserState(profileId) && chromeStyle !== 'page-popup') startNativeWindowPersistence(createdWindow, profileId)
  onWindowClosed(createdWindow, () => browserWindowRuntimes.delete(createdWindow.id))
}

function createManagedWindow(options: CreateManagedWindowOptions = {}): BrowserWindow {
  let retainSessionOnClose = () => false
  const profileId = resolveProfileId(options.profileId)
  const profile = profileRegistry.getProfile(profileId)
  startupDebug('main:create-managed-window:start', {
    profileId,
    requestedProfileId: options.profileId ?? null,
    hasProfile: Boolean(profile),
    show: options.show ?? true,
    hasBounds: Boolean(options.bounds),
    hasBrowserTabSessionWindow: Boolean(options.browserTabSessionWindow),
    tabSessionWindowId: options.tabSessionWindowId ?? null,
  })
  return createBrowserWindow({
    bounds: options.bounds,
    browserTabSessionWindow: options.browserTabSessionWindow,
    restoreContentPolicy: options.restoreContentPolicy,
    chromeStyle: options.chromeStyle,
    partition: profile?.partition,
    profileId,
    show: options.show,
    beforeShow: options.prewarmSpace ? undefined : window => profileSpaces.prepareAllSpaces(window),
    presentationWindow: profileSpaceHost,
    tabSessionWindowId: options.tabSessionWindowId,
    beforeLoad: (createdWindow, nativeReady) => {
      retainSessionOnClose = observeWindowSessionRetention(createdWindow,
        () => appQuitRequested || updateRestartWindowCloseGuarded)
      installBrowserShellWindowOpenRouting(createdWindow, profileId)
      installProfileSurfaceCloseHandler(createdWindow,
        () => !appQuitRequested && !updateRestartWindowCloseGuarded,
        () => appQuitRequested || updateRestartWindowCloseGuarded,
        error => console.error('[spaces] Close failed', error))
      installBackingWindowExposureGuard(createdWindow,
        exposure => {
          console.warn('[spaces] Hid a Space window that was shown while its host presents it', exposure)
          reportSpaceWindowAnomaly('backing-window-exposed', exposure)
        },
        error => console.error('[spaces] Could not hide an exposed Space window', error))
      // The fork refused to order this leased window onscreen; its native stack names the caller.
      createdWindow.on('presentation-backing-order-refused', refusal => {
        let hostWindowId: number | undefined
        try {
          const host = profileSpaceHost(createdWindow)
          if (host !== createdWindow && !host.isDestroyed()) hostWindowId = host.id
        } catch { /* The window ids are enough without the host. */ }
        reportBackingOrderRefused({ windowId: createdWindow.id, hostWindowId }, refusal)
      })
      options.beforeLoad?.(createdWindow)
      startBrowserWindowRuntime(createdWindow, profileId, options.chromeStyle ?? 'browser', nativeReady)
    },
    onClosed: (windowId, details) => {
      const presentation = forgetProfileSpacePresentation(windowId)
      const closedProfileId = profileWindowManager.getWindowProfileId(windowId) ?? profileId
      const speculative = speculativeSpaceWindows.delete(windowId)
      unpersistedSpaceWindows.delete(windowId)
      const retainingForProfileChange = changingSpaceProfileIds.has(spaceIdsByWindow.get(windowId) ?? '')
      if (!retainingForProfileChange && (!speculative || presentation?.closing) && !appQuitRequested && !updateRestartWindowCloseGuarded && !retainSessionOnClose() && details.tabSessionWindowId) {
        const spaceId = spaceIdsByWindow.get(windowId)
        if (spaceId) getSpaceSessionRouter().forget({ profileId: closedProfileId, spaceId, sessionId: details.tabSessionWindowId })
        const closedWindow = removeTabSessionWindow(closedProfileId, details.tabSessionWindowId)
        if (closedWindow && (!spaceId || !deletingSpaceIds.has(spaceId))) {
          void recordRecentlyClosedWindow(closedProfileId, { window: closedWindow })
            .catch(error => console.error('[native-undo] failed to persist closed window', error))
        }
      }
      cleanupTabTearOutState(windowId)
      cleanupTabSwitcherSessionsForWindow(windowId)
      closeNativeBrowserSurfaceForWindow(windowId, 'window-cleanup')
      profileWindowManager.unregisterWindow(windowId)
      spaceIdsByWindow.delete(windowId)
      spaceCreationRequests.delete(windowId)
      for (const key of createdSpaceDrafts.keys()) if (key.startsWith(`${windowId}:`)) createdSpaceDrafts.delete(key)
      profileSpaces.forget(windowId, { activeWindow: presentation?.active, dissolve: presentation?.hostClosed,
        persistSelection: !presentation?.closing })
      refreshApplicationMenu()
    },
  })
}

/** Ordinary and restored browser surfaces have the same independent lifetime
 * as the NUX host. Retiring a Space must never destroy its physical window. */
function ensureBrowserPresentationSurface(window: BrowserWindow): void {
  if (!stableProfileWindowEnabled || getWindowContext(window).mode !== 'browser'
    || profileSpaceHost(window) !== window) return
  const host = createPresentationWindow(window.getNormalBounds())
  try {
    createProfileSpaceSurface(host, window)
  } catch (error) {
    host.destroy()
    window.destroy()
    throw error
  }
  installProfileSurfaceCloseHandler(host,
    () => !appQuitRequested && !updateRestartWindowCloseGuarded,
    () => appQuitRequested || updateRestartWindowCloseGuarded,
    error => console.error('[spaces] Presentation close failed', error))
  externalLinkWindowHistory.observe(host)
  host.on('focus', () => profileSpaces.schedulePrewarm(activeProfileSpaceWindow(host)))
  host.once('closed', () => { forgetProfileSpacePresentation(host.id) })
}

function createAndRegisterManagedWindow(options: CreateManagedWindowOptions = {}): BrowserWindow {
  const profileId = resolveProfileId(options.profileId)
  if (deletingProfileId === profileId) throw new Error('This Profile is being deleted. Try again when it finishes.')
  const focused = BrowserWindow.getFocusedWindow()
  const currentSpace = focused ? spaceForWindow(activeProfileSpaceWindow(focused)) : null
  const space = options.spaceId ? spaceRegistry.get(options.spaceId)
    : options.tabSessionWindowId ? spaceRegistry.spaceForSession(profileId, options.tabSessionWindowId)
    : currentSpace?.profileId === profileId ? currentSpace : spaceRegistry.list().find(candidate => candidate.profileId === profileId)
  if (!space || space.profileId !== profileId) throw new Error('Invalid Profile for this Space.')
  const tabSessionWindowId = options.tabSessionWindowId ?? spaceRegistry.newWindowSessionId(space.id)
  options = { ...options, spaceId: space.id, tabSessionWindowId }
  getSpaceSessionRouter().remember({ profileId, spaceId: space.id, sessionId: tabSessionWindowId }, {
    durable: !options.prewarmSpace || Boolean(options.browserTabSessionWindow?.tabs.length || options.browserTabSessionWindow?.groups.length),
  })
  let registered = false
  const trackPreparedWindow = (window: BrowserWindow) => {
    if (!options.prewarmSpace) return
    speculativeSpaceWindows.add(window.id)
    if (!options.browserTabSessionWindow) unpersistedSpaceWindows.add(window.id)
  }
  startupDebug('main:create-and-register-window:start', {
    profileId,
    requestedProfileId: options.profileId ?? null,
    show: options.show ?? true,
    hasBrowserTabSessionWindow: Boolean(options.browserTabSessionWindow),
    tabSessionWindowId: options.tabSessionWindowId ?? null,
  })
  const window = createManagedWindow({
    ...options,
    profileId,
    beforeLoad: (createdWindow) => {
      trackPreparedWindow(createdWindow)
      options.beforeLoad?.(createdWindow)
      profileWindowManager.registerWindow(profileId, createdWindow)
      spaceIdsByWindow.set(createdWindow.id, space.id)
      ensureBrowserPresentationSurface(createdWindow)
      if (!options.prewarmSpace) profileRegistry.markOpened(profileId)
      registered = true
      startupDebug('main:create-and-register-window:registered-before-load', {
        profileId,
        windowId: createdWindow.id,
      })
    },
  })
  if (!registered) {
    profileWindowManager.registerWindow(profileId, window)
    spaceIdsByWindow.set(window.id, space.id)
    trackPreparedWindow(window)
    if (!options.prewarmSpace) profileRegistry.markOpened(profileId)
    startupDebug('main:create-and-register-window:registered-after-create', {
      profileId,
      windowId: window.id,
    })
  }
  refreshApplicationMenu()
  startupDebug('main:create-and-register-window:end', {
    profileId,
    windowId: window.id,
    registered,
    isVisible: window.isVisible(),
    currentUrl: window.webContents.getURL(),
  })
  // Observe real focus, not construction: hidden prewarming must not replace
  // the external-link destination. Resolve the host's selected Space on use.
  externalLinkWindowHistory.observe(window)
  window.on('focus', () => {
    if (stableProfileWindowEnabled) {
      profileSpaces.schedulePrewarm(activeProfileSpaceWindow(window))
      return
    }
    for (const sibling of profileSpaces.activate(window)) sibling.hide()
    profileSpaces.schedulePrewarm(window)
  })
  if (!options.prewarmSpace) {
    void profileSpaces.prepareSurface(window).catch(error => {
      // A page still on the sign-in or first-run screen has no browser shell
      // to prepare yet. pageReadinessChanged prepares it when it attaches.
      if (error instanceof ProfileSpaceReadinessDeferredError) return
      // Not a tab-session failure: the Space lifecycle operation already reports
      // this rejection with its stage and attach reason (failed), or logs it
      // (cancelled). Reporting it here too duplicated it under the wrong component.
      console.error('[spaces] Could not initialize the browser surface', error)
    })
  }
  return window
}

function registerExtensionWindowCreateHandlers(): void {
  for (const profile of profileRegistry.listProfiles()) {
    const extensions = session.fromPartition(profile.partition).extensions as ExtensionWindowCreateApi | undefined
    if (!profileAllowsExtensionAccess(profile)) {
      extensions?.setWindowCreateHandler?.(null)
      continue
    }
    const decoratedProfile = withProfileNewtabOverride(profile)
    const defaultUrl = decoratedProfile?.newtabOverride?.url ?? NEWTAB_URL
    extensions?.setWindowCreateHandler?.((request) => createWindowForExtensionRequest(profile.id, request ?? {}, {
      createWindow: createAndRegisterManagedWindow,
      defaultUrl,
      getWindowsForProfile: (profileId) => profileWindowManager.getWindowsForProfile(profileId),
      transferTab: (window, adoption) => {
        const source = BrowserWindow.fromId(adoption.sourceWindowId), target = window as BrowserWindow
        const runtime = source && browserWindowRuntimes.get(source.id)
        if (!source || source.isDestroyed() || !runtime || target.isDestroyed()) throw Error('The extension transfer owner is unavailable')
        const authorized = runtime.captureAuthorization()
        // windows.create is a synchronous, source-profile-authorized operation.
        // The new empty destination has no UI authority yet; its own runtime
        // still performs the normal asynchronous auth gate before enabling UI.
        const owner = (value: BrowserWindow): WindowTransferOwner => {
          const native = requireNativeTransferWindow(value)
          return { id: value.id, profileId: () => profileWindowManager.getWindowProfileId(value.id) ?? '',
            read: () => native.getBrowserTabModelSnapshot(),
            authorize: () => () => authorized() && !source.isDestroyed() && !target.isDestroyed(),
            transfer: command => native.transferBrowserTabs(command) }
        }
        const from = owner(source), to = owner(target)
        if (to.read().ids.length !== 0) throw Error('The extension transfer destination must be empty')
        const service = new WindowTransferService({ source: from, target: id => id === to.id ? to : null,
          excludedTabIds: () => new Set(nativeAgentTabOwnership.ownedTabIds()) })
        try {
          service.commit('transfer', { targetWindowId: to.id, tabIds: [adoption.webContentsId], activeTabId: adoption.webContentsId,
            expectedRevision: from.read().revision, expectedTargetRevision: to.read().revision })
        } finally { service.dispose() }
      },
    }))
  }
}

function stringArrayFromUnknown(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((entry) => String(entry || '').trim()).filter(Boolean)
    : []
}

function findExtensionPermissionRequestWindow(profileId: string, request: ExtensionPermissionRequest): BrowserWindow | null {
  const requestWindowId = Number(request.windowId)
  if (Number.isFinite(requestWindowId) && requestWindowId > 0) {
    const requestWindow = BrowserWindow.fromId(requestWindowId)
    if (
      requestWindow &&
      !requestWindow.isDestroyed() &&
      profileWindowManager.getWindowProfileId(requestWindow.id) === profileId
    ) {
      return requestWindow
    }
  }

  const focusedWindow = BrowserWindow.getFocusedWindow()
  if (
    focusedWindow &&
    !focusedWindow.isDestroyed() &&
    profileWindowManager.getWindowProfileId(focusedWindow.id) === profileId
  ) {
    return focusedWindow
  }

  return profileWindowManager.getWindowForProfile(profileId) ?? null
}

async function confirmExtensionPermissionRequest(
  sourceWindow: BrowserWindow | null,
  request: ExtensionPermissionRequest,
): Promise<boolean> {
  if (!app.isPackaged) {
    const autoConfirm = process.env.BROWSER_SHELL_AUTO_CONFIRM_EXTENSION_PERMISSION?.trim()
    if (autoConfirm === '1') return true
    if (autoConfirm === '0') return false
  }

  const extensionName = String(request.extensionName || '').trim() || 'This extension'
  const appName = getBrowserDisplayName()
  const warnings = stringArrayFromUnknown(request.warnings)
  const permissions = stringArrayFromUnknown(request.permissions)
  const origins = stringArrayFromUnknown(request.origins)
  const requestedItems = [
    ...warnings,
    ...permissions.map((permission) => `Use ${permission}`),
    ...origins.map((origin) => `Read and change site data for ${origin}`),
  ].filter(Boolean)
  const detail = requestedItems.length > 0
    ? `${extensionName} wants to:\n${requestedItems.map((item) => `- ${item}`).join('\n')}`
    : `${extensionName} is requesting additional access.`

  // A Space can own the requesting tab while a different window presents it.
  const result = await dialog.showMessageBox(sourceWindow ? profileSpaceHost(sourceWindow) : undefined, {
    type: 'question',
    message: `Allow "${extensionName}" in ${appName}?`,
    detail,
    buttons: ['Allow', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  })
  return result.response === 0
}

function registerExtensionPermissionRequestHandlers(): void {
  for (const profile of profileRegistry.listProfiles()) {
    const extensions = session.fromPartition(profile.partition).extensions as ExtensionPermissionRequestApi | undefined
    if (!profileAllowsExtensionAccess(profile)) {
      extensions?.setPermissionRequestHandler?.(null)
      continue
    }
    extensions?.setPermissionRequestHandler?.((request, callback) => {
      const normalizedRequest = request ?? {}
      const sourceWindow = findExtensionPermissionRequestWindow(profile.id, normalizedRequest)
      confirmExtensionPermissionRequest(sourceWindow, normalizedRequest)
        .then((allowed) => callback(allowed === true))
        .catch(() => callback(false))
    })
  }
}

function getWindowContext(window: BrowserWindow | null): PwaWindowContext {
  if (!window || window.isDestroyed()) return { mode: 'browser' }
  return pwaWindowContexts.get(window.id) ?? { mode: 'browser' }
}

function shouldPersistWindowTabSession(window: BrowserWindow): boolean {
  return getWindowContext(window).mode !== 'page-popup'
}

function shouldSkipPreparedSpaceSnapshot(window: BrowserWindow, snapshot: BrowserShellTabSessionSnapshot): boolean {
  if (!unpersistedSpaceWindows.has(window.id)) return false
  // A prepared empty Space becomes durable on selection OR on a background
  // mutation (for example, dragging a tab/group into its native page).
  const profileId = profileWindowManager.getWindowProfileId(window.id)
  const profile = profileId ? profileRegistry.getProfile(profileId) : null
  return !preparedSpaceHasContent(snapshot, profile ? withProfileNewtabOverride(profile)?.newtabOverride?.url ?? undefined : undefined)
}

function applyTrafficLightPositionForWindowContext(
  window: BrowserWindow,
  tabLayout: ReturnType<typeof getNativeSettingsPreferences>['tabLayout'],
): void {
  const context = getWindowContext(window)
  if (context.mode === 'page-popup') {
    applyTrafficLightPositionForPagePopup(window)
    return
  }
  applyTrafficLightPositionForLayout(window, tabLayout)
}

function openProfileWindow(profileId: string): OpenProfileWindowResult {
  const profile = profileRegistry.getProfile(profileId)
  if (!profile) {
    throw new Error(`Unknown profile: ${profileId}`)
  }

  if (!spaceRegistry.list().some(space => space.profileId === profileId)) {
    throw new Error('This Profile has no Space. Choose it for a new or existing Space in Settings.')
  }

  const { window, created } = profileWindowManager.focusOrCreateProfileWindow(profileId, (nextProfileId) => {
    const nextProfile = profileRegistry.getProfile(nextProfileId) ?? profile
    const importedRestore = browserImportWindowRestore(
      nextProfile,
      readTabSessionWindows(nextProfileId),
    )
    return createAndRegisterManagedWindow({
      profileId: nextProfileId,
      ...(importedRestore ?? {}),
    })
  })
  const openedProfile = profileRegistry.markOpened(profileId) ?? profile
  refreshApplicationMenu()
  return {
    windowId: window.id,
    created,
    profile: openedProfile,
  }
}

function sendOpenUrlInTab(window: BrowserWindow, request: OpenUrlInTabRequest): void {
  if (window.isDestroyed()) return
  const runtime = browserWindowRuntimes.get(window.id)
  if (runtime) {
    void runtime.executeWhenReady({type:'open',url:resolveInternalPageAlias(request.url),active:request.active ?? true})
      .catch(error => console.error('[browser-shell] Native open URL failed', error))
    return
  }
  if (window.webContents.isLoading()) {
    window.webContents.once('did-finish-load', () => {
      if (window.isDestroyed()) return
      window.webContents.send(OPEN_URL_IN_TAB_EVENT, request)
    })
    return
  }
  window.webContents.send(OPEN_URL_IN_TAB_EVENT, request)
}

function sendOpenChatFromHistory(
  window: BrowserWindow,
  request: ChatConversationOpenFromHistoryRequest,
): void {
  if (window.isDestroyed()) return
  if (window.webContents.isLoading()) {
    window.webContents.once('did-finish-load', () => {
      if (window.isDestroyed()) return
      window.webContents.send(CHAT_CONVERSATION_OPEN_FROM_HISTORY_EVENT, request)
    })
    return
  }
  window.webContents.send(CHAT_CONVERSATION_OPEN_FROM_HISTORY_EVENT, request)
}

function openRecentChatFromApplicationMenu(entry: ChatConversationOpenFromHistoryRequest): void {
  const requestedProfileId = entry.profileId && profileRegistry.getProfile(entry.profileId)
    ? entry.profileId
    : undefined
  const existingProfileWindow = requestedProfileId
    ? profileWindowManager.getWindowForProfile(requestedProfileId)
    : undefined
  const hasSpaceForProfile = requestedProfileId
    ? spaceRegistry.list().some((candidate) => candidate.profileId === requestedProfileId)
    : false
  const profileId = existingProfileWindow || hasSpaceForProfile ? requestedProfileId : undefined
  let window: BrowserWindow
  try {
    window = existingProfileWindow
      ?? (profileId ? undefined : findHostBrowserShellWindow())
      ?? createAndRegisterManagedWindow({ profileId })
  } catch (error) {
    console.error('[browser-shell] Could not open recent chat window', error)
    return
  }

  // Like incoming URLs, menu intents target a retained runtime but reveal its
  // physical surface. Serialize selection and delivery on that surface so a
  // later intent cannot cancel an earlier chat before it has been delivered.
  void externalLinkDeliveryQueue.enqueue(profileSpaceHost(window).id, async () => {
    await waitForSpaceWindow(window)
    await waitForNativeBrowserShell(window.webContents)
    await profileSpaces.prepareAllSpaces(window)
    const source = activeProfileSpaceWindow(profileSpaceHost(window))
    if (source !== window) {
      const space = spaceForWindow(window)
      if (!space) throw new Error('The chat’s Space is no longer available.')
      await selectBrowserSpace(source, space.id)
    }
    const host = profileSpaceHost(window)
    if (window.isDestroyed() || host.isDestroyed() || profileSpaceIsClosing(window)) {
      throw new Error('The browser window closed before the chat could open.')
    }
    if (host.isMinimized()) host.restore()
    showWindowRespectingActivationMode(host)
    if (!windowActivationSuppressed()) host.focus()
    sendOpenChatFromHistory(window, entry)
  }).catch(error => console.error('[browser-shell] Could not open recent chat', error))
}

const PAGE_POPUP_DEFAULT_WIDTH = 520
const PAGE_POPUP_DEFAULT_HEIGHT = 620
const PAGE_POPUP_FALLBACK_MAX_WIDTH = 760
const PAGE_POPUP_FALLBACK_MAX_HEIGHT = 640
const PAGE_POPUP_MIN_WIDTH = 320
const PAGE_POPUP_MIN_HEIGHT = 240
const PAGE_POPUP_SOURCE_OFFSET_X = 80
const PAGE_POPUP_SOURCE_OFFSET_Y = 72
const WORKOS_AUTH_POPUP_PARTITION = 'persist:radius-workos-auth'

function pagePopupFeatureNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.round(value)
    : null
}

function pagePopupDimension(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed = pagePopupFeatureNumber(value)
  const candidate = parsed !== null && parsed > 0 ? parsed : fallback
  return Math.min(Math.max(candidate, min), Math.max(min, max))
}

function clampPagePopupBoundsToWorkArea(bounds: Rectangle): Rectangle {
  const display = screen.getDisplayMatching(bounds)
  const workArea = display.workArea
  const width = Math.min(
    Math.max(bounds.width, Math.min(PAGE_POPUP_MIN_WIDTH, workArea.width)),
    Math.max(1, workArea.width),
  )
  const height = Math.min(
    Math.max(bounds.height, Math.min(PAGE_POPUP_MIN_HEIGHT, workArea.height)),
    Math.max(1, workArea.height),
  )
  const minX = workArea.x
  const minY = workArea.y
  const maxX = workArea.x + workArea.width - width
  const maxY = workArea.y + workArea.height - height
  return {
    x: Math.round(Math.min(Math.max(bounds.x, minX), Math.max(minX, maxX))),
    y: Math.round(Math.min(Math.max(bounds.y, minY), Math.max(minY, maxY))),
    width: Math.round(width),
    height: Math.round(height),
  }
}

function getPagePopupWindowBounds(
  sourceWindow: BrowserWindow | null,
  windowFeatures?: BrowserShellPagePopupWindowFeatures,
): Rectangle {
  const sourceBounds = sourceWindow && !sourceWindow.isDestroyed()
    ? sourceWindow.getBounds()
    : { x: 80, y: 80, width: 1200, height: 800 }
  const fallbackWidth = Math.max(
    PAGE_POPUP_MIN_WIDTH,
    Math.min(PAGE_POPUP_FALLBACK_MAX_WIDTH, sourceBounds.width - 160, PAGE_POPUP_DEFAULT_WIDTH),
  )
  const fallbackHeight = Math.max(
    PAGE_POPUP_MIN_HEIGHT,
    Math.min(PAGE_POPUP_FALLBACK_MAX_HEIGHT, sourceBounds.height - 140, PAGE_POPUP_DEFAULT_HEIGHT),
  )
  const width = pagePopupDimension(
    windowFeatures?.width,
    fallbackWidth,
    PAGE_POPUP_MIN_WIDTH,
    screen.getDisplayMatching(sourceBounds).workArea.width,
  )
  const height = pagePopupDimension(
    windowFeatures?.height,
    fallbackHeight,
    PAGE_POPUP_MIN_HEIGHT,
    screen.getDisplayMatching(sourceBounds).workArea.height,
  )
  const requestedX = pagePopupFeatureNumber(windowFeatures?.x)
  const requestedY = pagePopupFeatureNumber(windowFeatures?.y)
  return clampPagePopupBoundsToWorkArea({
    x: requestedX ?? Math.round(sourceBounds.x + PAGE_POPUP_SOURCE_OFFSET_X),
    y: requestedY ?? Math.round(sourceBounds.y + PAGE_POPUP_SOURCE_OFFSET_Y),
    width,
    height,
  })
}

function focusPagePopupSourceWindow(sourceWindowId: number | null): void {
  if (sourceWindowId === null) return
  const sourceWindow = BrowserWindow.fromId(sourceWindowId)
  if (!sourceWindow || sourceWindow.isDestroyed()) return
  if (sourceWindow.isMinimized()) sourceWindow.restore()
  sourceWindow.show()
  sourceWindow.focus()
}

function workOSAuthPopupUrlSummary(rawUrl: string): Record<string, unknown> {
  try {
    const parsed = new URL(rawUrl)
    return {
      protocol: parsed.protocol,
      origin: parsed.origin === 'null' ? null : parsed.origin,
      host: parsed.host,
      pathname: parsed.pathname,
      queryKeys: Array.from(parsed.searchParams.keys()),
      isCallback: isWorkOSAuthCallbackUrl(rawUrl),
    }
  } catch {
    return { invalidUrl: true, rawUrlLength: rawUrl.length }
  }
}

function workOSAuthPopupWindowSummary(window: BrowserWindow | null): Record<string, unknown> | null {
  if (!window) return null
  const destroyed = window.isDestroyed()
  const webContentsDestroyed = destroyed || window.webContents.isDestroyed()
  return {
    windowId: window.id,
    webContentsId: webContentsDestroyed ? null : window.webContents.id,
    profileId: profileWindowManager.getWindowProfileId(window.id) ?? null,
    destroyed,
    webContentsDestroyed,
    visible: destroyed ? null : window.isVisible(),
    focused: destroyed ? null : window.isFocused(),
    minimized: destroyed ? null : window.isMinimized(),
    bounds: destroyed ? null : window.getBounds(),
    url: webContentsDestroyed ? null : workOSAuthPopupUrlSummary(window.webContents.getURL()),
  }
}

function workOSAuthPopupWindowSnapshot(): Array<Record<string, unknown> | null> {
  return BrowserWindow.getAllWindows().map(workOSAuthPopupWindowSummary)
}

function openWorkOSAuthPagePopup(
  authorizationUrl: string,
  options: WorkOSAuthWindowOptions = {},
): Promise<WorkOSAuthWindowResult> {
  const debugContext: WorkOSAuthDebugContext = {
    attemptId: options.attemptId,
    provider: options.provider,
    surface: options.surface,
  }
  const log = (event: string, detail: Record<string, unknown> = {}) => {
    workOSAuthDebug(`popup:${event}`, detail, debugContext)
  }
  log('request', {
    authorizationUrl: workOSAuthPopupUrlSummary(authorizationUrl),
    focusSourceWindowOnClose: options.focusSourceWindowOnClose !== false,
    appQuitRequested,
    windows: workOSAuthPopupWindowSnapshot(),
  })
  let parsedAuthorizationUrl: URL
  try {
    parsedAuthorizationUrl = new URL(authorizationUrl)
  } catch {
    log('request-rejected', { reason: 'invalid-url' })
    return Promise.resolve({ type: 'error', error: 'Radius received an invalid sign-in URL.' })
  }
  if (parsedAuthorizationUrl.protocol !== 'https:' && parsedAuthorizationUrl.protocol !== 'http:') {
    log('request-rejected', {
      reason: 'unsupported-protocol',
      protocol: parsedAuthorizationUrl.protocol,
    })
    return Promise.resolve({ type: 'error', error: 'Radius received an unsupported sign-in URL.' })
  }

  const sourceWindow = BrowserWindow.getFocusedWindow() ?? findHostBrowserShellWindow()
  const sourceWindowId = sourceWindow && !sourceWindow.isDestroyed()
    ? sourceWindow.id
    : null
  const popupBounds = getPagePopupWindowBounds(sourceWindow)
  const popupTitle = pagePopupTitleForUrl(authorizationUrl)
  log('source-selected', {
    sourceWindow: workOSAuthPopupWindowSummary(sourceWindow),
    popupBounds,
    windows: workOSAuthPopupWindowSnapshot(),
  })

  return new Promise((resolveResult) => {
    const popupWindow = new BrowserWindow({
      ...popupBounds,
      show: false,
      minWidth: PAGE_POPUP_MIN_WIDTH,
      minHeight: PAGE_POPUP_MIN_HEIGHT,
      maximizable: false,
      fullscreenable: false,
      title: popupTitle,
      backgroundColor: '#ffffff',
      webPreferences: {
        partition: WORKOS_AUTH_POPUP_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    const popupWindowId = popupWindow.id
    const popupWebContentsId = popupWindow.webContents.id
    const createdAt = Date.now()
    let settled = false
    const targetEvents: Pick<NodeJS.EventEmitter, 'on' | 'removeListener'> = popupWindow.webContents
    log('constructed', {
      popupWindowId,
      popupWebContentsId,
      partition: WORKOS_AUTH_POPUP_PARTITION,
      sourceWindowId,
      popupWindow: workOSAuthPopupWindowSummary(popupWindow),
      windows: workOSAuthPopupWindowSnapshot(),
    })

    const onSourceWindowClose = (event: { defaultPrevented?: boolean }) => {
      log('source-window-close', {
        sourceWindowId,
        defaultPrevented: event.defaultPrevented === true,
        appQuitRequested,
        sourceWindow: workOSAuthPopupWindowSummary(sourceWindow),
        windows: workOSAuthPopupWindowSnapshot(),
      })
    }
    const onSourceWindowClosed = () => {
      log('source-window-closed', {
        sourceWindowId,
        appQuitRequested,
        windows: workOSAuthPopupWindowSnapshot(),
      })
    }
    const onSourceWindowFocus = () => {
      log('source-window-focus', {
        sourceWindow: workOSAuthPopupWindowSummary(sourceWindow),
      })
    }
    const onSourceWindowBlur = () => {
      log('source-window-blur', {
        sourceWindow: workOSAuthPopupWindowSummary(sourceWindow),
      })
    }
    if (sourceWindow && !sourceWindow.isDestroyed()) {
      sourceWindow.on('close', onSourceWindowClose)
      sourceWindow.once('closed', onSourceWindowClosed)
      sourceWindow.on('focus', onSourceWindowFocus)
      sourceWindow.on('blur', onSourceWindowBlur)
    }

    const cleanup = () => {
      log('cleanup-listeners:start', {
        popupWindowId,
        settled,
        elapsedMs: Date.now() - createdAt,
      })
      targetEvents.removeListener('will-navigate', onWillNavigate)
      targetEvents.removeListener('will-redirect', onWillNavigate)
      targetEvents.removeListener('did-start-navigation', onDidStartNavigation)
      targetEvents.removeListener('did-fail-load', onDidFailLoad)
      targetEvents.removeListener('page-title-updated', onPageTitleUpdated)
      if (sourceWindow && !sourceWindow.isDestroyed()) {
        sourceWindow.removeListener('close', onSourceWindowClose)
        sourceWindow.removeListener('closed', onSourceWindowClosed)
        sourceWindow.removeListener('focus', onSourceWindowFocus)
        sourceWindow.removeListener('blur', onSourceWindowBlur)
      }
      options.signal?.removeEventListener('abort', onAbort)
      log('cleanup-listeners:complete', {
        popupWindowId,
        windows: workOSAuthPopupWindowSnapshot(),
      })
    }

    const settle = (result: WorkOSAuthWindowResult) => {
      log('settle-request', {
        resultType: result.type,
        alreadySettled: settled,
        elapsedMs: Date.now() - createdAt,
        popupWindow: workOSAuthPopupWindowSummary(popupWindow),
        sourceWindow: workOSAuthPopupWindowSummary(sourceWindow),
        windows: workOSAuthPopupWindowSnapshot(),
      })
      if (settled) {
        log('settle-ignored', { resultType: result.type, reason: 'already-settled' })
        return
      }
      settled = true
      cleanup()

      const resolveAfterTeardown = () => {
        log('resolve-after-teardown:start', {
          resultType: result.type,
          popupDestroyed: popupWindow.isDestroyed(),
          sourceWindow: workOSAuthPopupWindowSummary(sourceWindow),
          windows: workOSAuthPopupWindowSnapshot(),
        })
        if (options.focusSourceWindowOnClose !== false) {
          focusPagePopupSourceWindow(sourceWindowId)
        }
        log('resolve-after-teardown:complete', {
          resultType: result.type,
          sourceWindow: workOSAuthPopupWindowSummary(sourceWindow),
          windows: workOSAuthPopupWindowSnapshot(),
        })
        resolveResult(result)
      }
      if (!popupWindow.isDestroyed()) {
        log('teardown:hide', {
          popupWindow: workOSAuthPopupWindowSummary(popupWindow),
        })
        popupWindow.hide()
        log('teardown:destroy-scheduled', {
          popupWindow: workOSAuthPopupWindowSummary(popupWindow),
          windows: workOSAuthPopupWindowSnapshot(),
        })
        setTimeout(() => {
          log('teardown:destroy-timer-fired', {
            popupWindow: workOSAuthPopupWindowSummary(popupWindow),
            windows: workOSAuthPopupWindowSnapshot(),
          })
          if (!popupWindow.isDestroyed()) {
            popupWindow.destroy()
          }
          log('teardown:destroy-complete', {
            popupDestroyed: popupWindow.isDestroyed(),
            windows: workOSAuthPopupWindowSnapshot(),
          })
          resolveAfterTeardown()
        }, 0)
        return
      }
      log('teardown:already-destroyed', { windows: workOSAuthPopupWindowSnapshot() })
      resolveAfterTeardown()
    }

    const onAbort = () => settle({ type: 'canceled' })

    const completeFromUrl = (
      rawUrl: string,
      navigationEvent?: { preventDefault?: () => void },
    ): boolean => {
      if (!isWorkOSAuthCallbackUrl(rawUrl)) return false
      log('callback-detected', {
        navigation: workOSAuthPopupUrlSummary(rawUrl),
        hasNavigationEvent: Boolean(navigationEvent),
        popupWindow: workOSAuthPopupWindowSummary(popupWindow),
        windows: workOSAuthPopupWindowSnapshot(),
      })
      navigationEvent?.preventDefault?.()
      settle({ type: 'success', callbackUrl: rawUrl })
      return true
    }

    function onWillNavigate(...args: unknown[]) {
      const event = args[0] as { preventDefault?: () => void } | undefined
      const rawUrl = typeof args[1] === 'string' ? args[1] : ''
      log('will-navigate', {
        navigation: workOSAuthPopupUrlSummary(rawUrl),
        popupWindow: workOSAuthPopupWindowSummary(popupWindow),
      })
      if (completeFromUrl(rawUrl, event)) return
      try {
        const parsed = new URL(rawUrl)
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return
      } catch {
        // Block malformed and unsupported navigation targets below.
      }
      log('will-navigate-blocked', {
        navigation: workOSAuthPopupUrlSummary(rawUrl),
      })
      event?.preventDefault?.()
    }

    function onDidStartNavigation(...args: unknown[]) {
      const rawUrl = typeof args[1] === 'string' ? args[1] : ''
      const isMainFrame = typeof args[3] === 'boolean' ? args[3] : true
      if (isMainFrame) {
        log('did-start-navigation', {
          navigation: workOSAuthPopupUrlSummary(rawUrl),
          popupWindow: workOSAuthPopupWindowSummary(popupWindow),
        })
      }
      if (isMainFrame) completeFromUrl(rawUrl)
    }

    function onDidFailLoad(...args: unknown[]) {
      const errorCode = typeof args[1] === 'number' ? args[1] : 0
      const errorDescription = typeof args[2] === 'string' ? args[2] : ''
      const rawUrl = typeof args[3] === 'string' ? args[3] : ''
      const isMainFrame = typeof args[4] === 'boolean' ? args[4] : true
      log('did-fail-load', {
        errorCode,
        errorDescription,
        navigation: workOSAuthPopupUrlSummary(rawUrl),
        isMainFrame,
        popupWindow: workOSAuthPopupWindowSummary(popupWindow),
      })
      if (!isMainFrame || completeFromUrl(rawUrl) || errorCode === -3) return
      settle({
        type: 'error',
        error: errorDescription || 'Radius could not load the sign-in page.',
      })
    }

    function onPageTitleUpdated(...args: unknown[]) {
      const title = typeof args[1] === 'string' ? args[1].trim() : ''
      log('page-title-updated', {
        titleLength: title.length,
        popupWindow: workOSAuthPopupWindowSummary(popupWindow),
      })
      if (!popupWindow.isDestroyed()) popupWindow.setTitle(title || popupTitle)
    }

    popupWindow.setMenuBarVisibility(false)
    options.signal?.addEventListener('abort', onAbort, { once: true })
    if (options.signal?.aborted) {
      onAbort()
      return
    }
    popupWindow.webContents.setWindowOpenHandler(({ url }) => {
      log('window-open-request', {
        navigation: workOSAuthPopupUrlSummary(url),
        popupWindow: workOSAuthPopupWindowSummary(popupWindow),
      })
      if (completeFromUrl(url)) {
        log('window-open-denied', { reason: 'callback-completed' })
        return { action: 'deny' }
      }
      try {
        const parsed = new URL(url)
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          log('window-open-reroute-scheduled', {
            navigation: workOSAuthPopupUrlSummary(url),
          })
          setTimeout(() => {
            if (popupWindow.isDestroyed()) {
              log('window-open-reroute-skipped', { reason: 'popup-destroyed' })
              return
            }
            log('window-open-reroute:start', {
              navigation: workOSAuthPopupUrlSummary(url),
            })
            void popupWindow.loadURL(url).then(
              () => log('window-open-reroute:complete', {
                popupWindow: workOSAuthPopupWindowSummary(popupWindow),
              }),
              (error) => log('window-open-reroute:failed', {
                error: error instanceof Error
                  ? { name: error.name, message: error.message, stack: error.stack }
                  : { message: String(error) },
              }),
            )
          }, 0)
        }
      } catch {
        // Ignore malformed popup targets.
        log('window-open-denied', { reason: 'malformed-url' })
      }
      return { action: 'deny' }
    })
    targetEvents.on('will-navigate', onWillNavigate)
    targetEvents.on('will-redirect', onWillNavigate)
    targetEvents.on('did-start-navigation', onDidStartNavigation)
    targetEvents.on('did-fail-load', onDidFailLoad)
    targetEvents.on('page-title-updated', onPageTitleUpdated)
    popupWindow.on('show', () => {
      log('window-show', {
        popupWindow: workOSAuthPopupWindowSummary(popupWindow),
        windows: workOSAuthPopupWindowSnapshot(),
      })
    })
    popupWindow.on('hide', () => {
      log('window-hide', {
        popupWindow: workOSAuthPopupWindowSummary(popupWindow),
        windows: workOSAuthPopupWindowSnapshot(),
      })
    })
    popupWindow.on('focus', () => {
      log('window-focus', {
        popupWindow: workOSAuthPopupWindowSummary(popupWindow),
      })
    })
    popupWindow.on('blur', () => {
      log('window-blur', {
        popupWindow: workOSAuthPopupWindowSummary(popupWindow),
      })
    })
    popupWindow.on('close', (event) => {
      log('window-close', {
        defaultPrevented: event.defaultPrevented,
        settled,
        appQuitRequested,
        popupWindow: workOSAuthPopupWindowSummary(popupWindow),
        sourceWindow: workOSAuthPopupWindowSummary(sourceWindow),
        windows: workOSAuthPopupWindowSnapshot(),
      })
    })
    popupWindow.on('unresponsive', () => {
      log('window-unresponsive', {
        popupWindow: workOSAuthPopupWindowSummary(popupWindow),
      })
    })
    popupWindow.on('responsive', () => {
      log('window-responsive', {
        popupWindow: workOSAuthPopupWindowSummary(popupWindow),
      })
    })
    popupWindow.webContents.on('did-navigate', (_event, url, httpResponseCode, httpStatusText) => {
      log('did-navigate', {
        navigation: workOSAuthPopupUrlSummary(url),
        httpResponseCode,
        httpStatusText,
        popupWindow: workOSAuthPopupWindowSummary(popupWindow),
      })
    })
    popupWindow.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) return
      log('did-navigate-in-page', {
        navigation: workOSAuthPopupUrlSummary(url),
        popupWindow: workOSAuthPopupWindowSummary(popupWindow),
      })
    })
    popupWindow.webContents.on('did-stop-loading', () => {
      log('did-stop-loading', {
        popupWindow: workOSAuthPopupWindowSummary(popupWindow),
      })
    })
    popupWindow.webContents.on('render-process-gone', (_event, details) => {
      log('render-process-gone', {
        details,
        popupWindow: workOSAuthPopupWindowSummary(popupWindow),
        sourceWindow: workOSAuthPopupWindowSummary(sourceWindow),
        windows: workOSAuthPopupWindowSnapshot(),
      })
    })
    popupWindow.webContents.once('destroyed', () => {
      log('webcontents-destroyed', {
        popupWindowId,
        popupWebContentsId,
        settled,
        elapsedMs: Date.now() - createdAt,
        windows: workOSAuthPopupWindowSnapshot(),
      })
    })
    popupWindow.once('ready-to-show', () => {
      log('ready-to-show', {
        settled,
        popupWindow: workOSAuthPopupWindowSummary(popupWindow),
        windows: workOSAuthPopupWindowSnapshot(),
      })
      if (settled || popupWindow.isDestroyed()) {
        log('ready-to-show-skipped', {
          reason: settled ? 'settled' : 'destroyed',
        })
        return
      }
      popupWindow.show()
      popupWindow.focus()
    })
    popupWindow.once('closed', () => {
      log('window-closed', {
        settled,
        elapsedMs: Date.now() - createdAt,
        sourceWindow: workOSAuthPopupWindowSummary(sourceWindow),
        windows: workOSAuthPopupWindowSnapshot(),
      })
      settle({ type: 'canceled' })
    })

    log('load-url:start', {
      navigation: workOSAuthPopupUrlSummary(authorizationUrl),
      popupWindow: workOSAuthPopupWindowSummary(popupWindow),
    })
    void popupWindow.loadURL(authorizationUrl).then(
      () => log('load-url:complete', {
        popupWindow: workOSAuthPopupWindowSummary(popupWindow),
      }),
      (error) => {
        log('load-url:failed', {
          error: error instanceof Error
            ? { name: error.name, message: error.message, stack: error.stack }
            : { message: String(error) },
          popupWindow: workOSAuthPopupWindowSummary(popupWindow),
        })
        settle({
          type: 'error',
          error: error instanceof Error ? error.message : 'Radius could not open the sign-in window.',
        })
      },
    )
  })
}

function installPagePopupTitleMonitor({
  fallbackTitle,
  popupWindow,
  targetWebContentsId,
}: {
  fallbackTitle: string
  popupWindow: BrowserWindow
  targetWebContentsId: number
}): void {
  const targetWebContents = webContentsModule.fromId(targetWebContentsId)
  if (!targetWebContents || targetWebContents.isDestroyed()) return

  const targetEvents: Pick<NodeJS.EventEmitter, 'on' | 'once' | 'removeListener'> =
    targetWebContents

  const titleForCurrentPage = (explicitTitle?: string): string => {
    const title = explicitTitle?.trim() || targetWebContents.getTitle()?.trim()
    if (title) return title
    return pagePopupTitleForUrl(targetWebContents.getURL()) || fallbackTitle
  }

  const updateTitle = (explicitTitle?: string) => {
    if (popupWindow.isDestroyed() || targetWebContents.isDestroyed()) return
    popupWindow.setTitle(titleForCurrentPage(explicitTitle))
  }

  const cleanup = () => {
    targetEvents.removeListener('page-title-updated', handlePageTitleUpdated)
    targetEvents.removeListener('did-finish-load', handleDidFinishLoad)
    targetEvents.removeListener('did-navigate', handleDidNavigate)
    targetEvents.removeListener('did-navigate-in-page', handleDidNavigateInPage)
  }

  function handlePageTitleUpdated(...args: unknown[]) {
    updateTitle(typeof args[1] === 'string' ? args[1] : undefined)
  }

  function handleDidFinishLoad() {
    updateTitle()
  }

  function handleDidNavigate() {
    updateTitle()
  }

  function handleDidNavigateInPage() {
    updateTitle()
  }

  targetEvents.on('page-title-updated', handlePageTitleUpdated)
  targetEvents.on('did-finish-load', handleDidFinishLoad)
  targetEvents.on('did-navigate', handleDidNavigate)
  targetEvents.on('did-navigate-in-page', handleDidNavigateInPage)
  targetEvents.once('destroyed', cleanup)
  popupWindow.once('closed', cleanup)
  updateTitle()
}

function promoteDetachedPagePopupTarget(
  popupWindow: BrowserWindow,
  webContentsId: number,
  presentation: 'browser-window' | 'page-popup',
): boolean {
  const nativeWindow = popupWindow as BrowserWindowWithNativeTabs
  const startedAt = performance.now()
  let result: ReturnType<NonNullable<BrowserWindowWithNativeTabs['promoteDetachedWebContents']>> | null = null
  try {
    result = nativeWindow.promoteDetachedWebContents?.(webContentsId, {
      currentWindowCauseJson: JSON.stringify({
        source: 'radius',
        label: `main.${presentation}.native-handoff`,
      }),
      highlighted: true,
    }) ?? null
  } catch (error) {
    console.warn('[browser-shell] native standalone-window promotion threw', {
      error,
      presentation,
      webContentsId,
      windowId: popupWindow.id,
    })
  }
  startupDebug('page-popup:native-promotion', {
    elapsedMs: performance.now() - startedAt,
    presentation,
    promoted: result?.promoted === true,
    reason: result?.reason ?? 'native-promote-api-unavailable',
    webContentsId,
    windowId: popupWindow.id,
  })
  return result?.promoted === true
}

function openPagePopupWindow(
  sourceWindow: BrowserWindow | null,
  request: BrowserShellOpenPagePopupWindowRequest,
  nativeOnly = false,
): BrowserShellOpenPagePopupWindowResponse {
  const managedRuntime = sourceWindow && browserWindowRuntimes.get(sourceWindow.id)
  if (managedRuntime) {
    if (!managedRuntime.isAuthorized()) return { opened: false, error: 'unauthorized-native-popup' }
    nativeOnly = true
  }
  const webContentsId = Number(request?.webContentsId)
  const sourceTabId = Number(request?.sourceTabId)
  const url = typeof request?.url === 'string' ? request.url : ''
  if (!Number.isInteger(webContentsId) || webContentsId <= 0) {
    return { opened: false, error: 'invalid-web-contents-id' }
  }

  const normalizedSourceTabId = Number.isInteger(sourceTabId) && sourceTabId > 0
    ? sourceTabId
    : undefined
  const sourceWindowId = sourceWindow && !sourceWindow.isDestroyed()
    ? sourceWindow.id
    : null
  const sourceProfileId = sourceWindow && !sourceWindow.isDestroyed()
    ? profileWindowManager.getWindowProfileId(sourceWindow.id)
    : null
  const browserWindowPresentation = request.presentation === 'browser-window'
  const popupTitle = pagePopupTitleForUrl(url)
  const popupBounds = getPagePopupWindowBounds(sourceWindow, request.windowFeatures)
  const pendingAdoption = {
    transferToken: `${browserWindowPresentation ? 'new-window' : 'page-popup'}:${webContentsId}:${Date.now()}`,
    tab: {
      active: true,
      favicons: [],
      tabId: webContentsId,
      title: '',
      url,
      webContentsId,
    },
  }
  let pendingAdoptionQueued = false
  let nativePromotionSucceeded = false
  let pagePopupMonitorsInstalled = false
  const installPagePopupMonitors = (createdWindow: BrowserWindow) => {
    if (browserWindowPresentation || pagePopupMonitorsInstalled) return
    pagePopupMonitorsInstalled = true
    installPagePopupTitleMonitor({
      fallbackTitle: popupTitle,
      popupWindow: createdWindow,
      targetWebContentsId: webContentsId,
    })
  }
  const createOptions: CreateManagedWindowOptions = {
    bounds: browserWindowPresentation ? undefined : popupBounds,
    chromeStyle: browserWindowPresentation ? 'browser' : 'page-popup',
    profileId: sourceProfileId ?? undefined,
    show: true,
    beforeLoad: (createdWindow) => {
      if (!browserWindowPresentation) {
        pwaWindowContexts.set(createdWindow.id, {
          mode: 'page-popup',
          openerTabId: normalizedSourceTabId,
          openerWindowId: sourceWindowId ?? undefined,
          title: popupTitle,
          url,
          windowFeatures: request.windowFeatures,
        })
        applyTrafficLightPositionForPagePopup(createdWindow)
      }
      createdWindow.setTitle(popupTitle)
      createdWindow.once('closed', () => {
        pwaWindowContexts.delete(createdWindow.id)
      })
      nativePromotionSucceeded = promoteDetachedPagePopupTarget(
        createdWindow,
        webContentsId,
        browserWindowPresentation ? 'browser-window' : 'page-popup',
      )
      installPagePopupMonitors(createdWindow)
      if (!nativePromotionSucceeded && !nativeOnly) {
        queuePendingTabAdoption(createdWindow, pendingAdoption)
        pendingAdoptionQueued = true
      }
    },
  }
  const privateProfile = sourceProfileId ? getPrivateBrowsingProfile(sourceProfileId) : null
  const popupWindow = privateProfile
    ? createPrivateBrowsingWindowForProfile(privateProfile, { show: true }, createOptions)
    : createAndRegisterManagedWindow(createOptions)
  if (nativeOnly && !nativePromotionSucceeded) {
    // Roll back only this newly created empty destination. The original target
    // stays under the fork's pending-handoff policy; never create a URL clone.
    popupWindow.destroy()
    return { opened: false, error: 'native-promotion-failed' }
  }
  if (!nativePromotionSucceeded && !pendingAdoptionQueued) {
    queuePendingTabAdoption(popupWindow, pendingAdoption)
  }
  if (!browserWindowPresentation) {
    applyTrafficLightPositionForPagePopup(popupWindow)
    popupWindow.setMinimumSize(PAGE_POPUP_MIN_WIDTH, PAGE_POPUP_MIN_HEIGHT)
    popupWindow.setBounds(popupBounds)
    installPagePopupMonitors(popupWindow)
  }
  return { opened: true, windowId: popupWindow.id }
}

function isExternalLinkWindow(window: BrowserWindow, profileId?: string): boolean {
  if (window.isDestroyed() || profileSpaceIsClosing(window)) return false
  const host = profileSpaceHost(window)
  if (host.isDestroyed() || profileSpaceIsClosing(host) || speculativeSpaceWindows.has(host.id)) return false
  if (getWindowContext(window).mode !== 'browser'
    || (!isProfileSpacePresentationHost(host) && getWindowContext(host).mode !== 'browser')) return false
  const space = spaceForWindow(window)
  return Boolean(space && !isPrivateBrowsingProfileId(space.profileId)
    && profileRegistry.getProfile(space.profileId) && (!profileId || space.profileId === profileId))
}

function lastActiveExternalLinkWindow(profileId?: string): BrowserWindow | null {
  const focused = BrowserWindow.getFocusedWindow()
  const hosts = [...(focused ? [focused] : []), ...externalLinkWindowHistory.mostRecentFirst()]
  for (const host of hosts) {
    if (host.isDestroyed() || profileSpaceHost(host) !== host) continue
    const selected = activeProfileSpaceWindow(host)
    if (isExternalLinkWindow(selected, profileId)) return selected
  }
  return null
}

function resolveExternalLinkProfileId(profileId?: string): string {
  if (profileId && !isPrivateBrowsingProfileId(profileId) && profileRegistry.getProfile(profileId)) return profileId
  const window = lastActiveExternalLinkWindow()
  const currentSpace = window ? spaceForWindow(window) : null
  if (currentSpace) return currentSpace.profileId
  // Only external navigation uses the saved Space when no real window has
  // focus history (cold launch / all windows closed). Generic menus and window
  // creation retain their own profile-selection policy.
  const lastSpaceId = readLastActiveSpace()
  const lastProfileId = lastSpaceId ? spaceRegistry.get(lastSpaceId)?.profileId : null
  if (lastProfileId && !isPrivateBrowsingProfileId(lastProfileId) && profileRegistry.getProfile(lastProfileId)) return lastProfileId
  const preferred = profileRegistry.getDefaultProfileId() ?? ensureDefaultProfile(profileRegistry).id
  const spaces = spaceRegistry.list().filter(space => !isPrivateBrowsingProfileId(space.profileId)
    && profileRegistry.getProfile(space.profileId))
  return spaceForInitialBrowserWindow(spaces, undefined, preferred)?.profileId ?? preferred
}

function profileNavigationWindow(profileId: string): BrowserWindow | null {
  const lastActive = lastActiveExternalLinkWindow(profileId)
  if (lastActive) return lastActive
  const windows = profileWindowManager.getWindowsForProfile(profileId)
    .filter(window => isExternalLinkWindow(window, profileId))
  const active = (window: BrowserWindow) => activeProfileSpaceWindow(profileSpaceHost(window)) === window
  const lastSpaceId = readLastActiveSpace()
  const selected = (window: BrowserWindow) => spaceForWindow(window)?.id === lastSpaceId
  return windows.find(window => active(window) && profileSpaceHost(window).isFocused())
    ?? windows.find(window => active(window) && selected(window))
    ?? windows.find(window => active(window) && profileSpaceHost(window).isVisible())
    ?? windows.find(selected)
    ?? windows.find(active)
    ?? windows[0]
    ?? null
}

function openUrlInProfile(profileId: string, url: string): Promise<void> {
  const open = async () => {
    // An incoming navigation is not an explicit request for a new window.
    // The canonical profile window may be a hidden, leased Space runtime.
    let window = profileNavigationWindow(profileId)
    if (!window) {
      const profile = profileRegistry.getProfile(profileId)
      if (!profile) throw new Error(`Unknown profile: ${profileId}`)
      const lastSpaceId = readLastActiveSpace()
      const lastSpace = lastSpaceId ? spaceRegistry.get(lastSpaceId) : null
      window = createAndRegisterManagedWindow({
        profileId,
        ...(browserImportWindowRestore(profile, readTabSessionWindows(profileId)) ?? {}),
        ...(lastSpace?.profileId === profileId ? { spaceId: lastSpace.id } : {}),
      })
    }
    // Pin the destination at receipt, then serialize selection + delivery on
    // its physical host. Parallel Space switches intentionally cancel older
    // switches, but an earlier URL must never be cancelled by a later URL.
    const target = window
    return externalLinkDeliveryQueue.enqueue(profileSpaceHost(target).id, async () => {
      await waitForSpaceWindow(target)
      await waitForNativeBrowserShell(target.webContents)
      await profileSpaces.prepareAllSpaces(target)
      const source = activeProfileSpaceWindow(profileSpaceHost(target))
      if (source !== target) {
        const space = spaceForWindow(target)
        if (!space) throw new Error('The link’s Space is no longer available.')
        await selectBrowserSpace(source, space.id)
      }
      const host = profileSpaceHost(target)
      if (target.isDestroyed() || host.isDestroyed() || profileSpaceIsClosing(target)) {
        throw new Error('The browser window closed before the link could open.')
      }
      // Wait for real document/chrome readiness before showing the physical host;
      // never show the hidden source window or bypass cold-start preparation.
      if (host.isMinimized()) host.restore()
      showWindowRespectingActivationMode(host)
      sendOpenUrlInTab(target, { url })
    })
  }
  const pending = open()
  // Settings/OS event callbacks may ignore the promise; keep failures observed.
  void pending.catch(error => console.error('[browser-shell] Could not open incoming link', { profileId, error }))
  return pending
}

function createPrivateBrowsingWindowForProfile(
  profile: BrowserShellProfileRecord,
  request: BrowserShellOpenPrivateWindowRequest = {},
  options: Pick<CreateManagedWindowOptions, 'bounds' | 'chromeStyle' | 'beforeLoad'> = {},
): BrowserWindow {
  let registered = false
  const targetUrl = typeof request.url === 'string' && request.url.trim()
    ? request.url.trim()
    : undefined
  const window = createBrowserWindow({
    bounds: options.bounds,
    chromeStyle: options.chromeStyle,
    partition: profile.partition,
    profileId: profile.id,
    show: request.show !== false,
    beforeLoad: (createdWindow, nativeReady) => {
      installBrowserShellWindowOpenRouting(createdWindow, profile.id)
      profileWindowManager.registerWindow(profile.id, createdWindow)
      registerPrivateBrowsingWindow(createdWindow, profile)
      registered = true
      options.beforeLoad?.(createdWindow)
      startBrowserWindowRuntime(createdWindow, profile.id, options.chromeStyle ?? 'browser', nativeReady, targetUrl)
    },
    onClosed: (windowId) => {
      unregisterPrivateBrowsingWindow(windowId)
      cleanupTabTearOutState(windowId)
      cleanupTabSwitcherSessionsForWindow(windowId)
      closeNativeBrowserSurfaceForWindow(windowId, 'window-cleanup')
      profileWindowManager.unregisterWindow(windowId)
      refreshApplicationMenu()
    },
  })
  if (!registered) {
    profileWindowManager.registerWindow(profile.id, window)
    registerPrivateBrowsingWindow(window, profile)
  }
  refreshApplicationMenu()
  return window
}

async function openPrivateBrowsingWindow(
  request: BrowserShellOpenPrivateWindowRequest = {},
): Promise<BrowserShellOpenPrivateWindowResponse> {
  try {
    const sourceProfileId = resolveProfileId()
    const sourceProfile = profileRegistry.getProfile(sourceProfileId)
    const incognitoOptInExtensionIds = readIncognitoOptInExtensionIds(sourceProfile)
    const privateAllowedExtensionIds = privateAllowedExtensionIdsForIncognitoWindow(incognitoOptInExtensionIds)
    const profile = createPrivateBrowsingProfile({ privateAllowedExtensionIds })
    await registerFilePreviewProtocolForProfile(profile)
    await registerRadiusWebUiResourceBundlesForProfile(profile)
    await loadRadiusCoreExtensionForProfile(profile)
    await loadIncognitoOptInExtensionsForPrivateProfile(
      sourceProfile,
      profile,
      incognitoOptInExtensionIdsForPrivateLoad(incognitoOptInExtensionIds),
    )
    const window = createPrivateBrowsingWindowForProfile(profile, request)
    return {
      opened: true,
      windowId: window.id,
      profile,
    }
  } catch (error) {
    return {
      opened: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function openPwaAppWindow(
  request: PwaOpenAppWindowRequest,
  sourceWindow: BrowserWindow | null = null,
): PwaOpenAppWindowResponse {
  const url = String(request?.url || '').trim()
  if (!url) return { opened: false }
  const sourceProfileId = sourceWindow
    ? profileWindowManager.getWindowProfileId(sourceWindow.id)
    : null
  const profileId = resolveProfileId(request.profileId ?? sourceProfileId ?? undefined)
  const window = createAndRegisterManagedWindow({
    profileId,
    beforeLoad: (createdWindow) => {
      pwaWindowContexts.set(createdWindow.id, {
        appId: String(request.appId || ''),
        backgroundColor: request.backgroundColor,
        manifestId: request.manifestId,
        mode: 'pwa',
        name: request.name,
        scope: request.scope,
        themeColor: request.themeColor,
        url,
      })
      createdWindow.once('closed', () => {
        pwaWindowContexts.delete(createdWindow.id)
      })
    },
  })
  sendOpenUrlInTab(window, { url })
  return { opened: true, windowId: window.id }
}

async function waitForRestoredBrowserWindowExtensions(
  profileId: string,
  restoredWindows: BrowserShellProfileWindowSession[],
): Promise<void> {
  const profile = profileRegistry.getProfile(profileId)
  if (profile?.partition) {
    try {
      const waitResult = await waitForRestoredExtensionTabsReady(
        session.fromPartition(profile.partition),
        restoredWindows,
      )
      if (waitResult.extensionIds.length > 0) {
        const logPayload = {
          profileId,
          partition: profile.partition,
          extensionIds: waitResult.extensionIds,
          loadedExtensionIds: waitResult.loadedExtensionIds,
          missingExtensionIds: waitResult.missingExtensionIds,
          ready: waitResult.ready,
          timedOut: waitResult.timedOut,
          waitedMs: waitResult.waitedMs,
          ...(waitResult.error ? { error: waitResult.error } : {}),
        }
        if (waitResult.ready) {
          console.info('[browser-shell:extensions] restored extension tabs ready before native restore', logPayload)
        } else {
          console.warn('[browser-shell:extensions] restored extension tabs not ready before native restore', logPayload)
        }
      }
    } catch (error) {
      console.warn('[browser-shell:extensions] restored extension tab readiness check failed', {
        profileId,
        partition: profile.partition,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

function reserveBrowserSessionRestore(roots: Array<{ profileId: string; sessionId: string }>): void {
  getSpaceSessionRouter().reserveRestore(roots.flatMap(root => {
    const space = spaceRegistry.spaceForSession(root.profileId, root.sessionId)
    return space ? [{ ...root, spaceId: space.id }] : []
  }))
}

type StartupRestoredWindow = { profileId: string; sessionId: string }

async function restoreProfileBrowserWindows(
  profileId: string,
  restoredWindows: BrowserShellProfileWindowSession[],
  alreadyRestored?: StartupRestoredWindow,
): Promise<number> {
  startupDebug('main:restore-profile-windows:start', {
    profileId,
    restoredWindowCount: restoredWindows.length,
    restoredWindowIds: restoredWindows.map((window) => window.id),
  })
  await waitForRestoredBrowserWindowExtensions(profileId, restoredWindows)
  for (const [index, restoredWindow] of restoredWindows.entries()) {
    if (alreadyRestored?.profileId === profileId && alreadyRestored.sessionId === restoredWindow.id) continue
    startupDebug('main:restore-profile-windows:create-window', {
      profileId,
      index,
      restoredWindowId: restoredWindow.id,
      tabCount: restoredWindow.tabs.length,
      activeTabId: restoredWindow.activeTabId,
      hasWindowState: Boolean(restoredWindow.window),
    })
    createAndRegisterManagedWindow({
      browserTabSessionWindow: {
        version: 3,
        tabs: restoredWindow.tabs,
        groups: restoredWindow.groups,
        activeTabId: restoredWindow.activeTabId,
        ...(restoredWindow.layout ? { layout: restoredWindow.layout } : {}),
        ...(restoredWindow.window ? { window: restoredWindow.window } : {}),
      },
      profileId,
      tabSessionWindowId: restoredWindow.id,
    })
  }
  startupDebug('main:restore-profile-windows:end', {
    profileId,
    restoredWindowCount: restoredWindows.length,
  })
  return restoredWindows.length
}

async function restoreUpdateRestartBrowserWindows(alreadyRestored?: StartupRestoredWindow): Promise<boolean> {
  startupDebug('main:restore-update-restart:start')
  const intent = consumeUpdateRestartRestoreIntent(readLastActiveSpace())
  if (!intent) {
    startupDebug('main:restore-update-restart:no-intent')
    return false
  }

  let restoredCount = 0
  const windowsByProfileId = new Map<string, BrowserShellProfileWindowSession[]>()
  startupDebug('main:restore-update-restart:intent', {
    windowIntentCount: intent.windows.length,
    createdAt: intent.createdAt,
  })
  for (const windowIntent of intent.windows) {
    if (!profileIdShouldPersistBrowserState(windowIntent.profileId)) continue
    if (!profileRegistry.getProfile(windowIntent.profileId)) continue
    const restoredWindow: BrowserShellProfileWindowSession = {
      id: windowIntent.tabSessionWindowId,
      updatedAt: intent.createdAt,
      tabs: windowIntent.snapshot.tabs,
      groups: windowIntent.snapshot.groups,
      activeTabId: windowIntent.snapshot.activeTabId,
      ...(windowIntent.snapshot.layout ? { layout: windowIntent.snapshot.layout } : {}),
      ...(windowIntent.snapshot.window ? { window: windowIntent.snapshot.window } : {}),
    }
    windowsByProfileId.set(windowIntent.profileId, [
      ...(windowsByProfileId.get(windowIntent.profileId) ?? []),
      restoredWindow,
    ])
  }

  const roots = [...windowsByProfileId].flatMap(([profileId, windows]) => windows.flatMap(window => {
    const space = spaceRegistry.spaceForSession(profileId, window.id)
    return space ? [{ profileId, spaceId: space.id, sessionId: window.id }] : []
  }))
  const lastRoot = roots.at(-1)
  const recoverySpace = lastRoot && spaceRegistry.get(lastRoot.spaceId)
  if (recoverySpace) {
    const additional = getSpaceSessionRouter().additionalStartupRoots(recoverySpace, roots)
    if (additional.length) {
      // An update intent can omit a saved selected-Space session. Restore its
      // actual snapshot; only a never-visited Space needs an empty placeholder.
      const saved = readTabSessionProfile(recoverySpace.profileId, true)
      windowsByProfileId.set(recoverySpace.profileId, [
        ...additional.map(root => saved?.windows.find(window => window.id === root.sessionId)
          ?? { id: root.sessionId, updatedAt: 0, tabs: [], groups: [], activeTabId: null }),
        ...(windowsByProfileId.get(recoverySpace.profileId) ?? []),
      ])
    }
  }
  reserveBrowserSessionRestore([...windowsByProfileId].flatMap(([profileId, windows]) =>
    windows.map(window => ({ profileId, sessionId: window.id }))))
  for (const [profileId, restoredWindows] of windowsByProfileId) {
    restoredCount += await restoreProfileBrowserWindows(profileId, restoredWindows, alreadyRestored)
  }
  startupDebug('main:restore-update-restart:end', {
    restoredCount,
    profileCount: windowsByProfileId.size,
  })
  return restoredCount > 0
}

async function restoreInitialBrowserWindows(
  options: { seedGettingStartedTabs?: boolean; alreadyRestored?: StartupRestoredWindow } = {},
): Promise<boolean> {
  startupDebug('main:restore-initial-windows:start')
  if (await restoreUpdateRestartBrowserWindows(options.alreadyRestored)) {
    startupDebug('main:restore-initial-windows:used-update-restart')
    return false
  }

  const lastSpace = readLastActiveSpace()
  const selectedSpace = spaceForInitialBrowserWindow(spaceRegistry.list(), lastSpace, resolveProfileId())
  if (!selectedSpace) throw new Error('No initial Space is available.')
  const profileId = selectedSpace.profileId
  const restoredWindows = readTabSessionWindows(profileId)
    .filter(window => spaceRegistry.spaceForSession(profileId, window.id)?.id === selectedSpace.id)
  const roots = restoredWindows.map(window => ({ profileId, spaceId: selectedSpace.id, sessionId: window.id }))
  const additionalRoots = getSpaceSessionRouter().additionalStartupRoots(selectedSpace, roots)
  if (additionalRoots.length) {
    const saved = readTabSessionProfile(profileId, true)
    restoredWindows.unshift(...additionalRoots.map(root => saved?.windows.find(window => window.id === root.sessionId)
      ?? { id: root.sessionId, updatedAt: 0, tabs: [], groups: [], activeTabId: null }))
  }
  reserveBrowserSessionRestore(restoredWindows.map(window => ({ profileId, sessionId: window.id })))
  startupDebug('main:restore-initial-windows:profile-state', {
    profileId,
    restoredWindowCount: restoredWindows.length,
    restoredWindowIds: restoredWindows.map((window) => window.id),
  })
  if (restoredWindows.length === 0) {
    if (options.alreadyRestored?.profileId === profileId) return false
    startupDebug('main:restore-initial-windows:create-default-window', {
      profileId,
      seedGettingStartedTabs: options.seedGettingStartedTabs === true,
    })
    const sessionId = spaceRegistry.newWindowSessionId(selectedSpace.id)
    reserveBrowserSessionRestore([{ profileId, sessionId }])
    createAndRegisterManagedWindow({
      profileId,
      spaceId: selectedSpace.id,
      tabSessionWindowId: sessionId,
      ...(options.seedGettingStartedTabs
        ? { browserTabSessionWindow: withGettingStartedTabGroup() }
        : {}),
    })
    startupDebug('main:restore-initial-windows:end-default-window', {
      profileId,
    })
    return options.seedGettingStartedTabs === true
  }

  const gettingStartedWindowIndex = options.seedGettingStartedTabs
    ? restoredWindows.length - 1
    : -1
  await restoreProfileBrowserWindows(
    profileId,
    restoredWindows.map((window, index) => {
      if (index !== gettingStartedWindowIndex) return window
      const snapshot = withGettingStartedTabGroup({
        version: 3,
        tabs: window.tabs,
        groups: window.groups,
        activeTabId: window.activeTabId,
        ...(window.layout ? { layout: window.layout } : {}),
        ...(window.window ? { window: window.window } : {}),
      })
      return {
        ...window,
        tabs: snapshot.tabs,
        groups: snapshot.groups,
        activeTabId: snapshot.activeTabId,
        ...(snapshot.layout ? { layout: snapshot.layout } : {}),
      }
    }),
    options.alreadyRestored,
  )
  startupDebug('main:restore-initial-windows:end-restored-windows', {
    profileId,
    restoredWindowCount: restoredWindows.length,
    seededGettingStartedTabs: options.seedGettingStartedTabs === true,
  })
  return options.seedGettingStartedTabs === true
}

function requestTabSessionFlush(window: BrowserWindow): Promise<{ result: TabSessionFlushResult; declineReason?: string }> {
  if (window.isDestroyed() || window.webContents.isDestroyed()) return Promise.resolve({ result: 'closed' })
  if (browserWindowRuntimes.has(window.id)) {
    const persistence = nativeWindowPersistence.get(window.id)
    if (!persistence) return Promise.resolve({ result: 'declined', declineReason: 'native-policy-unavailable' })
    return persistence.flush().then(() => ({ result: 'flushed' as const }), error => {
      console.error('[browser-shell] Final native session capture failed', error)
      return { result: 'declined' as const, declineReason: 'native-capture-failed' }
    })
  }
  // Explicit unmanaged window kinds retain their own persistence lifecycle.
  const contents = window.webContents
  const requestId = `update-restart-${window.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`

  return new Promise((resolve) => {
    let settled = false
    const finish = (result: TabSessionFlushResult, declineReason?: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      ipcMain.removeListener(TAB_SESSION_FLUSH_COMPLETE_CHANNEL, onFlushComplete)
      resolve(declineReason ? { result, declineReason } : { result })
    }
    const onFlushComplete = (event: IpcMainEvent, payload: unknown): void => {
      if (event.sender !== contents) return
      if (!payload || typeof payload !== 'object') return
      const record = payload as { requestId?: unknown; ok?: unknown; declineReason?: unknown }
      if (record.requestId !== requestId) return
      const declineReason = typeof record.declineReason === 'string' ? record.declineReason : undefined
      finish(record.ok === true ? 'flushed' : 'declined', record.ok === true ? undefined : declineReason)
    }
    const timeout = setTimeout(() => finish('timeout'), 5_000)
    ipcMain.on(TAB_SESSION_FLUSH_COMPLETE_CHANNEL, onFlushComplete)
    try {
      contents.send(TAB_SESSION_FLUSH_REQUEST_EVENT, requestId)
    } catch {
      finish('send-failed')
    }
  })
}

/** `trigger` names the final flushes whose misses are reported. */
async function flushTabSessionForWindow(window: BrowserWindow, trigger?: 'quit' | 'update-restart'): Promise<boolean> {
  const startedAt = performance.now()
  const shellMounted = window.isDestroyed() || window.webContents.isDestroyed()
    || hasNativeBrowserShellMounted(window.webContents)
  const { result, declineReason } = await requestTabSessionFlush(window)
  if (trigger) {
    reportTabSessionFlushResult(result, {
      trigger,
      shellMounted,
      elapsedMs: performance.now() - startedAt,
      uptimeSeconds: process.uptime(),
      ...(declineReason ? { declineReason } : {}),
    })
  }
  return result === 'flushed'
}

async function prepareUpdateRestartBrowserRestore(targetVersion?: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  recordUpdateRestartReadiness('prepare', { targetVersion })
  clearUpdateRestartRestoreIntent()
  const windows = BrowserWindow.getAllWindows()
    .filter((window) => !window.isDestroyed() && shouldPersistWindowTabSession(window))
    .map((window) => ({
      window,
      profileId: profileWindowManager.getWindowProfileId(window.id),
    }))
    .filter((entry): entry is { window: BrowserWindow; profileId: string } =>
      Boolean(entry.profileId && profileIdShouldPersistBrowserState(entry.profileId)))

  if (windows.length === 0) return

  const flushed = await Promise.all(windows.map(({ window }) => flushTabSessionForWindow(window, 'update-restart')))
  signal?.throwIfAborted()
  recordUpdateRestartReadiness('flushed', { windowCount: windows.length, success: flushed.every(Boolean) })
  if (flushed.some(ok => !ok)) {
    reportTabSessionFailure('flush', 'failed')
    // The single restart warning already covers unsaved changes. Preserve the
    // latest available snapshots even when a Space cannot acknowledge a flush.
  }

  const skipped = { inactive: 0, withoutSessionId: 0, withoutSnapshot: 0 }
  const restoreWindows = windows
    // Their native sessions were flushed above and remain available for lazy
    // restoration. Do not turn hidden Spaces into extra visible update windows.
    .filter(({ window }) => {
      if (!profileSpaces.isInactive(window)) return true
      skipped.inactive++
      return false
    })
    .map(({ window, profileId }) => {
      const tabSessionWindowId = getTabSessionWindowId(window.id)
      if (!tabSessionWindowId) { skipped.withoutSessionId++; return null }
      const snapshot = readTabSessionSnapshot(profileId, tabSessionWindowId)
      if (!snapshot) { skipped.withoutSnapshot++; return null }
      return { profileId, tabSessionWindowId, snapshot }
    })
    .filter((entry): entry is {
      profileId: string
      tabSessionWindowId: string
      snapshot: BrowserShellTabSessionSnapshot
    } => Boolean(entry))

  const intentWritten = writeUpdateRestartRestoreIntent(restoreWindows, { targetVersion, activeSpaceId: readLastActiveSpace() })
  recordUpdateRestartReadiness('intent-written', { windowCount: restoreWindows.length, success: intentWritten })
  if (intentWritten) return
  if (restoreWindows.length === 0) {
    // Nothing to name in the intent (windows already closing, inactive, or never
    // saved). Their sessions were flushed above, so the relaunch falls back to the
    // normal startup restore and no tabs are lost. Not a persistence failure.
    logUpdateRestartIntentEmpty({ windowCount: windows.length, ...skipped })
    return
  }
  reportTabSessionFailure('write', 'failed', { windowCount: restoreWindows.length })
  throw new Error('Radius could not save the restart session. Nothing was closed.')
}

// Confirmed updates destroy every backing window as well as its presentation
// host. No native vote quorum or beforeunload prompt may hold this handoff open.
const updateRestartWindowClose = new UpdateRestartWindowClose(() => BrowserWindow.getAllWindows())

function armUpdateRestartWindowCloseGuard(): () => void {
  const generation = ++updateRestartCloseGeneration
  updateRestartWindowCloseGuarded = true
  // Explicit restart consent bypasses the ordinary quit transaction entirely;
  // enrolling Spaces here would reintroduce a quorum and another unload prompt.
  return () => {
    if (generation !== updateRestartCloseGeneration) return
    updateRestartWindowCloseGuarded = false
    ++updateRestartCloseGeneration
    cancelProfileSurfaceClosePasses()
    appQuitPresentation.cancel()
    // Disarming with windows still open means one of them stayed open.
    updateRestartWindowClose.cancelled()
  }
}

function restoreRecentlyClosedWindowEntry(
  profileId: string | null,
  entry: BrowserShellRecentlyClosedWindowEntry,
): { windowId: number } | null {
  const snapshot = tabSessionSnapshotForProfileWindow({
    version: 3,
    windows: [entry.window],
    lastActiveWindowId: entry.window.id,
  }, entry.window.id)
  if (!snapshot) return null

  const window = createAndRegisterManagedWindow({
    browserTabSessionWindow: snapshot,
    profileId: profileId ?? undefined,
    tabSessionWindowId: entry.window.id,
  })
  return { windowId: window.id }
}


function getBrowserDisplayName(): string {
  const configuredName = String(process.env.BROWSER_SHELL_BROWSER_NAME || '').trim()
  if (configuredName && configuredName !== 'Dia') return configuredName

  const appName = String(app.getName() || app.name || '').trim()
  if (appName === BROWSER_SHELL_APP_NAME) return appName
  if (appName && appName !== 'Electron' && appName !== 'browser-shell' && appName !== 'radiusbrowser' && appName !== 'Dia') {
    return appName
  }
  return BROWSER_SHELL_APP_NAME
}

async function confirmInstallExtension(
  sourceWindow: BrowserWindow | null,
  request: BrowserShellExtensionInstallConfirmRequest,
): Promise<BrowserShellExtensionInstallConfirmResponse> {
  if (!app.isPackaged) {
    const autoConfirm = process.env.BROWSER_SHELL_AUTO_CONFIRM_EXTENSION_INSTALL?.trim()
    if (autoConfirm === '1') return { install: true }
    if (autoConfirm === '0') return { install: false }
  }

  const appName = getBrowserDisplayName()
  return showExtensionInstallDialog(sourceWindow, request, appName)
}

async function createProfileFromPrompt(name: string): Promise<string> {
  const profile = createProfile({ name })
  broadcastProfilesUpdated()
  await prepareProfileBuiltIns(profile)
  // Profiles own sign-ins. They become visible browser Spaces only when the
  // user chooses them for a new Space or reassigns an existing one.
  refreshApplicationMenu()
  refreshSettingsWindow({ profileId: profile.id, section: 'profiles' })
  broadcastProfilesUpdated()
  return profile.id
}

async function renameProfileFromSettings(profileId: string, name: string): Promise<string> {
  const profile = profileRegistry.renameProfile(profileId, name)
  if (!profile) {
    throw new Error('Unable to rename profile.')
  }

  refreshApplicationMenu()
  refreshSettingsWindow({ profileId: profile.id, section: 'profiles' })
  broadcastProfilesUpdated()
  return profile.id
}

async function setDefaultProfileFromSettings(profileId: string): Promise<string> {
  const profile = profileRegistry.setDefaultProfile(profileId)
  if (!profile) {
    throw new Error('Unable to make this the default profile.')
  }

  refreshApplicationMenu()
  refreshSettingsWindow({ profileId: profile.id, section: 'profiles' })
  broadcastProfilesUpdated()
  return profile.id
}

async function setProfileColorFromSettings(profileId: string, color: string): Promise<string> {
  const profile = profileRegistry.setProfileColor(profileId, color)
  if (!profile) {
    throw new Error('Unable to update profile color.')
  }

  refreshSettingsWindow({ profileId: profile.id, section: 'profiles' })
  broadcastProfilesUpdated()
  return profile.id
}

let deletingProfileId: string | null = null
async function deleteProfileFromSettings(profileId: string): Promise<string | null> {
  const savedSessions = readTabSessionProfile(profileId)?.windows ?? []
  const deleted = profileRegistry.getProfile(profileId)
  const fallbackProfileId = await deleteProfileAndSpaces(profileId, {
    profiles: () => profileRegistry.listProfiles().filter(profile => !profile.offTheRecord),
    spaces: () => spaceRegistry.list(),
    begin: spaceIds => {
      if (deletingProfileId || deletingSpaceIds.size) throw new Error('A Profile or Space is already being deleted. Try again when it finishes.')
      deletingProfileId = profileId
      for (const id of spaceIds) deletingSpaceIds.add(id)
      return () => { deletingProfileId = null; for (const id of spaceIds) deletingSpaceIds.delete(id) }
    },
    createFallback: profile => spaceRegistry.create({ profileId: profile.id, name: profile.name.slice(0, 80), color: 'graphite' }),
    prepareFallback: async (deletedProfileId, fallback) => {
      const activeWindows = new Map(profileWindowManager.getWindowsForProfile(deletedProfileId)
        .filter(window => !window.isDestroyed() && getWindowContext(window).mode === 'browser')
        .map(window => { const active = activeProfileSpaceWindow(window); return [active.id, active] as const }))
      for (const active of activeWindows.values()) {
        if (profileWindowManager.getWindowProfileId(active.id) !== deletedProfileId) continue
        // This transaction already owns the deletion lock. Switch directly,
        // retaining the physical host instead of opening/closing profile windows.
        await profileSpaces.switchTo(active, fallback.id)
      }
    },
    windows: id => profileWindowManager.getWindowsForProfile(id).filter(window => !window.isDestroyed()),
    closeMember: window => closeProfileSpaceMember(window),
    removeSpaces: (id, expectedIds) => spaceRegistry.removeProfileSpaces(id, expectedIds),
    removeProfile: id => {
      if (!profileRegistry.removeProfile(id)) throw new Error('Unable to delete that profile.')
    },
    cleanup: (id, spaceIds) => {
      for (const saved of savedSessions) removeTabSessionWindow(id, saved.id)
      for (const spaceId of spaceIds) {
        for (const saved of savedSessions) getSpaceSessionRouter().forget({ profileId: id, spaceId, sessionId: saved.id })
        getSpaceDownloadSettings().set(spaceId, null)
      }
    },
  })
  // A vetoed window close returns the same Profile, still present.
  if (deleted && !profileRegistry.getProfile(profileId)) forgetDeletedProfileImports(deleted)
  refreshNativeProfileSpaces()
  refreshApplicationMenu()
  refreshSettingsWindow({ profileId: fallbackProfileId, section: 'profiles' })
  broadcastProfilesUpdated()
  return fallbackProfileId
}

function splitSettingsPreferenceUpdates(
  updates: unknown,
): {
  plainPreferences: Partial<NativeSettingsPreferences>
  updateChannel?: string
} {
  if (!updates || typeof updates !== 'object') {
    return { plainPreferences: {} }
  }

  const { updateChannel, ...plainPreferences } = updates as Partial<NativeSettingsPreferences>
  return {
    plainPreferences,
    updateChannel: typeof updateChannel === 'string' ? updateChannel : undefined,
  }
}

async function applySettingsPreferenceUpdates(updates: unknown): Promise<NativeSettingsPreferences> {
  const { plainPreferences, updateChannel } = splitSettingsPreferenceUpdates(updates)

  if (Object.keys(plainPreferences).length > 0) {
    const { themePreference, ...remainingPreferences } = plainPreferences
    if (
      themePreference === 'system'
      || themePreference === 'light'
      || themePreference === 'dark'
    ) {
      setAppearancePreference(themePreference)
    }
    if (Object.keys(remainingPreferences).length > 0) {
      updateNativeSettingsPreferences(remainingPreferences)
    }
    handleSettingsPreferenceSideEffects(plainPreferences)
  }
  if (updateChannel) {
    await setBrowserShellUpdateChannel(updateChannel, { showNativePrompt: false })
  }

  return getNativeSettingsPreferences()
}

async function deleteBrowserSpace(spaceId: string): Promise<void> {
  if (deletingSpaceIds.size) throw new Error('A Space is already being deleted. Try again when it finishes.')
  const space = spaceRegistry.get(spaceId)
  if (!space || !spaceRegistry.canRemove(spaceId)) throw new Error('Keep at least one Space in Radius. Create another Space first.')
  const sessions = (readTabSessionProfile(space.profileId)?.windows ?? [])
    .filter(saved => spaceRegistry.spaceForSession(space.profileId, saved.id)?.id === spaceId)
  deletingSpaceIds.add(spaceId)
  try {
    const windows = BrowserWindow.getAllWindows().filter(window => !window.isDestroyed() && spaceForWindow(window)?.id === spaceId)
    for (const window of windows) {
      if (!window.isDestroyed() && !await closeProfileSpaceMember(window)) return
    }
    // Commit only after every native close accepted; the Profile partition remains intact.
    spaceRegistry.remove(spaceId)
    for (const saved of sessions) {
      removeTabSessionWindow(space.profileId, saved.id)
      getSpaceSessionRouter().forget({ profileId: space.profileId, spaceId, sessionId: saved.id })
    }
    getSpaceDownloadSettings().set(spaceId, null)
  } finally { deletingSpaceIds.delete(spaceId) }
}

function registerSettingsHandlers(): void {
  ipcMain.handle(SETTINGS_OPEN_CHANNEL, (_event, options) => {
    return openSettingsWindow(options)
  })

  ipcMain.handle(SETTINGS_GET_PREFERENCES_CHANNEL, () => {
    return getSettingsPreferencesPayload()
  })

  // Synchronous twin of get-preferences for renderer boot: a fresh
  // webContents reads this before its first paint so composer identity
  // (default model/effort/permissions) never flashes the hardcoded
  // fallback while the async payload is in flight. returnValue must be
  // set on every path or the sending renderer blocks forever.
  ipcMain.on(SETTINGS_GET_PREFERENCES_SYNC_CHANNEL, (event) => {
    try {
      event.returnValue = getSettingsPreferencesPayload()
    } catch {
      event.returnValue = null
    }
  })

  ipcMain.handle(SETTINGS_UPDATE_PREFERENCES_CHANNEL, async (_event, updates) => {
    const result = await applySettingsPreferenceUpdates(updates)
    const payload = getSettingsPreferencesPayload()
    notifySettingsPreferenceChanges(payload)
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(SETTINGS_PREFERENCES_UPDATED_EVENT, payload)
        // The macOS traffic-light position is owned by AppKit, so we
        // can't move it from the renderer. Push the new layout's
        // origin into every live window here so toggling Settings →
        // Tabs → Sidebar reflows the lights immediately, in lockstep
        // with the renderer's chrome change.
        applyTrafficLightPositionForWindowContext(window, result.tabLayout)
      }
    }
    return payload
  })

  ipcMain.handle(SETTINGS_SET_DEFAULT_CHAT_MODEL_CHANNEL, (_event, model) => {
    if (typeof model !== 'string') return getSettingsPreferencesPayload()
    setNativeDefaultChatModel(model)
    return getSettingsPreferencesPayload()
  })

  ipcMain.handle(SETTINGS_RECORD_CHAT_RUNTIME_USE_CHANNEL, (_event, payload) => {
    const projectPath = typeof payload?.projectPath === 'string' ? payload.projectPath : null
    recordNativeChatRuntimeUse(projectPath, payload?.selection)
    return getSettingsPreferencesPayload()
  })

  ipcMain.handle(SETTINGS_SET_DEFAULT_CHAT_EFFORT_CHANNEL, (_event, effort) => {
    if (isPiCodexIntelligenceLevel(effort)) setNativeDefaultChatEffort(effort)
    return getSettingsPreferencesPayload()
  })

  ipcMain.handle(SETTINGS_SET_DEFAULT_CHAT_PERMISSIONS_CHANNEL, (_event, permissionMode) => {
    const setting = agentPermissionSettingFromPermissionMode(permissionMode)
    if (setting) setNativeDefaultChatPermissions(setting)
    return getSettingsPreferencesPayload()
  })

  ipcMain.handle(BROWSER_KEYBINDINGS_GET_SNAPSHOT_CHANNEL, () => {
    return getBrowserKeybindingsSnapshot()
  })

  ipcMain.handle(BROWSER_KEYBINDINGS_SET_SHORTCUT_CHANNEL, (_event, request) => {
    const commandId = typeof request?.commandId === 'string' ? request.commandId : ''
    const accelerator = request?.accelerator === null
      ? null
      : typeof request?.accelerator === 'string'
        ? request.accelerator
        : undefined
    if (accelerator === undefined) {
      throw new Error('Missing keybinding accelerator.')
    }
    return setKeybindingOverride(commandId, accelerator)
  })

  ipcMain.handle(BROWSER_KEYBINDINGS_RESET_SHORTCUT_CHANNEL, (_event, commandId) => {
    return resetKeybinding(commandId)
  })

  ipcMain.handle(BROWSER_KEYBINDINGS_RESET_ALL_CHANNEL, () => {
    return resetAllKeybindings()
  })

  ipcMain.handle(BROWSER_KEYBINDINGS_SET_CONFLICT_POLICY_CHANNEL, (_event, request) => {
    const commandId = typeof request?.commandId === 'string' ? request.commandId : ''
    return setKeybindingConflictPolicy(commandId, request?.policy)
  })

  ipcMain.on(BROWSER_KEYBINDINGS_GET_CONTENTVIEW_PRELOAD_PATH_CHANNEL, (event) => {
    event.returnValue = getContentViewKeybindingsPreloadPath()
  })

  ipcMain.handle(BROWSER_SHORTCUT_RUN_CHANNEL, (event, request) => {
    const id = typeof request === 'string'
      ? request
      : typeof request?.id === 'string'
        ? request.id
        : ''
    const targetWindow = BrowserWindow.fromWebContents(event.sender)
    if (!id || !targetWindow || targetWindow.isDestroyed() || !getBrowserKeybindingsSnapshot().commands.some(command => command.id === id)) return false
    if (typeof request?.targetTabId === 'number') {
      const active = nativeActiveTabForClose(nativeTabsForCloseShortcut(targetWindow as BrowserWindowWithNativeTabs))
      if (nativeTabHandleId(active ?? undefined) !== request.targetTabId) return false
    }
    const source = request && typeof request === 'object' && request.source === 'keyboard'
      ? 'keyboard'
      : 'menu'
    runBrowserShortcut(id as BrowserShortcutId, { source, targetWindow, targetTabId: request?.targetTabId })
    return true
  })

  ipcMain.handle(
    NATIVE_ACTIVE_TAB_CLOSE_FAST_CHANNEL,
    (event, request: NativeActiveTabCloseFastRequest): NativeActiveTabCloseFastResult =>
      closeNativeActiveTabFastForSender(event.sender, request),
  )

  ipcMain.on(BROWSER_TAB_SHORTCUT_FOCUS_SET_CHANNEL, (event, rawState) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || window.isDestroyed()) return
    const state = rawState && typeof rawState === 'object'
      ? rawState as BrowserTabShortcutFocusState
      : {}
    setBrowserTabShortcutFocusState(window, state)
  })

  ipcMain.handle(BROWSER_SHELL_FOCUS_HOST_CHANNEL, (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || window.isDestroyed() || event.sender.isDestroyed()) return false
    // The runtime can be hidden behind a presentation-only host. Only the
    // selected runtime may move focus within that already-focused host;
    // never activate a background app or let an inactive Space steal focus.
    if (activeProfileSpaceWindow(window) !== window) return false
    const host = profileSpaceHost(window)
    if (host.isDestroyed() || !host.isFocused()) return false
    event.sender.focus()
    return true
  })

  ipcMain.handle(BROWSER_SHELL_TEST_FOCUS_WINDOW_CHANNEL, (event) => {
    if (app.isPackaged || process.env.BSHELL_TEST_BRIDGE !== '1') return false
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || window.isDestroyed()) return false
    app.focus({ steal: true })
    window.show()
    window.moveTop()
    window.focus()
    return window.isFocused()
  })

  ipcMain.handle(BROWSER_SHELL_TEST_IS_WINDOW_FOCUSED_CHANNEL, (event) => {
    if (app.isPackaged || process.env.BSHELL_TEST_BRIDGE !== '1') return false
    const window = BrowserWindow.fromWebContents(event.sender)
    return Boolean(window && !window.isDestroyed() && window.isFocused())
  })

  onKeybindingsChanged(() => {
    refreshApplicationMenu()
    refreshSettingsWindow({
      profileId: profileWindowManager.getFocusedWindowProfileId() ?? undefined,
    })
    broadcastKeybindingsUpdated()
    publishNativeProfileSpaces()
  })
}

const BROWSER_SHELL_DEBUG_LOG_PORT = Number(process.env.RADIUS_DEBUG_LOG_PORT || 0)
const CHAT_SEND_DEBUG_ENABLED =
  process.env.RADIUS_CHAT_DEBUG === '1' ||
  process.env.RADIUS_CHAT_SEND_DEBUG === '1'

let workOSAuthRoutingReady = false
const pendingWorkOSAuthCallbackUrls: string[] = []
let browserShellDebugLogServer: Server | null = null
const browserShellDebugLogEvents: Array<{
  timestamp: string
  payload: BrowserShellDebugLogPayload
}> = []

function recordBrowserShellDebugLog(payload: BrowserShellDebugLogPayload): void {
  const entry = {
    timestamp: new Date().toISOString(),
    payload,
  }
  browserShellDebugLogEvents.push(entry)
  if (browserShellDebugLogEvents.length > 1000) browserShellDebugLogEvents.shift()
}

function recordChatSendDebugEvent(event: string, detail: Record<string, unknown> = {}): void {
  if (!CHAT_SEND_DEBUG_ENABLED) return
  console.info('[browser-shell:chat-send-debug]', event, detail)
}

function summarizeChatTurnStartRequest(request: BrowserShellChatTurnStartRequest): Record<string, unknown> {
  const messages = request.request.messages ?? []
  const lastMessage = messages[messages.length - 1]
  const attachments = (request.request as { attachments?: unknown; imageAttachments?: unknown })
  const lastTextLength = (lastMessage?.parts ?? []).reduce((total, part) => {
    if (!part || typeof part !== 'object') return total
    const typed = part as { type?: unknown; text?: unknown }
    return total + (typed.type === 'text' && typeof typed.text === 'string' ? typed.text.length : 0)
  }, 0)
  return {
    requestId: request.requestId,
    conversationId: request.conversationId,
    sessionId: request.sessionId,
    scopeId: request.context.identity.scopeId,
    cwdPath: request.context.identity.cwdPath ?? null,
    projectPath: request.context.identity.projectPath ?? null,
    provider: request.context.runtime.provider,
    model: request.context.runtime.model,
    credentialSource: request.context.runtime.credentialSource ?? null,
    intelligenceLevel: request.context.runtime.intelligenceLevel,
    speed: request.context.runtime.speed,
    agentExecutionMode: request.context.runtime.agentExecutionMode,
    messageCount: messages.length,
    lastRole: lastMessage?.role ?? null,
    lastTextLength,
    attachmentCount: Array.isArray(attachments.attachments) ? attachments.attachments.length : 0,
    imageAttachmentCount: Array.isArray(attachments.imageAttachments) ? attachments.imageAttachments.length : 0,
  }
}

app.on('open-url', (event, url) => {
  event.preventDefault()
  if (isWorkOSAuthCallbackUrl(url)) {
    openWorkOSAuthCallbackUrl(url)
    return
  }
  if (handleExternalFileOpenUrl(url, { openUrlInProfile, resolveProfileId: resolveExternalLinkProfileId })) {
    return
  }
  handleDefaultBrowserOpenUrl(url, { openUrlInProfile, resolveProfileId: resolveExternalLinkProfileId })
})

if (process.platform === 'darwin') {
  app.on('open-file', (event, filePath) => {
    event.preventDefault()
    handleExternalFileOpen(filePath, { openUrlInProfile, resolveProfileId: resolveExternalLinkProfileId })
  })
}

function openWorkOSAuthCallbackUrl(url: string): void {
  if (!isWorkOSAuthCallbackUrl(url)) return
  if (!shouldHandleWorkOSAuthOpenUrlCallback(url)) return
  if (!app.isReady() || !workOSAuthRoutingReady) {
    if (!pendingWorkOSAuthCallbackUrls.includes(url)) {
      pendingWorkOSAuthCallbackUrls.push(url)
    }
    return
  }

  void handleExternalWorkOSAuthCallbackUrl(url, restoreNativeNuxOAuthCallback)
    .then((result) => {
      if (!result.success && !result.retryExternalUrl && !result.pendingEmailVerification) {
        console.warn('[browser-shell:workos-auth] callback failed:', result.error)
      }
      refreshSettingsWindow({
        profileId: profileWindowManager.getFocusedWindowProfileId() ?? undefined,
      })
    })
    .catch((error) => {
      console.warn('[browser-shell:workos-auth] failed to handle callback:', error)
    })
}

function startWorkOSAuthCallbackRouting(): void {
  if (workOSAuthRoutingReady) return
  workOSAuthRoutingReady = true
  const urls = pendingWorkOSAuthCallbackUrls.splice(0)
  for (const url of urls) {
    openWorkOSAuthCallbackUrl(url)
  }
}

function extractWorkOSAuthCallbackUrlsFromArgv(argv: readonly string[]): string[] {
  return argv.filter(isWorkOSAuthCallbackUrl)
}

function registerBrowserShellDebugLogHandlers(): void {
  // The buffer is only readable through the dev-only debug-log server, so skip
  // it otherwise instead of retaining up to 1000 payloads nobody reads.
  const bufferDebugLogs = !app.isPackaged && BROWSER_SHELL_DEBUG_LOG_PORT > 0
  ipcMain.handle(DEBUG_LOG_RECORD_CHANNEL, (_event, payload: BrowserShellDebugLogPayload): boolean => {
    if (bufferDebugLogs) recordBrowserShellDebugLog(payload)
    return true
  })
}

function startBrowserShellDebugLogServer(): void {
  if (app.isPackaged || !BROWSER_SHELL_DEBUG_LOG_PORT || browserShellDebugLogServer) return
  browserShellDebugLogServer = createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? '127.0.0.1'}`)
    if (url.pathname === '/clear') {
      browserShellDebugLogEvents.splice(0, browserShellDebugLogEvents.length)
      response.writeHead(204, {
        'cache-control': 'no-store',
      })
      response.end()
      return
    }
    const runId = url.searchParams.get('runId')
    const events = runId
      ? browserShellDebugLogEvents.filter((entry) => entry.payload.runId === runId)
      : browserShellDebugLogEvents
    const payload = JSON.stringify({
      events,
    }, null, 2)
    response.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    })
    response.end(payload)
  })
  browserShellDebugLogServer.on('listening', () => {
    console.info('[browser-shell:debug-log] listening', {
      port: BROWSER_SHELL_DEBUG_LOG_PORT,
    })
  })
  browserShellDebugLogServer.on('error', (error) => {
    console.warn('[browser-shell:debug-log] failed to listen', {
      port: BROWSER_SHELL_DEBUG_LOG_PORT,
      error: error instanceof Error ? error.message : String(error),
    })
    browserShellDebugLogServer = null
  })
  browserShellDebugLogServer.listen(BROWSER_SHELL_DEBUG_LOG_PORT, '127.0.0.1')
}

function registerPwaHandlers(): void {
  ipcMain.handle(PWA_GET_WINDOW_CONTEXT_CHANNEL, (event) => {
    return getWindowContext(BrowserWindow.fromWebContents(event.sender))
  })
  ipcMain.handle(PWA_CONFIRM_INSTALL_CHANNEL, (event, request: PwaConfirmInstallRequest) => {
    return confirmInstallPwa(BrowserWindow.fromWebContents(event.sender), request)
  })
  ipcMain.handle(PWA_CONFIRM_OPEN_APP_WINDOW_CHANNEL, (event, request: PwaConfirmOpenAppWindowRequest) => {
    return confirmOpenPwaAppWindow(BrowserWindow.fromWebContents(event.sender), request)
  })
  ipcMain.handle(PWA_OPEN_APP_WINDOW_CHANNEL, (event, request: PwaOpenAppWindowRequest) => {
    return openPwaAppWindow(request, BrowserWindow.fromWebContents(event.sender))
  })
}

function registerExtensionInstallHandlers(): void {
  ipcMain.handle(
    EXTENSION_GET_BROWSER_DISPLAY_NAME_CHANNEL,
    (): BrowserShellExtensionBrowserDisplayNameResponse => ({
      browserName: getBrowserDisplayName(),
    }),
  )
  ipcMain.handle(
    EXTENSION_CONFIRM_INSTALL_CHANNEL,
    (event, request: BrowserShellExtensionInstallConfirmRequest) => {
      // A Space's window can be hidden behind its presentation host; attach the
      // dialog to the window the user can see, or it waits offscreen forever.
      const source = BrowserWindow.fromWebContents(event.sender)
      return confirmInstallExtension(source ? profileSpaceHost(source) : null, request)
    },
  )
}

function registerWindowControlHandlers(): void {
  ipcMain.handle(WINDOW_CONTROLS_GET_FULLSCREEN_STATE_CHANNEL, (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    return owner ? profileSpaceHost(owner).isFullScreen() : false
  })

  ipcMain.handle(WINDOW_CONTROLS_SET_TRAFFIC_LIGHTS_VISIBLE_CHANNEL, (event, visible) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return false
    if (activeProfileSpaceWindow(window) !== window) return false
    setTrafficLightVisibility(profileSpaceHost(window), visible !== false)
    return true
  })

}

function registerPagePopupHandlers(): void {
  ipcMain.handle(
    PAGE_POPUP_OPEN_WINDOW_CHANNEL,
    (event, request: BrowserShellOpenPagePopupWindowRequest): BrowserShellOpenPagePopupWindowResponse => {
      return openPagePopupWindow(BrowserWindow.fromWebContents(event.sender), request)
    },
  )
  ipcMain.handle(
    PAGE_POPUP_OPEN_TEST_BROWSER_WINDOW_CHANNEL,
    (event): BrowserShellOpenPagePopupWindowResponse => {
      if (app.isPackaged || process.env.BSHELL_TEST_BRIDGE !== '1') {
        return { opened: false, error: 'test-bridge-disabled' }
      }
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      const profileId = sourceWindow && !sourceWindow.isDestroyed()
        ? profileWindowManager.getWindowProfileId(sourceWindow.id)
        : null
      const window = createAndRegisterManagedWindow({
        profileId: profileId ?? undefined,
        show: true,
      })
      return { opened: true, windowId: window.id }
    },
  )
}

installTextContextMenu()
registerWorkOSAuthProtocol()

const dockUsesAdaptiveBundleIcon = shouldUseAdaptiveBundleIcon({
  isPackaged: app.isPackaged,
  platform: process.platform,
  osRelease: osRelease(),
})

// Electron's DockSetIcon treats null as an empty image, which sets
// NSApp.applicationIconImage to nil and restores the bundle icon. Electron's
// typings only list NativeImage | string, so expose the null form locally.
const dockIconReset: { setIcon(image: Electron.NativeImage | string | null): void } | undefined = app.dock

const updateDockIcon = createAppIconController({
  load: (id) => nativeImage.createFromPath(resolveBrowserShellAssetPath(`app-icons/${id}.png`)),
  apply: (image) => app.dock?.setIcon(image),
  usesBundleIcon: (id) => dockUsesAdaptiveBundleIcon && id === DEFAULT_APP_ICON_ID,
  restoreBundleIcon: () => dockIconReset?.setIcon(null),
})

function applySelectedAppIcon(): void {
  if (process.platform !== 'darwin' || !app.dock) return
  if (!updateDockIcon(getNativeSettingsPreferences().appIcon)) {
    console.warn('[app-icon] Selected artwork unavailable; keeping the default or last valid icon.')
  }
}

// Agent-harness seed hook: when INSPECTOR_HARNESS_IMPORT_CHROME_PROFILE points at
// a Chrome profile dir, import its cookies into the default profile (the one the
// harness agent operates in), record a sentinel, and exit — so the harness can
// build one logged-in seed profile and clone it per worker. Gated on the harness
// flag so it can never run in a normal session.
async function runHarnessChromeCookieSeedIfRequested(): Promise<boolean> {
  const chromeProfilePath = process.env.INSPECTOR_HARNESS_IMPORT_CHROME_PROFILE?.trim()
  if (!chromeProfilePath || process.env.INSPECTOR_AGENT_HARNESS !== '1') return false
  const sentinelPath = join(app.getPath('userData'), '.harness-chrome-import.json')
  try {
    const defaultProfile = ensureDefaultProfile(profileRegistry)
    const [{ importCookiesToProfile }, { getChromiumCookiePathForProfile }] = await Promise.all([
      import('./features/profiles/import/browser-secret-import'),
      import('./features/profiles/import/browser-import-discovery'),
    ])
    const cookieDbPath = getChromiumCookiePathForProfile(chromeProfilePath)
    if (!cookieDbPath) throw new Error(`No Chrome cookie DB found under ${chromeProfilePath}`)
    const result = await importCookiesToProfile({
      sourceBrowser: 'chrome',
      sourceProfilePath: chromeProfilePath,
      cookieDbPath,
      profile: defaultProfile,
    })
    writeFileSync(sentinelPath, JSON.stringify({
      ok: true,
      profileId: defaultProfile.id,
      partition: defaultProfile.partition,
      importedCount: result.importedCount,
      skippedCount: result.skippedCount,
      warnings: result.warnings,
    }, null, 2))
    startupDebug('main:harness-chrome-cookies-imported', {
      importedCount: result.importedCount,
      skippedCount: result.skippedCount,
      warningCount: result.warnings.length,
    })
  } catch (error) {
    writeFileSync(sentinelPath, JSON.stringify({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }, null, 2))
    startupDebug('main:harness-chrome-cookies-failed', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
  return true
}

// Register before readiness/profile bootstrap so every partition is protected
// before its first external navigation, including later-created profiles.
app.on('session-created', (browserSession) => {
  initializeContentBlockingForSkippedOnboarding(
    browserSession,
    process.env[SKIP_STARTUP_NUX_ENV] === '1',
  )
  applyPrivacySecurityDefaults(browserSession)
})

app.whenReady().then(async () => {
  // Resolve interrupted import state before extensions, menus, background
  // imports or any ordinary window-creation route can publish browser state.
  const { recoverSettingsSpaceImports } = await import('./features/settings/import-data/space-import-recovery')
  const { acknowledgeSpaceImportRecovery, spaceImportRecoveryMessage } = await import('./features/settings/import-data/space-import-startup')
  const continueAfterImportRecovery = await acknowledgeSpaceImportRecovery({
    recover: recoverSettingsSpaceImports,
    acknowledge: async issue => {
      const result = await duringNativeModal(() => dialog.showMessageBox({
        type: 'warning',
        ...spaceImportRecoveryMessage(issue),
        buttons: ['Continue with current data', 'Quit'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      }))
      return result.response === 0
    },
  })
  if (!continueAfterImportRecovery) {
    app.quit()
    return
  }
  initializeContentBlockingForSkippedOnboarding(
    session.defaultSession,
    process.env[SKIP_STARTUP_NUX_ENV] === '1',
  )
  applyPrivacySecurityDefaults(session.defaultSession)
  startupDebug('main:when-ready:start', {
    windowCount: BrowserWindow.getAllWindows().length,
  })
  setWorkspaceActivityOwners({
    tabs: browserShellWorktreeTabService,
    setup: browserShellWorktreeSetupService,
    terminal: terminalWorkspaceActivityOwner,
    chat: chatTurnService,
    claude: claudeSessionRuntime,
    projectGit: {
      hasActiveProjectGitChangeWatch,
      closeProjectGitChangeWatches,
    },
  })
  const worktreeDeletionRecovery = await reconcileInterruptedRadiusWorktreeDeletions()
  startupDebug('main:worktree-deletion-reconciled', worktreeDeletionRecovery)
  // Hand edits to ~/.radius/config.toml propagate to
  // open surfaces through the same settings-preferences broadcast.
  let previousConfigPreferences = getNativeSettingsPreferences()
  initRadiusI18n({
    preference: previousConfigPreferences.language,
    systemLocale: getPreferredSystemLocale(),
  })
  watchRadiusSettingsToml(() => {
    const next = getNativeSettingsPreferences()
    const changed = Object.fromEntries(Object.entries(next).filter(([key, value]) =>
      JSON.stringify(previousConfigPreferences[key as keyof NativeSettingsPreferences]) !== JSON.stringify(value),
    )) as Partial<NativeSettingsPreferences>
    previousConfigPreferences = next
    initializeAppearanceController()
    handleSettingsPreferenceSideEffects(changed)
    for (const profile of profileRegistry.listProfiles()) {
      if (!profile.offTheRecord) applyConfiguredContentBlocking(profile.id, session.fromPartition(profile.partition))
    }
    applyConfiguredSecureDns(session.defaultSession, secureDnsModeFromPreferences(getRadiusConfig().read().preferences))
    broadcastSettingsPreferencesUpdated()
    broadcastProfilesUpdated()
  })
  // Browser data of Profiles deleted in an earlier run; their sessions were
  // still open then. Nothing in the current registry is ever touched.
  void removeQueuedProfileStorage(app.getPath('userData'), profileRegistry.listProfiles())
    .catch(() => { console.warn('[profiles] Could not remove a deleted profile’s browser data.') })
  const initialAppearance = initializeAppearanceController()
  onAppearanceSnapshotChanged((snapshot) => {
    updateNativeSettingsAppearance(snapshot)
    broadcastSettingsPreferencesUpdated()
  })
  startupDebug('main:theme-configured', {
    themeSource: nativeTheme.themeSource,
    resolvedTheme: initialAppearance.resolvedTheme,
    revision: initialAppearance.revision,
  })
  applySelectedAppIcon()
  setTelemetrySink(createSentryContentFetchTelemetrySink())
  const hasStoredProfilesBeforeBootstrap = profileRegistry.listProfiles().length > 0
  nuxProfileDebug('bootstrap:before-ensure', () => ({ hasStoredProfilesBeforeBootstrap,
    shouldPlay: shouldPlayNativeNuxOnStartup(false), defaultProfileId: profileRegistry.getDefaultProfileId(),
    profileIds: profileRegistry.listProfiles().map(profile => profile.id) }))
  const bootstrapProfile = ensureDefaultProfile(profileRegistry)
  try {
    if (!hasStoredProfilesBeforeBootstrap && shouldPlayNativeNuxOnStartup(false)) {
      nativeNuxBootstrapStore().own(bootstrapProfile)
    }
    const bootstrapOwnership = nativeNuxBootstrapStore().read()
    nativeNuxImportedProfileIds = bootstrapOwnership?.imports.filter(item =>
      profileRegistry.getProfile(item.id)?.createdAtMs === item.createdAtMs).map(item => item.id) ?? []
    nuxProfileDebug('bootstrap:ready', () => ({ bootstrapProfileId: bootstrapProfile.id,
      record: bootstrapOwnership, importedProfileIds: nativeNuxImportedProfileIds }))
  } catch (error) {
    console.warn('[browser-shell:nux] temporary Profile ownership unavailable; preserving existing profiles', error)
  }
  for (const profile of profileRegistry.listProfiles()) {
    if (!profile.offTheRecord) applyConfiguredContentBlocking(profile.id, session.fromPartition(profile.partition))
  }
  applyConfiguredSecureDns(session.defaultSession, secureDnsModeFromPreferences(getRadiusConfig().read().preferences))
  if (await runHarnessChromeCookieSeedIfRequested()) {
    // Seed-builder run: cookies imported into the default profile and flushed to
    // disk. Quit before opening any window so the harness can clone the seed.
    app.quit()
    return
  }
  enableChromeInternalPagesForAllProfiles(profileRegistry)
  applyHarnessContentBlockingIfRequested()
  applyClientHintHeaderExperimentIfRequested()
  startupDebug('main:profiles-and-internal-pages-prep', {
    hasStoredProfilesBeforeBootstrap,
    profileCount: profileRegistry.listProfiles().length,
  })
  await registerDownloadsForAllProfiles(profileRegistry)
  startupDebug('main:downloads-registered')
  await registerDisplayMediaForAllProfiles(profileRegistry)
  await registerWebAuthnAccountSelectionForAllProfiles(profileRegistry)
  startupDebug('main:display-media-registered')
  await registerFilePreviewProtocolForProfiles(profileRegistry.listProfiles())
  startupDebug('main:file-preview-protocol-registered')
  await registerRadiusWebUiResourceBundlesForProfiles(profileRegistry.listProfiles())
  startupDebug('main:radius-webui-resources-registered')
  await loadRadiusCoreExtensionForProfiles(profileRegistry.listProfiles())
  registerExtensionWindowCreateHandlers()
  registerExtensionPermissionRequestHandlers()
  refreshExtensionActionSessionListeners = registerExtensionActionHandlers({
    allowExtensionsForWindow: extensionAccessAllowedForWindow,
    resolvePartitionForWindow: (window) => {
      const profile = resolveBrowserShellProfileForWindow(window)
        ?? profileRegistry.getProfile(resolveProfileForWindow(window))
      return profile?.partition
    },
    listProfilePartitions: () => profileRegistry.listProfiles().map((profile) => ({
      profileId: profile.id,
      partition: profile.partition,
    })),
    getWindowsForProfile: (profileId) => profileWindowManager.getWindowsForProfile(profileId),
  })
  refreshNewtabOverrideSessionRefreshListeners()
  await loadPersistedExtensionsForAllProfiles()
  startupDebug('main:persisted-extensions-loaded')
  await loadStartupExtensionsForProfiles(profileRegistry.listProfiles())
  startupDebug('main:startup-extensions-loaded')

  void syncSentryUser()
  onAgentRuntimeProvisioningChanged((status) => {
    if (status.phase === 'error') captureAgentRuntimeProvisioningFailure(status)
    if (status.phase !== 'ready' && status.phase !== 'evicted' && status.phase !== 'error') return
    emitAgentAuthChanged()
    scheduleHarnessModelCatalogRefresh()
    broadcastSettingsPreferencesUpdated()
    refreshSettingsWindow({
      profileId: profileWindowManager.getFocusedWindowProfileId() ?? undefined,
    })
  })
  emitAgentAuthChanged()
  scheduleHarnessModelCatalogRefresh()
  onBrowserShellUpdateStateChanged(syncApplicationUpdateMenu)
  initializeGeneralRuntimeSettings()
  setupBrowserShellAutoUpdater({
    deferStartup: true,
    canInstallAutomatically: () => !hasActivePiRuns() && !appQuitRequested && !deletingSpaceIds.size
      && !downloadService.list().some(download => download.status === 'progressing'),
    beforeInstall: async targetVersion => {
      const accepted = await prepareGlobalRestart(signal => prepareUpdateRestartBrowserRestore(targetVersion, signal), targetVersion)
      if (accepted && process.platform === 'darwin' && app.isPackaged) await updateRestartExitGuard.arm(targetVersion)
      return accepted
    },
    cancelInstall: () => {
      updateRestartExitGuard.disarm()
      recordUpdateRestartReadiness('cancelled')
      clearUpdateRestartRestoreIntent()
      if (globalRestart.committing) globalRestart.fail('Restart was cancelled before Radius could finish closing. The update is still downloaded.')
    },
    armRestartWindowCloseGuard: armUpdateRestartWindowCloseGuard,
    closeWindowsBeforeInstall: () => {
      // Capture session handles before destroying their owning windows. This
      // flush is best effort and cannot introduce another user decision.
      flushSessionsStorage(liveWindowSessions())
      return updateRestartWindowClose.closeAll({ force: globalRestart.committing })
    },
  })
  onAgentAuthChanged(() => {
    scheduleHarnessModelCatalogRefresh()
    refreshSettingsWindow({
      profileId: profileWindowManager.getFocusedWindowProfileId() ?? undefined,
    })
  })
  onAgentHarnessRegistryChanged(() => {
    scheduleHarnessModelCatalogRefresh()
    broadcastSettingsPreferencesUpdated()
    refreshSettingsWindow({
      profileId: profileWindowManager.getFocusedWindowProfileId() ?? undefined,
    })
  })
  configureSpaceSettingsTabCounts(() => {
    const counts = new Map<string, number>()
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed()) continue
      const space = spaceForWindow(window)
      if (space) counts.set(space.id, (counts.get(space.id) ?? 0) + nativeTabsForCloseShortcut(window).length)
    }
    return counts
  })
  downloadService.setDownloadDirectoryResolver(contents => {
    const evalDownloadDir = process.env.INSPECTOR_AGENT_HARNESS === '1'
      ? process.env.RADIUS_EVAL_DOWNLOAD_DIR?.trim()
      : ''
    if (evalDownloadDir) {
      try {
        mkdirSync(evalDownloadDir, { recursive: true })
        return evalDownloadDir
      } catch {
        // Fall back to the Space download setting if the override path cannot be created.
      }
    }
    const window = BrowserWindow.fromWebContents(contents)
    const space = window && spaceForWindow(window)
    return space ? getSpaceDownloadSettings().get(space.id) : undefined
  })
  configureProfileSettingsActions({
    setSpaceProfile: async (spaceId, profileId) => {
      if (deletingSpaceIds.size) throw new Error('A Space is being updated. Try again when it finishes.')
      const space = spaceRegistry.get(spaceId)
      const targetProfile = profileRegistry.getProfile(profileId)
      if (!space || !targetProfile || targetProfile.offTheRecord) throw new Error('Choose an existing Profile for this Space.')
      if (space.profileId === profileId) return
      const windows = BrowserWindow.getAllWindows().filter(window => !window.isDestroyed() && spaceForWindow(window)?.id === spaceId)
      const entries = windows.map(window => ({
        window, sessionId: getTabSessionWindowId(window.id),
        active: activeProfileSpaceWindow(window) === window,
        bounds: profileSpaceHost(window).getNormalBounds(),
        peers: BrowserWindow.getAllWindows().filter(peer => peer !== window && !peer.isDestroyed()
          && profileSpaceHost(peer) === profileSpaceHost(window)),
      }))
      let saved: NonNullable<ReturnType<typeof readTabSessionProfile>>['windows'] = []
      let moved: ReturnType<typeof commitSpaceProfileChange> = []
      let committed = false
      // Restoring windows must not throw from `finally`: that would hide an
      // earlier error and skip the remaining windows. The first restore
      // failure is rethrown once every window has been handled.
      let restoreError: unknown
      changingSpaceProfileIds.add(spaceId)
      deletingSpaceIds.add(spaceId) // Suspend switches/prewarming until the session transfer commits.
      try {
        for (const window of windows) {
          await waitForSpaceWindow(window)
          await waitForNativeBrowserShell(window.webContents)
          if (!await flushTabSessionForWindow(window)) throw new Error('Could not save this Space’s tabs. Try again before changing its sign-ins.')
        }
        saved = (readTabSessionProfile(space.profileId, true)?.windows ?? [])
          .filter(window => spaceRegistry.spaceForSession(space.profileId, window.id)?.id === spaceId)
        for (const window of windows) {
          if (!window.isDestroyed() && !await closeProfileSpaceMember(window)) return
        }
        moved = commitSpaceProfileChange({ spaceId, previousProfileId: space.profileId, profileId, windows: saved }, {
          read: id => readTabSessionProfile(id, true), write: writeTabSessionProfileSnapshot,
          commitProfile: () => {
            const rollbackRouting = getSpaceSessionRouter().reassignProfile(spaceId, profileId, new Map())
            try { spaceRegistry.setProfile(spaceId, profileId) }
            catch (error) { rollbackRouting(); throw error }
          },
        })
        committed = true
        // Metadata and destination are durable. Retire only the old Space's records.
        for (const window of saved) removeTabSessionWindow(space.profileId, window.id)
      } finally {
        deletingSpaceIds.delete(spaceId)
        changingSpaceProfileIds.delete(spaceId)
        for (const entry of entries) {
          if (!entry.window.isDestroyed()) continue
          try {
            if (entry.sessionId) getSpaceSessionRouter().forget({ profileId: space.profileId, spaceId, sessionId: entry.sessionId })
            const restored = committed ? moved.find(item => item.previousId === entry.sessionId)?.window
              : saved.find(window => window.id === entry.sessionId)
            const currentProfileId = committed ? profileId : space.profileId
            const peer = entry.peers.find(window => !window.isDestroyed())
            const source = peer ? activeProfileSpaceWindow(peer) : null
            const reference = source ? spaceSessionReference(source) : null
            if (source && reference) {
              if (restored) getSpaceSessionRouter().remember({ profileId: currentProfileId, spaceId, sessionId: restored.id }, { source: reference, durable: true })
              if (entry.active) await profileSpaces.switchTo(source, spaceId)
              else await profileSpaces.prepareSpace(source, spaceId)
            } else {
              // No peer, or a peer without a tab session yet (a window that was
              // just created): open a window of its own with the saved tabs.
              createAndRegisterManagedWindow({ profileId: currentProfileId, spaceId, bounds: entry.bounds,
                ...(restored ? { tabSessionWindowId: restored.id, browserTabSessionWindow: {
                  version: 3, tabs: restored.tabs, groups: restored.groups, activeTabId: restored.activeTabId,
                  ...(restored.layout ? { layout: restored.layout } : {}),
                } } : {}),
              })
            }
          } catch (error) {
            restoreError ??= error
          }
        }
        refreshNativeProfileSpaces()
      }
      if (restoreError) throw restoreError
    },
    deleteSpace: deleteBrowserSpace,
    onSpacesChanged: () => { refreshNativeProfileSpaces(); refreshApplicationMenu() },
    onSpaceLookPreview: () => publishNativeProfileSpaces(),
    openSpace: async (spaceId, sourceWindowId) => {
      const source = (sourceWindowId ? BrowserWindow.fromId(sourceWindowId) : null) ?? focusedBrowserShellWindowForShortcut({})
      if (source && spaceForWindow(source) && getWindowContext(source).mode === 'browser') {
        await selectBrowserSpace(source, spaceId)
      } else {
        const space = spaceRegistry.get(spaceId)
        if (!space) throw new Error('The selected Space no longer exists.')
        createAndRegisterManagedWindow({ profileId: space.profileId, spaceId: space.id })
      }
    },
    getFocusedProfileId: () => profileWindowManager.getFocusedWindowProfileId(),
    openProfileWindow,
    openUrlInProfile,
    createProfile: createProfileFromPrompt,
    renameProfile: renameProfileFromSettings,
    deleteProfile: deleteProfileFromSettings,
    setDefaultProfile: setDefaultProfileFromSettings,
    setProfileColor: setProfileColorFromSettings,
    importChromeProfile: async () => {
      try {
        await runSettingsBrowserImport({
          bridge: createMacNativeSettingsBridge(),
          assets: nativeNuxAssets(),
          runWizard: async options => {
            const { runBrowserImportWizardWithOutcome } = await import('./features/profiles/import/browser-import-dialog')
            // The inexpensive coordinator already owns the settings surface.
            // A late implementation load cannot reopen a closed import UI.
            if (appQuitRequested || options.isCurrent?.() === false) throw Error('This browser import is no longer active.')
            return runBrowserImportWizardWithOutcome({ ...options, forceChromeAccess: devForceChromeImportAccess })
          },
          reportOutcome: async outcome => {
            await duringNativeModal(() => dialog.showMessageBox({ type: outcome.status === 'completed' ? 'info' : 'warning', ...nuxImportResultMessage(outcome, 'settings') }))
          },
        })
        refreshApplicationMenu()
        broadcastProfilesUpdated()
      } catch (error) {
        await duringNativeModal(() => dialog.showMessageBox({
          type: 'warning', message: 'Unable to import from another browser',
          detail: error instanceof Error ? error.message : 'Please try again.',
        }))
      }
    },
    onPreferencesChanged: (updates) => {
      handleSettingsPreferenceSideEffects(updates as Partial<NativeSettingsPreferences>)
    },
  })
  registerSettingsHandlers()
  registerProductAnalyticsHandlers()
  registerBrowserShellDebugLogHandlers()
  startBrowserShellDebugLogServer()
  registerDefaultBrowserHandlers()
  registerWorkOSAuthIpcHandlers({
    openAuthWindow: openWorkOSAuthPagePopup,
    restartApp: () => {
      keychainRecoveryRestartRequested = true
      app.relaunch()
      app.quit()
    },
    onChanged: () => {
      browserSync.accountChanged()
      amikaAccountChanged()
      for (const runtime of browserWindowRuntimes.values()) void runtime.refreshAuthorization()
      workOSAuthDebug('main:on-changed:start', {
        startupNativeNuxInProgress,
        windows: workOSAuthPopupWindowSnapshot(),
      })
      void syncSentryUser()
      refreshSettingsWindow({
        profileId: profileWindowManager.getFocusedWindowProfileId() ?? undefined,
      })
      workOSAuthDebug('main:on-changed:complete', {
        startupNativeNuxInProgress,
        windows: workOSAuthPopupWindowSnapshot(),
      })
    },
  })
  startupDebug('main:workos-auth-ipc-registered')
  for (const url of extractWorkOSAuthCallbackUrlsFromArgv(process.argv)) {
    openWorkOSAuthCallbackUrl(url)
  }
  for (const url of extractDefaultBrowserUrlsFromArgv(process.argv)) {
    openDefaultBrowserUrl(url, { openUrlInProfile, resolveProfileId: resolveExternalLinkProfileId })
  }
  for (const filePath of extractExternalFilePathsFromArgv(process.argv)) {
    openExternalFilePath(filePath, { openUrlInProfile, resolveProfileId: resolveExternalLinkProfileId })
  }
  startDefaultBrowserDebugServer()
  registerContentBlockingHandlers({
    enableConfiguredBlockingForWindow: (window) => {
      const profile = resolveBrowserShellProfileForWindow(window)
        ?? profileRegistry.getProfile(resolveProfileForWindow(window))
      const targetSession = profile ? session.fromPartition(profile.partition) : session.defaultSession
      const patch = { enabled: true, blockAds: true, blockTrackers: true }
      if (profile && !profile.offTheRecord) setConfiguredContentBlocking(profile.id, targetSession, patch)
      else targetSession.setContentBlockingPrefs?.(patch)
    },
    resolveSessionForWindow: (window) => {
      const profile = resolveBrowserShellProfileForWindow(window)
        ?? profileRegistry.getProfile(resolveProfileForWindow(window))
      return profile ? session.fromPartition(profile.partition) : session.defaultSession
    },
  })
  startupDebug('main:early-ipc-registered')
  registerPwaHandlers()
  registerExtensionInstallHandlers()
  registerDevToolsHandlers()
  registerNativeBrowserTabsHandlers()
  registerExtensionsHandlers()
  registerPrintHandlers()
  registerPrintPreviewSurfaceHandlers()
  registerPrivateBrowsingHandlers({
    openWindow: openPrivateBrowsingWindow,
    closeWindows: closePrivateBrowsingWindows,
  })
  registerWindowControlHandlers()
  registerProfileIpc({
    openProfileWindow,
    switchSpace: selectBrowserProfileSpace,
    listSpaces: () => spaceRegistry.list(),
    selectSpace: selectBrowserSpace,
    createSpace: createBrowserSpace,
    beginSpaceCreation: beginBrowserSpaceCreation,
    openPrivateWindow: () => openPrivateBrowsingWindow(),
    openSettings: (options) => openSettingsWindow(options),
    spaceColorForWindow: window => {
      const space = spaceForWindow(window)
      if (!space) return undefined
      const look = spaceRegistry.effectiveLook(space.id)
      return look ? spaceLookAccent(look) : getProfileColorDefinition(space.color).hex
    },
    decorateProfile: withProfileNewtabOverride,
    setProfileColor: (profileId, color) => profileRegistry.setProfileColor(profileId, color),
    onProfilesChanged: () => {
      registerExtensionWindowCreateHandlers()
      registerExtensionPermissionRequestHandlers()
      refreshExtensionActionSessionListeners()
      refreshNewtabOverrideSessionRefreshListeners()
      refreshApplicationMenu()
      refreshSettingsWindow({
        profileId: profileWindowManager.getFocusedWindowProfileId() ?? undefined,
      })
      broadcastProfilesUpdated()
    },
  })
  refreshApplicationMenu()
  registerTabTearOutHandlers(
    createAndRegisterManagedWindow,
    (windowId) => profileWindowManager.getWindowProfileId(windowId),
    (profileId) => profileWindowManager.getWindowsForProfile(profileId),
    window => {
      void profileSpaces.prepareSurface(window).catch(error => {
        console.error('[spaces] Could not prepare Spaces after tab handoff', error)
      })
    },
    async (source, spaceId) => {
      const current = spaceForWindow(source)
      const target = spaceRegistry.get(spaceId)
      if (!current || !target || current.id === target.id || current.profileId !== target.profileId
        || deletingSpaceIds.size || profileSpaceIsClosing(source) || getWindowContext(source).mode !== 'browser') {
        throw new Error('This Space is no longer available for the transfer.')
      }
      const window = await profileSpaces.prepareTransferTarget(source, spaceId)
      if (spaceRegistry.get(spaceId)?.profileId !== current.profileId || deletingSpaceIds.has(spaceId)) {
        throw new Error('This Space changed while preparing the transfer.')
      }
      return window
    },
    async (source, target, pending) => {
      const sourceRuntime = browserWindowRuntimes.get(source.id), targetRuntime = browserWindowRuntimes.get(target.id)
      if (!sourceRuntime || !targetRuntime) throw Error('Both transfer windows require main-owned sessions')
      const sourceAllowed = sourceRuntime.captureAuthorization()
      if (!sourceAllowed()) throw Error('The source transfer is not authorized')
      const ids = (pending.group?.tabs ?? pending.tabs ?? (pending.tab ? [pending.tab] : [])).map(tab => tab.webContentsId)
      const nativeSource = source as BrowserWindow & import('./browser-runtime/electron-window-driver').NativeSessionWindow
      const nativeTarget = target as BrowserWindow & import('./browser-runtime/electron-window-driver').NativeSessionWindow
      const model = nativeSource.getBrowserTabModelSnapshot()
      const activeTabId = model.activeTabId !== null && ids.includes(model.activeTabId) ? model.activeTabId : ids[0]
      const targetRevision = nativeTarget.getBrowserTabModelSnapshot().revision
      const targetAllowed = await targetRuntime.whenAuthorized()
      const owner = (window: BrowserWindow, authorized: () => boolean): WindowTransferOwner => {
        const native = requireNativeTransferWindow(window)
        return { id: window.id, profileId: () => profileWindowManager.getWindowProfileId(window.id) ?? '',
          read: () => native.getBrowserTabModelSnapshot(), authorize: () => authorized,
          transfer: command => native.transferBrowserTabs(command) }
      }
      const service = new WindowTransferService({ source: owner(source, sourceAllowed),
        target: id => id === target.id ? owner(target, targetAllowed) : null,
        excludedTabIds: () => new Set(nativeAgentTabOwnership.ownedTabIds()) })
      let result: { nativeCommitted: boolean; tabIds: number[]; revision: number; sourceRevision: number }
      try {
        result = service.commit('transfer', { targetWindowId: target.id, tabIds: ids, activeTabId,
          expectedRevision: pending.sourceRevision ?? model.revision,
          expectedTargetRevision: targetRevision,
          ...(pending.insertionIndex === undefined ? {} : { index: pending.insertionIndex }) }) as typeof result
      } finally { service.dispose() }
      if (result.nativeCommitted !== true) throw Error('The native transfer returned no ownership receipt')
      return { tabIds: result.tabIds, revision: result.revision, sourceRevision: result.sourceRevision }
    },
  )
  registerPagePopupHandlers()
  setIsBrowserShellWindow((windowId) => profileWindowManager.getWindowProfileId(windowId) !== null)
  try {
    await startRadiusAutomationServer({
      listSpaces: () => spaceRegistry.list(),
      spaceForWindow,
      sharesSurface: (source, target) => profileSpaces.sharesSurface(source, target),
    })
  } catch (error) {
    // The CLI/automation socket is optional for the browser itself: log and
    // keep starting so a bad TMPDIR or stale socket never costs the window.
    const message = error instanceof Error ? error.message : String(error)
    startupDebug('main:automation-server-failed', { message })
    console.error('[browser-shell:automation] failed to start the automation server:', message)
  }
  registerDownloadsHandlers({
    resolveScopeForWindow: resolveDownloadScopeForWindow,
  })
  registerChatApplicationIconHandlers()
  registerTabSwitcherHandlers()
  registerTabSessionHandlers(
    (windowId) => profileWindowManager.getWindowProfileId(windowId),
    {
      shouldPersistProfile: profileIdShouldPersistBrowserState,
      shouldPersistWindow: shouldPersistWindowTabSession,
      shouldSkipWindowSnapshot: shouldSkipPreparedSpaceSnapshot,
      didPersistWindow: didPersistWindowTabSession,
      saveNativeWindow: window => browserWindowRuntimes.has(window.id)
        ? flushTabSessionForWindow(window) : undefined,
    },
  )
  registerRecentlyClosedTabHandlers(
    (windowId) => profileWindowManager.getWindowProfileId(windowId),
    {
      shouldPersistProfile: profileIdShouldPersistBrowserState,
      restoreWindow: async (window, id) => {
        const runtime = browserWindowRuntimes.get(window.id)
        if (!runtime) throw Error('The main window session is unavailable')
        // Renderer requests must already be authorized. Do not queue a
        // profile-specific entry across startup/authentication or retargeting.
        return await runtime.session.execute({ type: 'capability', capability: 'recently-closed',
          command: 'restore', argument: { id, type: 'window' } }) as { restored: boolean; entryId?: string }
      },
      captureAuthorization: window => browserWindowRuntimes.get(window.id)?.captureAuthorization() ?? (() => false),
    },
  )
  registerSavedTabGroupHandlers(
    (windowId) => profileWindowManager.getWindowProfileId(windowId),
  )
  registerPermissionsHandlers()
  registerPasswordSavePromptHandlers()
  registerJavaScriptDialogHandlers()
  registerDialogPlaygroundHandlers()
  registerExternalProtocolDialogHandlers()
  registerProtocolHandlerPickerDialogHandlers()
  registerRepostFormDialogHandlers()
  registerAuthDialogHandlers()
  registerChooserHandlers()
  registerFileDialogHandlers()
  registerSecurityInterstitialHandlers()
  registerTranslationHandlers()
  registerNavigationHistoryMenuHandlers()
  registerSiteMenuHandlers()
  registerSidebarOverlayHandlers()
  registerWindowSessionIpc((window, url) => {
    const runtime = browserWindowRuntimes.get(window.id)
    if (runtime && !isBrowserWindowHostDocument(url)) throw Error('Untrusted window session document')
    return runtime?.session ?? null
  })
  registerAgentTabsProjectionIpc((window, url) => browserWindowRuntimes.has(window.id) && isBrowserWindowHostDocument(url))
  publishNativeProfileSpaces = registerNativeBrowserShellHandlers({
    windowAdapterForSender: sender => {
      const window = BrowserWindow.fromWebContents(sender)
      if (window && browserWindowRuntimes.has(window.id) && !isBrowserWindowHostDocument(sender.getURL())) {
        throw Error('Untrusted native shell presentation document')
      }
      return window ? browserWindowRuntimes.get(window.id)?.adapter ?? null : null
    },
    reorderSpaces: async (_source, spaceIds) => {
      spaceRegistry.reorderVisible(spaceIds)
      refreshNativeProfileSpaces()
      refreshSettingsWindow()
    },
    openSpaceMenu: (source, spaceId, anchor) => {
      const window = profileSpaceHost(source)
      if (window.isDestroyed()) return
      const items = spaceContextMenuItems(spaceId, {
        space: id => spaceRegistry.get(id), profiles: () => profileRegistry.listProfiles(),
        openSettings: openSettingsWindow, setProfile: setSpaceProfileFromMenu, sourceWindowId: source.id,
        canDelete: id => !deletingSpaceIds.size && spaceRegistry.canRemove(id),
        deleteSpace: async id => {
          await confirmSpaceDeletion(id, {
            get: value => spaceRegistry.get(value), canDelete: value => !deletingSpaceIds.size && spaceRegistry.canRemove(value),
            isCurrent: () => !source.isDestroyed() && !window.isDestroyed() && activeProfileSpaceWindow(source) === source,
            confirm: async payload => {
              const result = await showNativeBrowserDialog(source, payload)
              if (result.decision !== 'show-failed') return result.decision === 'accept'
              if (source.isDestroyed() || window.isDestroyed()) return false
              const fallback = await dialog.showMessageBox(window, {
                type: 'warning', message: payload.title, detail: payload.detail,
                buttons: ['Cancel', 'Delete'], defaultId: 0, cancelId: 0, noLink: true,
              })
              return fallback.response === 1
            },
            remove: deleteBrowserSpace,
          })
          refreshNativeProfileSpaces()
          refreshSettingsWindow()
        },
        removeIcon: id => {
          if (window.isDestroyed()) return
          spaceRegistry.update(id, { icon: '' })
          refreshNativeProfileSpaces()
          refreshSettingsWindow()
        },
        openIconEditor: id => {
          const reportError = (error: unknown) => { void dialog.showMessageBox(window.isDestroyed() ? undefined : window, {
            type: 'error', message: 'Could not change Space icon', detail: error instanceof Error ? error.message : String(error),
          }) }
          const opened = openSpaceIconEditor({ window, spaceId: id, registry: spaceRegistry,
            bridge: createMacNativeSettingsBridge(),
            saved: () => { refreshNativeProfileSpaces(); refreshSettingsWindow() }, reportError })
          if (!opened) reportError(new Error('The Space icon picker could not be opened. Please restart Radius and try again.'))
        },
        openThemeEditor: id => {
          const reportError = (error: unknown) => { void dialog.showMessageBox(window.isDestroyed() ? undefined : window, {
            type: 'error', message: 'Could not edit Space theme', detail: error instanceof Error ? error.message : String(error),
          }) }
          const opened = openSpaceThemeEditor({ window, spaceId: id, registry: spaceRegistry,
            bridge: createMacNativeSettingsBridge(), refresh: () => publishNativeProfileSpaces(),
            saved: () => { refreshNativeProfileSpaces(); refreshSettingsWindow() }, reportError })
          if (!opened) reportError(new Error('The Space theme editor could not be opened. Please restart Radius and try again.'))
        },
        reportError: error => { void dialog.showMessageBox(window.isDestroyed() ? undefined : window, {
          type: 'error', message: 'Could not update Space',
          detail: error instanceof Error ? error.message : String(error),
        }) },
      })
      // Anchor the last native menu item above the footer control so the menu
      // grows upward. AppKit handles menu sizing and screen-edge constraints.
      if (items.length) Menu.buildFromTemplate(items).popup({ window,
        x: Math.round(anchor.x), y: Math.round(anchor.y - 16), positioningItem: items.length - 1 })
    },
    pageReadinessChanged: (window, ready) => {
      if (!ready) profileSpaces.invalidatePage(window)
      else if (!appQuitRequested && !profileSpaceIsClosing(window)) {
        void profileSpaces.prepareSurface(window).catch(error => {
          console.error('[spaces] Could not prepare reattached Space pages', error)
        })
      }
    },
    updates: {
      getState: getBrowserShellUpdateState,
      subscribe: onBrowserShellUpdateStateChanged,
      run: expectedAction => runBrowserShellNativeUpdateAction({ expectedAction }),
    },
    warmSpace: async (source, spaceId) => {
      const stillAdjacent = () => {
        if (source.isDestroyed() || activeProfileSpaceWindow(source) !== source || deletingSpaceIds.has(spaceId)) return false
        const spaces = spaceRegistry.list()
        const sourceId = spaceForWindow(source)?.id
        const index = spaces.findIndex(space => space.id === sourceId)
        return index >= 0 && (spaces[index - 1]?.id === spaceId || spaces[index + 1]?.id === spaceId)
      }
      if (!stillAdjacent()) return
      const target = profileSpaces.retainedWindow(source, spaceId) ?? await profileSpaces.prepareSpace(source, spaceId)
      // A retained shell can accept per-tab demand before its viewport is ready.
      await waitForNativeBrowserShell(target.webContents)
      if (!stillAdjacent() || profileSpaces.retainedWindow(source, spaceId) !== target) return
      // The native active flag includes the other visible cells of a split.
      // Per-tab demand avoids requesting a restore of unrelated background tabs.
      for (const tab of target.getBrowserTabs()) {
        if (tab.active) target.materializeBrowserTab(tab.id)
      }
    },
    selectSpace: async (source, spaceId) => { await selectBrowserSpace(source, spaceId) },
    createSpace: async (source, input, draftId, signal) => { await createBrowserSpace(source, input, draftId, signal) },
    spaceSwipeHaptics: () => nativeSidebarPreferences().spaceSwipeHaptics,
    sidebarOnRight: () => nativeSidebarPreferences().sidebarOnRight,
    stackSplitTabFavicons: () => nativeSidebarPreferences().stackSplitTabFavicons,
    spacesForSender: sender => {
      const window = BrowserWindow.fromWebContents(sender)
      const activeId = window ? spaceForWindow(window)?.id ?? null : null
      // Catalog membership is independent of native page readiness.
      const keybindings = getBrowserKeybindingsSnapshot()
      return spaceRegistry.project(activeId).map((space, index) => ({ ...space,
        shortcut: keybindings.commands.find(command => command.id === `profiles.switch-${index+1}`)?.display ?? undefined,
      }))
    },
    spaceCreationForSender: sender => {
      const window = BrowserWindow.fromWebContents(sender)
      const space = window ? spaceForWindow(window) : null
      return { profileId: space?.profileId ?? '', requestId: window ? spaceCreationRequests.get(window.id) ?? 0 : 0,
        profiles: space ? profileRegistry.listProfiles().filter(profile => !profile.offTheRecord)
          .map(profile => ({ id: profile.id, name: profile.name })) : [] }
    },
    spaceLookForSender: sender => {
      const window = BrowserWindow.fromWebContents(sender)
      const space = window ? spaceForWindow(window) : null
      return space ? spaceRegistry.effectiveLook(space.id) : null
    },
    spaceAccentForSender: sender => {
      const window = BrowserWindow.fromWebContents(sender)
      const space = window ? spaceForWindow(window) : null
      return space ? space.look ? spaceLookAccent(space.look) : getProfileColorDefinition(space.color).hex : null
    },
  })
  registerBookmarkHandlers()
  browserSync.subscribe(refreshSyncSettingsWindow)
  registerChatVisualizationHandlers(chatStorage)
  registerChatInspectorHandlers()
  // Chat history saves fire frequently during an active turn, and each one
  // would otherwise rebuild the entire native menu via Menu.setApplicationMenu.
  // The menu's visible content doesn't change between saves within a turn, so
  // coalesce the rebuilds onto a trailing debounce to avoid the churn.
  let conversationMenuRefreshTimer: ReturnType<typeof setTimeout> | null = null
  const refreshApplicationMenuDebounced = (): void => {
    if (conversationMenuRefreshTimer) clearTimeout(conversationMenuRefreshTimer)
    conversationMenuRefreshTimer = setTimeout(() => {
      conversationMenuRefreshTimer = null
      void recentChatMenu.refresh()
    }, 300)
  }
  registerChatStorageHistoryHandlers(chatStorage, refreshApplicationMenuDebounced)
  registerChatTitleHandlers()
  const disposeTabGroupMetadata = registerTabGroupMetadataHandlers()
  app.once('will-quit', disposeTabGroupMetadata)
  const completeStartupTabRestore = registerLiveBrowserTabIdsHandler(() => (
    profileRegistry.listProfiles().flatMap(profile => readPersistedBrowserTabIds(profile.id))
  ))
  registerDurableStateFlushHandler()
  registerSkillsHandlers()
  registerAgentAuthIpcHandlers({ connectHarness: connectAgentHarnessFromChat })
  registerProjectGitHandlers()
  registerProjectSettingsHandlers()
  registerWorktreeHandlers({ openUrlInTab: sendOpenUrlInTab })
  registerWorktreeNotifications()
  app.once('will-quit', stopWorktreeIpc)
  registerWorktreeTabGuards({ closeManagedWindow: (window, request) => {
    if (!browserWindowRuntimes.has(window.id)) return null
    return import('./browser-runtime/window-worktree-close').then(({ closeNativeWorktreeTabs }) =>
      closeNativeWorktreeTabs(window as BrowserWindow & import('./browser-runtime/electron-window-driver').NativeSessionWindow, request))
  } })
  registerRecentWorkspaceHandlers()
  // Re-broadcast recent workspaces whenever a worktree is marked deleting,
  // removed, or restored as failed, since those transitions change the merged
  // recent-workspaces output but originate outside the recent-workspaces store.
  setWorktreeMetadataChangeListener(broadcastRecentWorkspacesChanged)
  registerTerminalHandlers()
  registerBrowserHarnessFeature((request) => chatTurnService.cancelTurn(request))
  registerCloudVmHandlers()
  app.once('will-quit', stopCloudVmRuntime)
  app.once('will-quit', stopAmikaAccess)
  startupDebug('main:feature-ipc-registered')
  installContentFetchIpcBridge()
  // Current attached-page reads use the separate memory-only tab cache. The
  // retired persistent cache has no production reader; do not open its SQLite
  // database at startup or begin persisting attached page text again.
  installReplayRuntimeBindings()
  registerReplayIpc()
  // Rebuild the application menu whenever the replay state changes so
  // the Replay submenu reflects the current scenario / mode without
  // requiring a manual refresh.
  getReplayController().onStateChanged(() => refreshApplicationMenu())
  await applyReplayEnvAtStartup()
  ipcMain.handle(BROWSER_SHELL_CLIPBOARD_READ_TEXT_CHANNEL, () => electronClipboard.readText())
  ipcMain.handle(BROWSER_SHELL_CLIPBOARD_WRITE_TEXT_CHANNEL, async (_event, text: string) => {
    await electronClipboard.writeText(String(text ?? ''))
    return true
  })
  ipcMain.handle(
    BROWSER_SHELL_SAVE_TEXT_FILE_CHANNEL,
    async (event, request: BrowserShellSaveTextFileRequest): Promise<BrowserShellSaveTextFileResponse> => {
      const content = String(request?.content ?? '')
      const sourceWindow = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow()
      // Sheets belong to the visible host, not the retained Space runtime.
      const window = sourceWindow ? profileSpaceHost(sourceWindow) : null
      const options = {
        title: 'Save Plan',
        defaultPath: request?.defaultPath?.trim() || 'plan.md',
        buttonLabel: 'Save',
        properties: ['createDirectory', 'showOverwriteConfirmation'],
      } satisfies SaveDialogOptions
      const result = window
        ? await dialog.showSaveDialog(window, options)
        : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) {
        return { success: false, canceled: true }
      }
      try {
        await writeUtf8File(result.filePath, content)
        return { success: true, path: result.filePath }
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    },
  )
  ipcMain.handle(
    BROWSER_SHELL_READ_TEXT_FILE_CHANNEL,
    (_event, request: BrowserShellReadTextFileRequest): Promise<BrowserShellReadTextFileResponse> =>
      readBrowserShellTextFile(request),
  )
  ipcMain.handle(
    BROWSER_SHELL_LIST_WORKSPACE_FILES_CHANNEL,
    (_event, request: BrowserShellListWorkspaceFilesRequest): Promise<BrowserShellListWorkspaceFilesResponse> =>
      listBrowserShellWorkspaceFiles(request),
  )
  ipcMain.handle(
    BROWSER_SHELL_WRITE_TEXT_FILE_CHANNEL,
    (_event, request: BrowserShellWriteTextFileRequest): Promise<BrowserShellWriteTextFileResponse> =>
      writeBrowserShellTextFile(request),
  )
  ipcMain.handle(
    CHAT_PICK_PROJECT_DIRECTORY_CHANNEL,
    (event): Promise<BrowserShellPickProjectDirectoryResponse> => pickProjectDirectory(event.sender),
  )
  registerAddProjectHandlers()
  app.once('will-quit', stopAddProjectIpc)
  ipcMain.handle(
    CHAT_PICK_FILES_CHANNEL,
    async (event): Promise<BrowserShellPickFilesResponse> => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow()
      // Sheets belong to the visible host, not the retained Space runtime.
      const window = sourceWindow ? profileSpaceHost(sourceWindow) : null
      const result = window
        ? await dialog.showOpenDialog(window, {
            title: 'Attach Files to Chat',
            buttonLabel: 'Attach',
            properties: ['openFile', 'multiSelections'],
          })
        : await dialog.showOpenDialog({
            title: 'Attach Files to Chat',
            buttonLabel: 'Attach',
            properties: ['openFile', 'multiSelections'],
          })

      if (result.canceled || result.filePaths.length === 0) {
        return { success: false, paths: [] }
      }

      const attachments = await createChatFileAttachmentsFromPaths(result.filePaths)
      const imageAttachments = await createChatImageAttachmentsFromPaths(result.filePaths)

      return {
        success: true,
        paths: result.filePaths,
        ...(attachments.length ? { attachments } : {}),
        ...(imageAttachments.length ? { imageAttachments } : {}),
      }
    },
  )
  ipcMain.handle(
    CHAT_TURN_START_CHANNEL,
    async (event, request: BrowserShellChatTurnStartRequest): Promise<BrowserShellChatTurnStartResponse> => {
      const startedAt = Date.now()
      recordChatSendDebugEvent('main-ipc:chat-turn-start-received', {
        senderId: event.sender.id,
        ...summarizeChatTurnStartRequest(request),
      })
      try {
        const response = await chatTurnService.startTurn(request, event.sender)
        recordChatSendDebugEvent('main-ipc:chat-turn-start-response', {
          requestId: request.requestId,
          ok: response.ok,
          turnId: response.turnId ?? null,
          eventCount: response.events?.length ?? 0,
          error: response.error ?? null,
          elapsedMs: Date.now() - startedAt,
        })
        return response
      } catch (err) {
        recordChatSendDebugEvent('main-ipc:chat-turn-start-threw', {
          requestId: request.requestId,
          message: err instanceof Error ? err.message : String(err),
          elapsedMs: Date.now() - startedAt,
        })
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
  )
  ipcMain.handle(
    CHAT_TURN_CONTINUE_CHANNEL,
    async (_event, request: BrowserShellChatTurnContinueRequest): Promise<BrowserShellChatTurnContinueResponse> => {
      const startedAt = Date.now()
      recordChatSendDebugEvent('main-ipc:chat-turn-continue-received', {
        turnId: request.turnId,
      })
      try {
        const response = await chatTurnService.continueTurn(request)
        recordChatSendDebugEvent('main-ipc:chat-turn-continue-response', {
          turnId: request.turnId,
          ok: response.ok,
          error: response.error ?? null,
          elapsedMs: Date.now() - startedAt,
        })
        return response
      } catch (err) {
        recordChatSendDebugEvent('main-ipc:chat-turn-continue-threw', {
          turnId: request.turnId,
          message: err instanceof Error ? err.message : String(err),
          elapsedMs: Date.now() - startedAt,
        })
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
  )
  ipcMain.handle(
    CHAT_TURN_RESUME_CHANNEL,
    async (event, request: BrowserShellChatTurnResumeRequest): Promise<BrowserShellChatTurnResumeResponse> => {
      try {
        const response = await chatTurnService.resumeTurn(request, event.sender)
        if (!response.ok || response.events.length > 0 || response.end) {
          recordChatSendDebugEvent('main-ipc:chat-turn-resume-response', {
            turnId: request.turnId,
            afterSeq: request.afterSeq,
            ok: response.ok,
            eventCount: response.events.length,
            hasEnd: Boolean(response.end),
            error: response.error ?? null,
          })
        }
        return response
      } catch (err) {
        recordChatSendDebugEvent('main-ipc:chat-turn-resume-threw', {
          turnId: request.turnId,
          afterSeq: request.afterSeq,
          message: err instanceof Error ? err.message : String(err),
        })
        return {
          ok: false,
          events: [],
          error: err instanceof Error ? err.message : String(err),
        }
      }
    },
  )
  ipcMain.handle(
    CHAT_TURN_SUBSCRIBE_CHANNEL,
    async (event, request: BrowserShellChatTurnSubscribeRequest) => {
      try {
        return await chatTurnService.subscribeTurn(request, event.sender)
      } catch (err) {
        return { ok: false, active: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
  )
  ipcMain.on(
    CHAT_TURN_UNSUBSCRIBE_CHANNEL,
    (event, request: BrowserShellChatTurnSubscribeRequest) => {
      chatTurnService.unsubscribeTurn(request, event.sender)
    },
  )
  ipcMain.handle(
    CHAT_TURN_CONTROL_ATTACH_CHANNEL,
    async (event, request: BrowserShellChatTurnControlAttachRequest) => {
      try {
        return await chatTurnService.attachBrowserControl(request, event.sender)
      } catch (err) {
        return { ok: false, active: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
  )
  ipcMain.on(
    CHAT_TURN_CONTROL_DETACH_CHANNEL,
    (event, request: BrowserShellChatTurnControlDetachRequest) => {
      chatTurnService.detachBrowserControl(request, event.sender)
    },
  )
  ipcMain.handle(
    CHAT_TURN_ACTIVE_FOR_CONVERSATION_CHANNEL,
    async (_event, request: BrowserShellChatTurnActiveForConversationRequest) => {
      try {
        return await chatTurnService.activeTurnForConversation(request)
      } catch (err) {
        return { ok: false, turnId: null, error: err instanceof Error ? err.message : String(err) }
      }
    },
  )
  ipcMain.handle(
    CHAT_TURN_HYDRATE_CHANNEL,
    async (_event, request: BrowserShellChatTurnHydrateRequest): Promise<BrowserShellChatTurnHydrateResponse> => {
      try {
        return await chatTurnService.hydrateConversation(request)
      } catch (err) {
        return {
          ok: false,
          turns: [],
          error: err instanceof Error ? err.message : String(err),
        }
      }
    },
  )
  ipcMain.handle(
    CHAT_TURN_RESUME_ADVICE_CHANNEL,
    async (_event, request: BrowserShellChatResumeAdviceRequest): Promise<BrowserShellChatResumeAdviceResponse> => {
      try {
        const { adviseChatResume } = await import('./lib/chat/chat-resume-advisor.ts')
        return await adviseChatResume(request)
      } catch (err) {
        // Fail open: a broken advisor must never block sending.
        return { warn: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
  )
  ipcMain.handle(
    CHAT_TURN_RESUME_WARNING_DISMISS_CHANNEL,
    async (_event, request: BrowserShellChatResumeWarningDismissRequest): Promise<BrowserShellChatResumeWarningDismissResponse> => {
      try {
        const { dismissChatResumeWarning } = await import('./lib/chat/chat-resume-advisor.ts')
        return dismissChatResumeWarning(request)
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
  )
  ipcMain.handle(
    CHAT_SUBAGENTS_GET_CHANNEL,
    async (_event, request: BrowserShellChatSubagentsGetRequest): Promise<SubagentsResponse> => {
      if (typeof request?.conversationId !== 'string' || !request.conversationId.trim()
        || (request.threadId !== undefined && typeof request.threadId !== 'string')) {
        return { ok: false, agents: [], error: 'Missing conversation or invalid subagent id.' }
      }
      try {
        const { SubagentStore } = await import('./lib/chat/subagent-store.ts')
        const store = new SubagentStore()
        const response = await store.readWithFallback(request.conversationId, request.threadId, async (threadId) => {
          if (threadId.startsWith('claude:')) {
            const { getClaudeCodeSessionStore } = await import('./lib/claude-code/session-map.ts')
            const parentId = getClaudeCodeSessionStore().getClaudeSessionId(request.conversationId)
            if (!parentId) return undefined
            const { readExistingClaudeSubagent } = await import('./lib/claude-code/subagent-history.ts')
            return readExistingClaudeSubagent(parentId, threadId)
          }
          const { getCodexBridgeThreadStore } = await import('./lib/codex/thread-map.ts')
          const parentId = getCodexBridgeThreadStore().getCodexThreadId(request.conversationId)
          if (!parentId) return undefined
          const { CodexAppServerClient } = await import('./lib/codex/app-server-client.ts')
          const { readExistingSubagent } = await import('./lib/codex/subagent-tracker.ts')
          const client = new CodexAppServerClient()
          // Initialization/read promises report failures through the IPC response.
          client.on('error', () => {})
          try {
            await client.initialize()
            return await readExistingSubagent(client, parentId, threadId)
          } finally { client.close() }
        })
        if (response.detail) {
          const parentBusy = (await chatTurnService.activeTurnForConversation({ conversationId: request.conversationId })).turnId
          if (parentBusy || response.detail.status === 'running') response.detail.messaging = { supported: false, reason: 'Wait for the parent and child turns to finish before sending.' }
          else if (response.detail.threadId.startsWith('claude:')) {
            const threadId = response.detail.threadId
            response.detail.messaging = await claudeSessionRuntime.run(value => value.subagentMessagingCapability(request.conversationId, threadId))
          }
          else {
            const { getCodexBridgeThreadStore } = await import('./lib/codex/thread-map.ts')
            const { codexSubagentMessagingCapability } = await import('./lib/codex/subagent-messaging.ts')
            response.detail.messaging = codexSubagentMessagingCapability(store, request.conversationId, getCodexBridgeThreadStore().getCodexThreadId(request.conversationId))
          }
        }
        return response
      } catch (error) {
        return { ok: false, agents: [], error: error instanceof Error ? error.message : 'Could not load subagents.' }
      }
    },
  )
  ipcMain.handle(CHAT_SUBAGENT_MESSAGE_SEND_CHANNEL, async (_event, request: BrowserShellSubagentMessageRequest) => {
    try {
      if (!request || ['conversationId', 'threadId', 'text', 'clientMessageId'].some(key =>
        typeof request[key as keyof BrowserShellSubagentMessageRequest] !== 'string' || !request[key as keyof BrowserShellSubagentMessageRequest].trim())) {
        return { ok: false, error: 'Invalid subagent message.' }
      }
      const { SubagentStore } = await import('./lib/chat/subagent-store.ts')
      const store = new SubagentStore()
      const committed = store.read(request.conversationId, request.threadId).detail?.userMessages?.find(message => message.id === request.clientMessageId)
      if (committed) return committed.text === request.text ? { ok: true } : { ok: false, error: 'This message id was already used for different text.' }
      if ((await chatTurnService.activeTurnForConversation({ conversationId: request.conversationId })).turnId) return { ok: false, error: 'Wait for the parent turn to finish before sending.' }
      if (request.threadId.startsWith('claude:')) return await claudeSessionRuntime.run(value => value.sendSubagentMessage(request))
      const { getCodexBridgeThreadStore } = await import('./lib/codex/thread-map.ts')
      const { sendCodexSubagentMessage } = await import('./lib/codex/subagent-messaging.ts')
      return await sendCodexSubagentMessage(request, getCodexBridgeThreadStore().getCodexThreadId(request.conversationId), store)
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle(
    CHAT_BACKGROUND_TASKS_GET_CHANNEL,
    async (_event, request: BrowserShellChatBackgroundTasksGetRequest): Promise<BrowserShellChatBackgroundTasksGetResponse> => {
      try {
        const conversationId = request?.conversationId?.trim() ?? ''
        if (!conversationId) return { ok: false, conversationId: '', tasks: [], error: 'Missing conversation id.' }
        return {
          ok: true,
          conversationId,
          tasks: claudeSessionRuntime.peek()?.getBackgroundTasks(conversationId) ?? [],
        }
      } catch (err) {
        return {
          ok: false,
          conversationId: request?.conversationId ?? '',
          tasks: [],
          error: err instanceof Error ? err.message : String(err),
        }
      }
    },
  )
  ipcMain.handle(
    CHAT_BACKGROUND_TASK_STOP_CHANNEL,
    async (_event, request: BrowserShellChatBackgroundTaskStopRequest): Promise<BrowserShellChatBackgroundTaskStopResponse> => {
      try {
        const conversationId = request?.conversationId ?? ''
        const taskId = request?.taskId ?? ''
        if (!conversationId || !taskId) return { status: 'unreachable', error: 'Missing conversation or task id.' }
        // Background-task registries are a Claude Code concept today; the
        // session manager answers 'unreachable' for conversations it does not
        // own, which is also the honest answer for other providers.
        return { status: await claudeSessionRuntime.ifStarted(value => value.stopBackgroundTask(conversationId, taskId), 'unreachable' as const) }
      } catch (err) {
        return { status: 'unreachable', error: err instanceof Error ? err.message : String(err) }
      }
    },
  )
  claudeSessionRuntime.subscribeBackgroundTasks((snapshot) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
        window.webContents.send(CHAT_BACKGROUND_TASKS_CHANGED_EVENT, snapshot)
      }
    }
  })
  ipcMain.handle(
    CHAT_BLOB_GET_CHANNEL,
    async (_event, request: BrowserShellChatBlobGetRequest): Promise<BrowserShellChatBlobGetResponse> => {
      try {
        const blob = await chatTurnService.readChatBlob(request?.refId ?? '')
        if (!blob) return { ok: false, error: 'Blob not found.' }
        return { ok: true, mimeType: blob.mimeType, base64: blob.base64 }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
  )
  ipcMain.on(CHAT_TURN_CANCEL_CHANNEL, (_event, request: BrowserShellChatTurnCancelRequest) => {
    recordChatSendDebugEvent('main-ipc:chat-turn-cancel-received', {
      turnId: request.turnId ?? null,
      requestId: request.requestId ?? null,
    })
    chatTurnService.cancelTurn(request)
  })
  ipcMain.on(CHAT_CONVERSATION_CANCEL_CHANNEL, (_event, request: BrowserShellChatConversationCancelRequest) => {
    recordChatSendDebugEvent('main-ipc:chat-conversation-cancel-received', {
      conversationId: request?.conversationId ?? null,
    })
    chatTurnService.cancelConversation(request?.conversationId ?? '')
  })
  ipcMain.handle(
    CHAT_TURN_STEER_CHANNEL,
    async (_event, request: BrowserShellChatTurnSteerRequest): Promise<BrowserShellChatTurnSteerResponse> => {
      const startedAt = Date.now()
      recordChatSendDebugEvent('main-ipc:chat-turn-steer-received', {
        turnId: request.turnId,
        requestId: request.requestId,
        messageLength: request.message.length,
        imageCount: request.images?.length ?? 0,
      })
      try {
        const response = await chatTurnService.steerTurn(request)
        recordChatSendDebugEvent('main-ipc:chat-turn-steer-response', {
          turnId: request.turnId,
          requestId: request.requestId,
          ok: response.ok,
          error: response.error ?? null,
          elapsedMs: Date.now() - startedAt,
        })
        return response
      } catch (err) {
        recordChatSendDebugEvent('main-ipc:chat-turn-steer-threw', {
          turnId: request.turnId,
          requestId: request.requestId,
          message: err instanceof Error ? err.message : String(err),
          elapsedMs: Date.now() - startedAt,
        })
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
  )
  ipcMain.handle(
    CHAT_PERMISSION_REPLY_CHANNEL,
    async (_event, payload: BrowserShellPermissionReplyPayload): Promise<BrowserShellPermissionReplyResponse> => {
      const { replyToSubagentPermission } = await import('./lib/chat/subagent-store.ts')
      const child = replyToSubagentPermission(payload)
      return child ? child.ok ? { ok: true } : { ok: false, error: child.error ?? 'Child permission was not accepted.' } : replyToChatPermission(payload)
    },
  )
  ipcMain.handle(
    CHAT_SET_PERMISSION_MODE_CHANNEL,
    async (_event, payload: { conversationId?: string; permissionMode?: BrowserShellPermissionMode }): Promise<boolean> => {
      const conversationId = typeof payload?.conversationId === 'string' ? payload.conversationId.trim() : ''
      const mode = payload?.permissionMode
      if (!conversationId || (mode !== 'default' && mode !== 'ask' && mode !== 'auto-approve' && mode !== 'bypass')) {
        return false
      }
      return await claudeSessionRuntime.ifStarted(value => value.setLivePermissionMode(conversationId, mode), false)
    },
  )
  ipcMain.handle(CHAT_QUESTION_RESOLVE_CHANNEL, async (_event, payload: BrowserShellQuestionResolvePayload) => {
    return await chatTurnService.resolveAsyncQuestion(payload)
      ? { ok: true }
      : { ok: false, error: 'This question is no longer available.' }
  })
  ipcMain.handle(
    CHAT_PLAN_REPLY_CHANNEL,
    async (_event, payload: BrowserShellPlanReplyPayload): Promise<BrowserShellPlanReplyResponse> => {
      try {
        const response = await respondToRuntimeManagedAgentPlan(payload)
        if (!await chatTurnService.recordPlanResolved(payload, response)) {
          return { ok: false, error: 'This plan is no longer awaiting a response.' }
        }
        return response
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
  )
  registerFindInPageHandlers()
  registerWarmNewtabSurfaceHandlers()
  registerOmnibarOverlayHandlers()
  registerWindowDragHandlers()
  registerTabSearchHandlers()
  registerSplitWithTabHandlers()
  registerTabHoverCardHandlers()
  registerTabContextMenuHandlers(source => {
    const current = spaceForWindow(source)
    return {
      currentSpaceId: current?.id,
      spaces: current && getWindowContext(source).mode === 'browser'
        ? spaceRegistry.list().filter(space => space.profileId === current.profileId && !deletingSpaceIds.has(space.id))
        : [],
    }
  })
  registerTooltipHandlers()
  registerBrowserShortcuts({
    resolveMainHandler: id => {
      if (!MAIN_WINDOW_ACTION_IDS.includes(id) && !getRadiusConfig().read().actions?.custom?.some(action => action.id === id)) return undefined
      return options => {
        const window = focusedBrowserShellWindowForShortcut(options)
        if (!window) return
        const runtime = browserWindowRuntimes.get(window.id)
        if (!runtime || isBrowserTabShortcutTerminalFocused(window.id)) {
          dispatchBrowserShortcut(id, { ...options, targetWindow: window }); return
        }
        const selection = windowSelectionForShortcut(id)
        if (selection) {
          void runtime.executeWhenReady({ type: 'select', target: selection })
            .catch(error => console.error('[main-selection]', error))
          return
        }
        const { model } = runtime.session.synchronize()
        if (id === 'tabs.split-right') {
          // A focused page can also forward the same key to the renderer.
          window.webContents.send(BROWSER_SHORTCUT_TRIGGER_CHANNEL, { id, handledByMain: true } satisfies BrowserShortcutTriggerEvent)
          if (model.activeTabId === null || options.targetTabId !== undefined && options.targetTabId !== model.activeTabId) return
          void runtime.executeWhenReady({ type: 'capability', capability: 'splits', command: 'open-url',
            argument: { tabId: model.activeTabId, direction: 'right',
              url: FOCUSED_NEWTAB_URL, expectedRevision: model.revision, expectedLayoutRevision: model.layoutRevision } })
            .catch(error => console.error('[main-split]', error))
          return
        }
        void runtime.executeWhenReady({ type: 'capability', capability: 'omnibox', command: 'perform-action',
          argument: { actionId: id, tabId: model.activeTabId } })
          .catch(error => console.error('[main-actions]', error))
      }
    },
    mainHandlers: {
      'dev-tools.toggle-rampart-preview': (options) => {
        const window = focusedBrowserShellWindowForShortcut(options)
        if (!window || isBrowserTabShortcutTerminalFocused(window.id)) return
        void toggleRampartPreview()
      },
      ...createProfileSpaceShortcutHandlers({
        resolveWindow: options => options.targetWindow
          ?? (options.source === 'menu' ? focusedBrowserShellWindowForShortcut(options) : null),
        isBrowserWindow: window => getWindowContext(window).mode === 'browser',
        focusAdjacentPane: (window, direction) => {
          const runtime = browserWindowRuntimes.get(window.id)
          if (!runtime || !hasSplitPaneShortcutScope(window.webContents.id)) return
          const { model } = runtime.session.synchronize()
          const pane = adjacentSplitPane(activeSlotPanes(model.layout), model.activeTabId, direction)
          if (pane) return runtime.executeWhenReady({ type: 'select',
            target: { kind: 'tab', tabId: pane.tabId, cellId: pane.id }, expectedRevision: model.revision })
        },
        spaceIds: window => spaceRegistry.project(spaceForWindow(window)?.id ?? null).map(space => space.id),
        spaces: profileSpaces,
        onError: error => console.error('[spaces] Cannot switch Space:', error),
      }),
      'app.open-config': (options) => {
        const window = focusedBrowserShellWindowForShortcut(options)
        if (!window) return
        void openRadiusConfigInTab(url => sendOpenUrlInTab(window, { url, active: true }))
          .catch(error => console.error('[config] Cannot open configuration:', error))
      },
      'tabs.new': (options) => {
        const window = focusedBrowserShellWindowForShortcut(options)
        if (!window) return
        const runtime = browserWindowRuntimes.get(window.id)
        if (runtime && !isBrowserTabShortcutTerminalFocused(window.id)) {
          void runtime.executeWhenReady({ type: 'capability', capability: 'omnibox', command: 'new-tab' })
            .catch(error => console.error('[main-omnibox]', error))
          return
        }
        // AppKit windows open the command palette without creating a tab.
        // Keep this before both the menu and warm-newtab fast paths; the
        // renderer also preserves a focused terminal's local Cmd+T behavior.
        if (
          getNativeBrowserShellIdForWebContents(window.webContents) ||
          isBrowserTabShortcutTerminalFocused(window.id)
        ) {
          dispatchBrowserShortcut('tabs.new', {
            source: options.source,
            targetWindow: window,
          })
          return
        }
        if (options.source === 'menu') {
          const created = createNativeBlankBrowserTab(window)
          if (created) {
            requestNewTabAddressBarFocus(window, created.targetTabId, created.cause)
          }
          return
        }
        scheduleNativeBlankBrowserTabShortcut(window)
      },
      'address-bar.focus': (options) => {
        const window = focusedBrowserShellWindowForShortcut(options)
        if (!window) return
        const runtime = browserWindowRuntimes.get(window.id)
        if (!runtime) { dispatchBrowserShortcut('address-bar.focus', { source: options.source, targetWindow: window }); return }
        void runtime.executeWhenReady({ type: 'capability', capability: 'omnibox', command: 'focus-address' })
          .catch(error => console.error('[main-omnibox]', error))
      },
      ...Object.fromEntries((['actions.open', 'tabs.search'] as const).map(id => [id, (options: BrowserShortcutDispatchOptions) => {
        const window = focusedBrowserShellWindowForShortcut(options)
        if (!window) return
        const runtime = browserWindowRuntimes.get(window.id)
        if (!runtime) { dispatchBrowserShortcut(id, { source: options.source, targetWindow: window }); return }
        void runtime.executeWhenReady({ type: 'capability', capability: 'omnibox', command: id === 'actions.open' ? 'actions' : 'search-tabs' })
          .catch(error => console.error('[main-omnibox]', error))
      }])),
      'tabs.close': (options) => {
        const window = focusedBrowserShellWindowForShortcut(options)
        if (!window) return
        const runtime = browserWindowRuntimes.get(window.id)
        if (runtime && !isBrowserTabShortcutTerminalFocused(window.id)) {
          const model = runtime.session.getSnapshot().model, tabId = model.activeTabId
          if (tabId === null) return
          const pinned = new Set(model.states.filter(tab => tab.pinned).map(tab => tab.id))
          const target = resolvePinnedTabCloseShortcutTarget({ tabId, pinned: pinned.has(tabId) },
            model.ids.map(tabId => ({ tabId, pinned: pinned.has(tabId) })), model.layout)
          if (target !== null) void runtime.executeWhenReady(target === undefined
            ? { type: 'close', tabId } : { type: 'activate', tabId: target }).catch(error => console.error('[native-close]', error))
          return
        }
        if (
          isBrowserTabShortcutTerminalFocused(window.id) ||
          !closeNativeActiveTabForShortcut(window)
        ) {
          dispatchBrowserShortcut('tabs.close', {
            source: options.source,
            targetWindow: window,
          })
        }
      },
      'tabs.reopen-closed': (options) => {
        const window = focusedBrowserShellWindowForShortcut(options)
        if (!window) return
        const runtime = browserWindowRuntimes.get(window.id)
        if (!runtime) { dispatchBrowserShortcut('tabs.reopen-closed', { source: options.source, targetWindow: window }); return }
        void runtime.executeWhenReady({ type: 'capability', capability: 'recently-closed', command: 'restore' })
          .catch(error => console.error('[native-undo]', error))
      },
      'tabs.split': (options) => {
        const window = focusedBrowserShellWindowForShortcut(options)
        if (!window) return
        if (requestNativeBrowserShellSplitMenu(window.webContents)) return
        dispatchBrowserShortcut('tabs.split', {
          source: options.source,
          targetWindow: window,
        })
      },
      'sidebar.toggle': (options) => {
        const window = focusedBrowserShellWindowForShortcut(options)
        if (!window) return
        const sender = window.webContents
        if (getNativeBrowserShellIdForWebContents(sender)) {
          requestNativeBrowserShellSidebarToggle(sender)
          return
        }
        dispatchBrowserShortcut('sidebar.toggle', {
          source: options.source,
          targetWindow: window,
        })
      },
      'app.open-settings': (options) => {
        const window = focusedBrowserShellWindowForShortcut(options)
        openSettingsWindow({ profileId: window ? profileWindowManager.getWindowProfileId(window.id) ?? undefined : undefined })
      },
      'help.shortcuts': (options) => {
        const window = focusedBrowserShellWindowForShortcut(options)
        openSettingsWindow({
          section: 'shortcuts',
          shortcutReference: true,
          profileId: window ? profileWindowManager.getWindowProfileId(window.id) ?? undefined : undefined,
        })
      },
      'app.new-incognito-window': () => {
        void openPrivateBrowsingWindow()
      },
      'app.close-window': () => {
        const focused = BrowserWindow.getFocusedWindow()
        if (focused && !focused.isDestroyed()) focused.close()
      },
    },
  })
  startupDebug('main:before-restore-initial-windows', {
    windowCount: BrowserWindow.getAllWindows().length,
  })
  try {
    await restoreStartupNuxOrInitialBrowserWindows(hasStoredProfilesBeforeBootstrap)
    completeStartupTabRestore(true)
  } catch (error) {
    completeStartupTabRestore(false)
    reportTabSessionFailure('startup', 'failed', { error })
    throw error
  } finally {
    // Native onboarding starts auth callback routing as soon as its window opens.
    // Without it, wait for the browser window so a relaunch can receive the result.
    startWorkOSAuthCallbackRouting()
    markDefaultBrowserUrlRoutingReady({ openUrlInProfile, resolveProfileId: resolveExternalLinkProfileId })
    markExternalFileRoutingReady({ openUrlInProfile, resolveProfileId: resolveExternalLinkProfileId })
    startupDebug('main:after-restore-initial-windows', {
      windowCount: BrowserWindow.getAllWindows().length,
    })
    scheduleStartupAgentRuntimeProvisioning('initial-window-restore-complete')
    scheduleStartupRadiusCommandRepair('initial-window-restore-complete')
    scheduleMacOSDockRepair()
  }
  startBrowserShellAutoUpdater()
  app.on('activate', () => {
    startupDebug('main:app-activate', {
      windowCount: BrowserWindow.getAllWindows().length,
    })
    if (startupNativeNuxInProgress) {
      createMacNativeSettingsBridge().focusNuxWindow()
      return
    }
    if (BrowserWindow.getAllWindows().length === 0) {
      createAndRegisterManagedWindow()
      return
    }
    // A Space's runtime stays alive while hidden. Dock activation must not
    // leave Radius with no reachable window after the visible Space closes.
    const browserWindows = BrowserWindow.getAllWindows().filter(window =>
      !window.isDestroyed() && getWindowContext(window).mode === 'browser'
      && profileWindowManager.getWindowProfileId(window.id))
    if (!browserWindows.some(window => profileSpaceHost(window).isVisible() && !profileSpaceHost(window).isMinimized())) {
      const lastSpaceId = readLastActiveSpace()
      const window = browserWindows.find(window =>
        spaceForWindow(window)?.id === lastSpaceId) ?? browserWindows[0]
      if (window) {
        revealBrowserSpaceWindow(window)
      }
    }
  })
  startupDebug('main:when-ready:end', {
    windowCount: BrowserWindow.getAllWindows().length,
  })
})

app.on('window-all-closed', () => {
  startupDebug('main:window-all-closed', {
    appQuitRequested,
    startupNativeNuxInProgress,
    workOSAuthRoutingReady,
    windows: startupWindowLifecycleSnapshot(),
  })
  // An update restart empties the windows itself and then asks the updater to
  // quit and relaunch. Quitting here would install without relaunching, and
  // onboarding must not hold a restart the user accepted from its update prompt.
  if (updateRestartWindowClose.allClosed()) {
    startupDebug('main:window-all-closed:update-restart')
    return
  }
  if (startupNativeNuxInProgress && !appQuitRequested) {
    const nativeNuxFocused = createMacNativeSettingsBridge().focusNuxWindow()
    startupDebug('main:window-all-closed:native-nux-guard', {
      nativeNuxFocused,
      appQuitRequested,
      startupNativeNuxInProgress,
      windows: startupWindowLifecycleSnapshot(),
    })
    if (nativeNuxFocused) return
  }
  startupDebug('main:window-all-closed:quit-request', {
    appQuitRequestedBeforeRequest: appQuitRequested,
  })
  quitDiagnostics.begin('window-all-closed')
  app.quit()
})

async function prepareAppQuit(): Promise<void> {
  quitDiagnostics.setPhase('saving')
  // Drain the existing native-session acknowledgement before any teardown can
  // destroy the renderer or cancel its debounced final tab/layout save.
  await flushBrowserSessionsBeforeQuit(BrowserWindow.getAllWindows(), {
    eligible: (window) => {
      if (window.isDestroyed() || window.webContents.isDestroyed()) return false
      if (!shouldPersistWindowTabSession(window)) return false
      const profileId = profileWindowManager.getWindowProfileId(window.id)
      return Boolean(profileId && profileIdShouldPersistBrowserState(profileId))
    },
    flush: window => quitDiagnostics.step(`session-flush:${window.id}`, async () => {
      const flushed = await flushTabSessionForWindow(window, 'quit')
      quitDiagnostics.record('session-flush', { windowId: window.id, flushed }, flushed ? 'info' : 'warn')
      return flushed
    }),
    failed: (window, error) => {
      // A flush that answered, declined or timed out has reported itself.
      if (error !== undefined) reportTabSessionFailure('flush', 'failed', { error, phase: 'quit:exception' })
      console.warn('[browser-shell] final native tab session flush failed', {
        windowId: window.id,
        error,
      })
    },
  })
  // Renderer localStorage commits are batched for seconds; a quit that later
  // falls through to app.exit() would drop them. Flush first, synchronously.
  quitDiagnostics.step('session-storage', () => flushSessionsStorage(liveWindowSessions()))
}

async function runAppQuitCleanup(): Promise<void> {
  // All windows have agreed to quit. Record the end even if the native close
  // callback was bypassed; finish is a no-op once a run is settled.
  nativeNuxAnalytics.finish(false)
  quitDiagnostics.setPhase('cleaning')
  recentChatMenu.stop()
  quitDiagnostics.step('browser-sync', () => browserSync.stop())
  await quitDiagnostics.step('terminals', () => stopLoadedTerminalRuntime())
  quitDiagnostics.step('project-settings-watchers', () => shutdownProjectSettingsWatchers())
  const cleanup = Promise.allSettled([
    quitDiagnostics.step('chat-storage', closeChatStorage),
    quitDiagnostics.step('recently-closed-storage', closeUndoLedgerStorage),
    quitDiagnostics.step('content-extraction', closeContentFetchRuntime),
    quitDiagnostics.step('automation-server', () => Promise.resolve().then(() => stopRadiusAutomationServer())),
    quitDiagnostics.step('worktree-setup', () => browserShellWorktreeSetupService.stopAll()),
    quitDiagnostics.step('worktree-deletions', () => waitForActiveWorktreeDeletions()),
    quitDiagnostics.step('settings-router', () => shutdownSettingsRouter()),
    quitDiagnostics.step('git-watchers', () => { stopProjectGitIpc(); return closeAllProjectGitChangeWatches() }),
    // Detach the browser harness's CDP sessions; Electron tears down the pages.
    quitDiagnostics.step('browser-harness', () => browserSessions.disposeAll('quit')),
    // Persistent Claude Code SDK sessions (and their background tasks) die with the app.
    quitDiagnostics.step('claude-sessions', closeAllClaudeCodeSessions),
    quitDiagnostics.step('acp-sessions', () => import('@main/lib/acp/runner.ts')
      .then(({ closeAllAcpSessions }) => closeAllAcpSessions())),
    // Let chat turns that are already being reported to the backend land.
    quitDiagnostics.step('chat-telemetry', () => import('@main/lib/observability/chat-telemetry/chat-turn-recorder.ts')
      .then(({ chatTurnTelemetryRecorder }) => chatTurnTelemetryRecorder.flush(2_000))),
  ]).then((results) => {
    for (const result of results) {
      if (result.status === 'rejected') {
        console.warn('[browser-shell] quit cleanup failed', result.reason)
      }
    }
  })

  let timeout: ReturnType<typeof setTimeout> | null = null
  try {
    await Promise.race([
      cleanup,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          reject(new Error(`Quit cleanup timed out after ${APP_QUIT_CLEANUP_TIMEOUT_MS}ms`))
        }, APP_QUIT_CLEANUP_TIMEOUT_MS)
      }),
    ])
    quitDiagnostics.setPhase('ready')
    // The SDK drains normal exits in its final will-quit listener. Only the
    // app.exit fallback needs our own bounded drain; do not delay healthy quits.
  } finally {
    if (timeout) clearTimeout(timeout)
  }
}

app.on('before-quit', (event) => {
  if (globalRestart.active && !globalRestart.committing) { event.preventDefault(); return }
  if (updateRestartExitGuard.beforeQuit(event)) return
  if (appQuitLifecycle.phase === 'idle') quitDiagnostics.begin()
  quitDiagnostics.record('before-quit', { lifecyclePhase: appQuitLifecycle.phase, defaultPrevented: event.defaultPrevented })
  startupDebug('main:before-quit', {
    appQuitRequestedBeforeEvent: appQuitRequested,
    quitPhase: appQuitLifecycle.phase,
    defaultPrevented: event.defaultPrevented,
    windows: startupWindowLifecycleSnapshot(),
  })
  appQuitLifecycle.beforeQuit(event)
})

app.on('will-quit', (event) => {
  quitDiagnostics.record('will-quit', { lifecyclePhase: appQuitLifecycle.phase, defaultPrevented: event.defaultPrevented })
  startupDebug('main:will-quit', {
    appQuitRequested,
    defaultPrevented: event.defaultPrevented,
    windows: startupWindowLifecycleSnapshot(),
  })
  appQuitLifecycle.willQuit(event)
})

app.on('quit', (_event, exitCode) => {
  quitDiagnostics.finish('exited', { exitCode })
  startupDebug('main:quit', {
    appQuitRequested,
    exitCode,
    windows: startupWindowLifecycleSnapshot(),
  })
})

function requestQuitFromSignal(signal: NodeJS.Signals): void {
  quitDiagnostics.begin(signal)
  startupDebug('main:signal-quit', { signal })
  appQuitRequested = true
  if (app.isReady()) {
    app.quit()
  } else {
    app.exit(0)
  }
}

process.once('SIGINT', () => requestQuitFromSignal('SIGINT'))
process.once('SIGTERM', () => requestQuitFromSignal('SIGTERM'))
