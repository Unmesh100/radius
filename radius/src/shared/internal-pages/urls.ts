import {
  RADIUS_CORE_EXTENSION_ID,
  buildRadiusCoreSurfaceUrl,
  buildRadiusCoreExtensionSurfaceUrl,
  mayHaveUrlScheme,
  parseRadiusCoreExtensionSurfaceUrl,
  parseRadiusCoreSurfaceFromUrl,
} from '../radius-core-surfaces'
import {
  metadataWithRadiusCoreSurfaceInstance,
} from '../radius-core-surfaces/surface-metadata'
import { withInitialChatComposerFocus } from '../chat/chat-url'
import type { ProjectGitDiffMode } from '../project-git/contracts'
import type { ProjectGitDiffTurnFileMessage } from './contracts/diffs'

export const RADIUS_INTERNAL_PAGE_SCHEME = 'radius'
export const RADIUS_URL_PREFIX = `${RADIUS_INTERNAL_PAGE_SCHEME}://`
export const CHROME_URL_PREFIX = 'chrome://'

export const NEWTAB_URL = 'radius://chat/'
export const FOCUSED_NEWTAB_URL = withInitialChatComposerFocus(NEWTAB_URL)
export const LEGACY_NEWTAB_URL = 'radius://newtab/'
export const TERMINAL_URL = 'radius://terminal/'
export const DIFFS_URL = 'radius://diffs/'
export const FILES_URL = 'radius://files/'
export const FILE_VIEWER_LAB_URL = 'radius://file-viewer-lab/'
export const PROJECT_SETTINGS_URL = 'radius://project-settings/'
export const DIALOG_PLAYGROUND_URL = 'radius://dialog-playground/'
export const CHROME_DOWNLOADS_URL = 'chrome://downloads'
export const DOWNLOADS_URL = CHROME_DOWNLOADS_URL
export const CHROME_HISTORY_URL = 'chrome://history'
export const CHROME_BOOKMARKS_URL = 'chrome://bookmarks'
export const MAX_SPLIT_URL_LENGTH = 16_384

const RADIUS_CORE_ALIAS_HOSTS = new Set([
  'chat',
  'dialog-playground',
  'diffs',
  'file-viewer-lab',
  'files',
  'newtab',
  'project-settings',
  'terminal',
])

export const PROJECT_SETTINGS_SECTION_IDS = [
  'environment',
  'git',
  'scripts',
] as const

export type ProjectSettingsSectionId = (typeof PROJECT_SETTINGS_SECTION_IDS)[number]

export interface ProjectSettingsPageUrlPayload {
  projectPath: string
  projectLabel?: string | null
  section?: ProjectSettingsSectionId | null
}

export interface TerminalPopoutPageUrlPayload {
  scopeId: string
  conversationId: string
  terminalInstanceId: string
  terminalTabs?: TerminalPopoutPageTabsState | null
  projectPath?: string | null
  projectLabel?: string | null
  allowHomeDirectory?: boolean
  transferTerminalTabs?: boolean
  ownerBrowserTabId?: number | null
  automationGroupId?: string | null
}

export interface TerminalPopoutPageTabState {
  instanceId: string
  ordinal: number
}

export interface TerminalPopoutPageTabsState {
  tabs: TerminalPopoutPageTabState[]
  activeInstanceId: string
  nextOrdinal: number
}

export interface ProjectGitDiffPageUrlPayload {
  projectPath: string
  projectLabel?: string | null
  initialFilePath?: string | null
  conversationId?: string | null
  turnId?: string | null
  turnIndex?: number | null
  turnFiles?: ProjectGitDiffTurnFileMessage[] | null
  mode?: ProjectGitDiffMode | null
  baseBranch?: string | null
}

export interface FileViewerPageUrlPayload {
  filePath: string
  line?: number | null
  column?: number | null
  workspacePath?: string | null
}

const PROJECT_GIT_DIFF_TURN_FILES_QUERY_MAX_CHARS = 200_000

function positiveIntegerValue(value: unknown): number | null {
  const numeric = typeof value === 'number' ? value : Number.NaN
  if (!Number.isSafeInteger(numeric) || numeric < 1) return null
  return numeric
}

function parsePositiveIntegerText(value: string | null): number | null {
  if (!value) return null
  const numeric = Number(value)
  if (!Number.isSafeInteger(numeric) || numeric < 1) return null
  return numeric
}

function normalizedNullableText(value: string | null | undefined): string | null {
  const normalized = value?.trim() ?? ''
  return normalized || null
}

function decodeUrlPathname(pathname: string): string {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return pathname
  }
}

function parsePathLineColumnSuffix(value: string): FileViewerPageUrlPayload | null {
  const normalized = value.trim()
  if (!normalized) return null
  const lineColumnMatch = /^(.+):(\d+):(\d+)$/u.exec(normalized)
  const lineMatch = lineColumnMatch ? null : /^(.+):(\d+)$/u.exec(normalized)
  const filePath = lineColumnMatch?.[1] ?? lineMatch?.[1] ?? normalized
  if (!filePath.startsWith('/')) return null
  return {
    filePath,
    line: parsePositiveIntegerText(lineColumnMatch?.[2] ?? lineMatch?.[2]),
    column: parsePositiveIntegerText(lineColumnMatch?.[3]),
  }
}

function parseEncodedPathLineColumnSuffix(value: string): FileViewerPageUrlPayload | null {
  // Parse routing suffixes before decoding so an encoded filename delimiter
  // such as `%3A123` remains part of the path instead of becoming `:line`.
  const payload = parsePathLineColumnSuffix(value)
  return payload ? { ...payload, filePath: decodeUrlPathname(payload.filePath) } : null
}

/**
 * `new URL(rawUrl)`, skipped (null) when the scheme cannot be one of `schemes`.
 * Callers must only act on those protocols; null also means "did not parse".
 */
function parseUrlWithScheme(rawUrl: string, schemes: readonly string[]): URL | null {
  if (!schemes.some((scheme) => mayHaveUrlScheme(rawUrl, scheme))) return null
  try {
    return new URL(rawUrl)
  } catch {
    return null
  }
}

const LOCAL_FILE_REFERENCE_SCHEMES = ['file', 'chrome-extension'] as const
const RADIUS_PAGE_SCHEMES = ['radius', 'chrome-extension'] as const
const BROWSER_RENDERED_LOCAL_FILE_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.xhtml',
  '.mhtml',
  '.mht',
])

export function isBrowserRenderedLocalFilePath(filePath: string): boolean {
  const lastSlash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  const fileName = lastSlash >= 0 ? filePath.slice(lastSlash + 1) : filePath
  const lastDot = fileName.lastIndexOf('.')
  if (lastDot < 0) return false
  return BROWSER_RENDERED_LOCAL_FILE_EXTENSIONS.has(fileName.slice(lastDot).toLowerCase())
}

export function parseLocalFileReferenceUrl(
  rawUrl: string | undefined | null,
  extensionId = RADIUS_CORE_EXTENSION_ID,
): FileViewerPageUrlPayload | null {
  const input = rawUrl?.trim() ?? ''
  return parseTrimmedLocalFileReference(input, parseUrlWithScheme(input, LOCAL_FILE_REFERENCE_SCHEMES), extensionId)
}

/** `url` must be `new URL(input)` (or null when that fails or is not a file/extension URL). */
function parseTrimmedLocalFileReference(
  input: string,
  url: URL | null,
  extensionId = RADIUS_CORE_EXTENSION_ID,
): FileViewerPageUrlPayload | null {
  if (!input) return null

  // Markdown parsers serialize spaces and other path characters before this
  // hook sees an absolute local href. Decode only the parsed path so encoded
  // filename colons cannot be mistaken for line/column routing suffixes.
  const directPath = parseEncodedPathLineColumnSuffix(input)
  if (directPath) return directPath

  if (!url) return null
  try {
    if (url.protocol !== 'file:') {
      if (url.protocol !== 'chrome-extension:' || url.hostname !== extensionId) return null
      const decodedPathname = decodeUrlPathname(url.pathname)
      if (decodedPathname === '/pages' || decodedPathname.startsWith('/pages/')) return null
    }
    const pathPayload = parseEncodedPathLineColumnSuffix(url.pathname)
    if (!pathPayload) return null
    return {
      ...pathPayload,
      line: parsePositiveIntegerText(url.searchParams.get('line')) ?? pathPayload.line,
      column: parsePositiveIntegerText(url.searchParams.get('column')) ?? pathPayload.column,
    }
  } catch {
    return null
  }
}

export function shouldRenderLocalFileUrl(url: URL | null, reference: FileViewerPageUrlPayload): boolean {
  return url?.protocol === 'file:' && !url.hostname &&
    reference.line == null && reference.column == null && isBrowserRenderedLocalFilePath(reference.filePath)
}

function parseTrimmedFileViewerReference(input: string, url: URL | null): FileViewerPageUrlPayload | null {
  const reference = parseTrimmedLocalFileReference(input, url)
  return reference && !shouldRenderLocalFileUrl(url, reference) ? reference : null
}

function normalizeTerminalTabsState(value: unknown): TerminalPopoutPageTabsState | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (!Array.isArray(record.tabs)) return null
  const tabs = record.tabs.flatMap((candidate): TerminalPopoutPageTabState[] => {
    if (!candidate || typeof candidate !== 'object') return []
    const tab = candidate as Record<string, unknown>
    const instanceId = typeof tab.instanceId === 'string' ? tab.instanceId.trim() : ''
    const ordinal = positiveIntegerValue(tab.ordinal)
    if (!instanceId || ordinal === null) return []
    return [{ instanceId, ordinal }]
  })
  if (tabs.length === 0) return null
  const requestedActiveInstanceId = typeof record.activeInstanceId === 'string'
    ? record.activeInstanceId.trim()
    : ''
  const activeInstanceId = tabs.some((tab) => tab.instanceId === requestedActiveInstanceId)
    ? requestedActiveInstanceId
    : tabs[0].instanceId
  const requestedNextOrdinal = positiveIntegerValue(record.nextOrdinal)
  const minimumNextOrdinal = Math.max(...tabs.map((tab) => tab.ordinal)) + 1
  return {
    tabs,
    activeInstanceId,
    nextOrdinal: Math.max(requestedNextOrdinal ?? minimumNextOrdinal, minimumNextOrdinal),
  }
}

function parseTerminalTabsState(rawValue: string | null): TerminalPopoutPageTabsState | null {
  if (!rawValue) return null
  try {
    return normalizeTerminalTabsState(JSON.parse(rawValue))
  } catch {
    return null
  }
}

function normalizeProjectGitDiffTurnFilesForUrl(
  files: ProjectGitDiffTurnFileMessage[] | null | undefined,
): ProjectGitDiffTurnFileMessage[] {
  if (!Array.isArray(files)) return []
  return files.flatMap((file) => {
    const path = typeof file.path === 'string' ? file.path.trim() : ''
    if (!path) return []
    const projectPath = typeof file.projectPath === 'string' ? file.projectPath.trim() : ''
    const additions = Number(file.additions)
    const deletions = Number(file.deletions)
    const firstChangedLine = Number(file.firstChangedLine)
    return [{
      path,
      ...(projectPath ? { projectPath } : {}),
      additions: Number.isFinite(additions) ? additions : 0,
      deletions: Number.isFinite(deletions) ? deletions : 0,
      ...(typeof file.displayDiffContent === 'string' ? { displayDiffContent: file.displayDiffContent } : {}),
      ...(typeof file.diffContent === 'string' ? { diffContent: file.diffContent } : {}),
      ...(Number.isFinite(firstChangedLine) ? { firstChangedLine } : {}),
    }]
  })
}

function encodeProjectGitDiffTurnFilesForUrl(
  files: ProjectGitDiffTurnFileMessage[] | null | undefined,
): string | null {
  const normalized = normalizeProjectGitDiffTurnFilesForUrl(files)
  if (normalized.length === 0) return null
  const serialized = JSON.stringify(normalized)
  return serialized.length <= PROJECT_GIT_DIFF_TURN_FILES_QUERY_MAX_CHARS ? serialized : null
}

function parseProjectGitDiffTurnFilesFromUrl(value: string | null): ProjectGitDiffTurnFileMessage[] | undefined {
  if (!value) return undefined
  try {
    const normalized = normalizeProjectGitDiffTurnFilesForUrl(JSON.parse(value) as ProjectGitDiffTurnFileMessage[])
    return normalized.length > 0 ? normalized : undefined
  } catch {
    return undefined
  }
}

function isRootPath(url: URL): boolean {
  return url.pathname === '/' || url.pathname === ''
}

function isRadiusInternalPageProtocol(url: URL): boolean {
  return url.protocol === `${RADIUS_INTERNAL_PAGE_SCHEME}:`
}

function isRadiusCoreAliasHost(url: URL): boolean {
  return RADIUS_CORE_ALIAS_HOSTS.has(url.hostname)
}

function isRadiusNewtabRoute(url: URL): boolean {
  if (!isRadiusInternalPageProtocol(url) || !isRootPath(url)) return false
  if (url.hostname === 'newtab' || url.hostname === 'new-tab-page') return true
  return url.hostname === 'chat' && !url.searchParams.has('id')
}

function isChromeNewtabAliasRoute(url: URL): boolean {
  return url.protocol === 'chrome:' &&
    (url.hostname === 'newtab' || url.hostname === 'new-tab-page') &&
    isRootPath(url)
}

function isChromeDownloadsRoute(url: URL): boolean {
  return url.protocol === 'chrome:' && url.hostname === 'downloads' && isRootPath(url)
}

/** The Radius Core extension page for `surfaceName`, or its `radius://<surfaceName>/` route. */
function isRadiusCoreSurfacePageUrl(url: URL, surfaceName: string): boolean {
  if (parseRadiusCoreSurfaceFromUrl(url)?.surfaceName === surfaceName) return true
  return isRadiusInternalPageProtocol(url) && url.hostname === surfaceName && isRootPath(url)
}

export function isNewtabUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl) return false
  const url = parseUrlWithScheme(rawUrl, ['radius', 'chrome'])
  return url ? isRadiusNewtabRoute(url) || isChromeNewtabAliasRoute(url) : false
}

export function isDownloadsUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl) return false

  try {
    const url = new URL(rawUrl)
    if (isRadiusInternalPageProtocol(url)) {
      return isLegacyDownloadsInternalPageUrl(url)
    }
    return isChromeDownloadsRoute(url)
  } catch {
    return false
  }
}

export function isPrintPreviewUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl) return false

  try {
    const url = new URL(rawUrl)
    return (url.protocol === 'chrome:' || url.protocol === `${RADIUS_INTERNAL_PAGE_SCHEME}:`) &&
      url.hostname === 'print' &&
      (url.pathname === '/' || url.pathname === '')
  } catch {
    return false
  }
}

export function buildTerminalPopoutPageUrl(payload: TerminalPopoutPageUrlPayload): string {
  const url = new URL(TERMINAL_URL)
  url.searchParams.set('scopeId', payload.scopeId)
  url.searchParams.set('conversationId', payload.conversationId)
  url.searchParams.set('terminalInstanceId', payload.terminalInstanceId)
  const projectPath = payload.projectPath?.trim()
  if (projectPath) url.searchParams.set('projectPath', projectPath)
  const projectLabel = payload.projectLabel?.trim()
  if (projectLabel) url.searchParams.set('projectLabel', projectLabel)
  if (payload.allowHomeDirectory) url.searchParams.set('allowHomeDirectory', '1')
  if (payload.transferTerminalTabs) url.searchParams.set('transferTerminalTabs', '1')
  if (payload.terminalTabs) url.searchParams.set('terminalTabs', JSON.stringify(payload.terminalTabs))
  const ownerBrowserTabId = positiveIntegerValue(payload.ownerBrowserTabId)
  if (ownerBrowserTabId !== null) url.searchParams.set('ownerBrowserTabId', String(ownerBrowserTabId))
  if (payload.automationGroupId?.trim()) url.searchParams.set('automationGroupId', payload.automationGroupId.trim())
  return url.toString()
}

export function buildRadiusCoreTerminalPopoutPageUrl(payload: TerminalPopoutPageUrlPayload): string {
  const query: Record<string, string | boolean | null | undefined> = {
    scopeId: payload.scopeId,
    conversationId: payload.conversationId,
    terminalInstanceId: payload.terminalInstanceId,
    projectPath: payload.projectPath?.trim() || null,
    projectLabel: payload.projectLabel?.trim() || null,
    allowHomeDirectory: payload.allowHomeDirectory ? '1' : null,
    transferTerminalTabs: payload.transferTerminalTabs ? '1' : null,
    terminalTabs: payload.terminalTabs ? JSON.stringify(payload.terminalTabs) : null,
    ownerBrowserTabId: positiveIntegerValue(payload.ownerBrowserTabId)?.toString() ?? null,
    automationGroupId: payload.automationGroupId?.trim() || null,
  }
  return buildRadiusCoreSurfaceUrl('terminal', { query }) ?? buildTerminalPopoutPageUrl(payload)
}

export function buildProjectGitDiffPageUrl(payload: ProjectGitDiffPageUrlPayload): string {
  const url = new URL(DIFFS_URL)
  url.searchParams.set('projectPath', payload.projectPath)
  const projectLabel = payload.projectLabel?.trim()
  if (projectLabel) url.searchParams.set('projectLabel', projectLabel)
  const initialFilePath = payload.initialFilePath?.trim()
  if (initialFilePath) url.searchParams.set('initialFilePath', initialFilePath)
  const conversationId = payload.conversationId?.trim()
  if (conversationId) url.searchParams.set('conversationId', conversationId)
  const turnId = payload.turnId?.trim()
  if (turnId) url.searchParams.set('turnId', turnId)
  if (Number.isSafeInteger(payload.turnIndex) && (payload.turnIndex ?? -1) >= 0) {
    url.searchParams.set('turnIndex', String(payload.turnIndex))
  }
  const turnFiles = encodeProjectGitDiffTurnFilesForUrl(payload.turnFiles)
  if (turnFiles) url.searchParams.set('turnFiles', turnFiles)
  const mode = normalizeProjectGitDiffMode(payload.mode)
  if (mode) url.searchParams.set('mode', mode)
  const baseBranch = payload.baseBranch?.trim()
  if (baseBranch) url.searchParams.set('baseBranch', baseBranch)
  return url.toString()
}

export function buildRadiusCoreProjectGitDiffPageUrl(payload: ProjectGitDiffPageUrlPayload): string {
  const turnFiles = encodeProjectGitDiffTurnFilesForUrl(payload.turnFiles)
  const query: Record<string, string | null | undefined> = {
    projectPath: payload.projectPath,
    projectLabel: payload.projectLabel?.trim() || null,
    initialFilePath: payload.initialFilePath?.trim() || null,
    conversationId: payload.conversationId?.trim() || null,
    turnId: payload.turnId?.trim() || null,
    turnIndex: Number.isSafeInteger(payload.turnIndex) && (payload.turnIndex ?? -1) >= 0
      ? String(payload.turnIndex)
      : null,
    turnFiles,
    mode: normalizeProjectGitDiffMode(payload.mode),
    baseBranch: payload.baseBranch?.trim() || null,
  }
  const url = buildRadiusCoreSurfaceUrl('diffs', { query }) ?? buildProjectGitDiffPageUrl(payload)
  if (!turnFiles || url.length <= MAX_SPLIT_URL_LENGTH) return url

  // Larger reviews deliver patches over the diffs page bridge after navigation.
  const compactUrl = new URL(url)
  compactUrl.searchParams.delete('turnFiles')
  return compactUrl.toString()
}

export function buildFileViewerPageUrl(payload: FileViewerPageUrlPayload): string {
  const url = new URL(FILES_URL)
  applyFileViewerPayloadToUrl(url, payload)
  return url.toString()
}

function applyFileViewerPayloadToUrl(url: URL, payload: FileViewerPageUrlPayload): void {
  url.search = ''
  url.searchParams.set('path', payload.filePath)
  const line = positiveIntegerValue(payload.line)
  if (line !== null) url.searchParams.set('line', String(line))
  const column = positiveIntegerValue(payload.column)
  if (column !== null) url.searchParams.set('column', String(column))
  const workspacePath = payload.workspacePath?.trim()
  if (workspacePath) url.searchParams.set('workspacePath', workspacePath)
}

export function buildRadiusCoreFileViewerPageUrl(payload: FileViewerPageUrlPayload): string {
  const query: Record<string, string | null | undefined> = {
    path: payload.filePath,
    line: positiveIntegerValue(payload.line)?.toString() ?? null,
    column: positiveIntegerValue(payload.column)?.toString() ?? null,
    workspacePath: payload.workspacePath?.trim() || null,
  }
  return buildRadiusCoreExtensionSurfaceUrl('files', { query }) ?? buildFileViewerPageUrl(payload)
}

/**
 * Build a same-document file-viewer URL for History API navigation.
 *
 * The file viewer can be hosted either by the user-facing `radius://files/`
 * WebUI route or by the Radius Core extension page. `history.pushState` rejects
 * cross-origin URLs, so rebuilding every selection with the extension URL can
 * make sidebar clicks fail on a WebUI-hosted viewer. Preserve the live page's
 * origin/path whenever it is already a recognized files surface.
 */
export function buildFileViewerHistoryUrl(
  currentUrl: string | undefined | null,
  payload: FileViewerPageUrlPayload,
): string {
  if (currentUrl && parseFileViewerPageUrl(currentUrl)) {
    try {
      const url = new URL(currentUrl)
      applyFileViewerPayloadToUrl(url, payload)
      url.hash = ''
      return url.toString()
    } catch {
      // Fall through to the canonical extension-owned URL.
    }
  }
  return buildRadiusCoreFileViewerPageUrl(payload)
}

function normalizeProjectSettingsSection(value: unknown): ProjectSettingsSectionId | null {
  return typeof value === 'string' && PROJECT_SETTINGS_SECTION_IDS.includes(value as ProjectSettingsSectionId)
    ? value as ProjectSettingsSectionId
    : null
}

export function buildProjectSettingsPageUrl(payload: ProjectSettingsPageUrlPayload): string {
  const url = new URL(PROJECT_SETTINGS_URL)
  url.searchParams.set('projectPath', payload.projectPath)
  const projectLabel = payload.projectLabel?.trim()
  if (projectLabel) url.searchParams.set('projectLabel', projectLabel)
  const section = normalizeProjectSettingsSection(payload.section)
  if (section && section !== 'environment') url.searchParams.set('section', section)
  return url.toString()
}

export function buildRadiusCoreProjectSettingsPageUrl(payload: ProjectSettingsPageUrlPayload): string {
  const query: Record<string, string | null> = {
    projectPath: payload.projectPath,
    projectLabel: payload.projectLabel?.trim() || null,
    section: normalizeProjectSettingsSection(payload.section),
  }
  return buildRadiusCoreExtensionSurfaceUrl('project-settings', { query }) ?? buildProjectSettingsPageUrl(payload)
}

export function metadataWithRadiusCoreSurfaceInstanceForInternalPageUrl(
  metadata: unknown,
  rawUrl: string | undefined | null,
): unknown | undefined {
  return metadataWithRadiusCoreSurfaceInstance(metadata, resolveInternalPageAlias(rawUrl ?? ''))
}

function normalizeProjectGitDiffMode(value: ProjectGitDiffMode | string | null | undefined): ProjectGitDiffMode | null {
  return value === 'branch' || value === 'staged' || value === 'unstaged' ? value : null
}

export function parseTerminalPopoutPageUrl(
  rawUrl: string | undefined | null,
): TerminalPopoutPageUrlPayload | null {
  if (!rawUrl) return null
  const url = parseUrlWithScheme(rawUrl, RADIUS_PAGE_SCHEMES)
  if (!url || !isRadiusCoreSurfacePageUrl(url, 'terminal')) return null
  try {
    const scopeId = url.searchParams.get('scopeId')?.trim()
    const conversationId = url.searchParams.get('conversationId')?.trim()
    const terminalInstanceId = url.searchParams.get('terminalInstanceId')?.trim()
    if (!scopeId || !conversationId || !terminalInstanceId) return null
    const terminalTabs = parseTerminalTabsState(url.searchParams.get('terminalTabs'))
    const ownerBrowserTabId = parsePositiveIntegerText(url.searchParams.get('ownerBrowserTabId'))

    return {
      scopeId,
      conversationId,
      terminalInstanceId,
      projectPath: url.searchParams.get('projectPath')?.trim() || null,
      projectLabel: url.searchParams.get('projectLabel')?.trim() || null,
      allowHomeDirectory: url.searchParams.get('allowHomeDirectory') === '1',
      ...(url.searchParams.get('transferTerminalTabs') === '1' ? { transferTerminalTabs: true } : {}),
      ...(terminalTabs ? { terminalTabs } : {}),
      ...(ownerBrowserTabId ? { ownerBrowserTabId } : {}),
      ...(url.searchParams.get('automationGroupId')?.trim()
        ? { automationGroupId: url.searchParams.get('automationGroupId')?.trim() }
        : {}),
    }
  } catch {
    return null
  }
}

/** True for any diffs page URL, including one without the `projectPath` its payload requires. */
export function isProjectGitDiffPageUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl) return false
  const url = parseUrlWithScheme(rawUrl, RADIUS_PAGE_SCHEMES)
  return url !== null && isRadiusCoreSurfacePageUrl(url, 'diffs')
}

export function parseProjectGitDiffPageUrl(
  rawUrl: string | undefined | null,
  { includeTurnFiles = true }: { includeTurnFiles?: boolean } = {},
): ProjectGitDiffPageUrlPayload | null {
  if (!rawUrl) return null
  const url = parseUrlWithScheme(rawUrl, RADIUS_PAGE_SCHEMES)
  if (!url || !isRadiusCoreSurfacePageUrl(url, 'diffs')) return null
  try {
    const projectPath = url.searchParams.get('projectPath')?.trim()
    if (!projectPath) return null
    const turnFiles = includeTurnFiles ? parseProjectGitDiffTurnFilesFromUrl(url.searchParams.get('turnFiles')) : undefined
    const conversationId = url.searchParams.get('conversationId')?.trim() || null
    const rawTurnIndex = url.searchParams.get('turnIndex')
    const parsedTurnIndex = rawTurnIndex === null ? null : Number(rawTurnIndex)
    const turnIndex = Number.isSafeInteger(parsedTurnIndex) && (parsedTurnIndex ?? -1) >= 0
      ? parsedTurnIndex
      : null
    return {
      projectPath,
      projectLabel: url.searchParams.get('projectLabel')?.trim() || null,
      initialFilePath: url.searchParams.get('initialFilePath')?.trim() || null,
      ...(conversationId ? { conversationId } : {}),
      turnId: url.searchParams.get('turnId')?.trim() || null,
      ...(turnIndex !== null ? { turnIndex } : {}),
      ...(turnFiles ? { turnFiles } : {}),
      mode: normalizeProjectGitDiffMode(url.searchParams.get('mode')),
      baseBranch: url.searchParams.get('baseBranch')?.trim() || null,
    }
  } catch {
    return null
  }
}

export function parseFileViewerPageUrl(
  rawUrl: string | undefined | null,
): FileViewerPageUrlPayload | null {
  if (!rawUrl) return null
  const url = parseUrlWithScheme(rawUrl, ['radius', ...LOCAL_FILE_REFERENCE_SCHEMES])
  if (!url || parseRadiusCoreSurfaceFromUrl(url)?.kind !== 'extension') {
    // The local-file parser reads the trimmed input; `url` is its parse
    // only when trimming is a no-op.
    const input = rawUrl.trim()
    const localFileReference = parseTrimmedFileViewerReference(
      input,
      input === rawUrl ? url : parseUrlWithScheme(input, LOCAL_FILE_REFERENCE_SCHEMES),
    )
    if (localFileReference) return localFileReference
  }
  if (!url || !isRadiusCoreSurfacePageUrl(url, 'files')) return null
  try {
    const filePath = normalizedNullableText(url.searchParams.get('path'))
    if (!filePath) return null
    return {
      filePath,
      line: parsePositiveIntegerText(url.searchParams.get('line')),
      column: parsePositiveIntegerText(url.searchParams.get('column')),
      workspacePath: normalizedNullableText(url.searchParams.get('workspacePath')),
    }
  } catch {
    return null
  }
}

export function parseProjectSettingsPageUrl(
  rawUrl: string | undefined | null,
): ProjectSettingsPageUrlPayload | null {
  if (!rawUrl) return null
  const url = parseUrlWithScheme(rawUrl, RADIUS_PAGE_SCHEMES)
  if (!url || !isRadiusCoreSurfacePageUrl(url, 'project-settings')) return null
  try {
    const projectPath = url.searchParams.get('projectPath')?.trim()
    if (!projectPath) return null
    return {
      projectPath,
      projectLabel: url.searchParams.get('projectLabel')?.trim() || null,
      section: normalizeProjectSettingsSection(url.searchParams.get('section')),
    }
  } catch {
    return null
  }
}

function urlSuffix(url: URL): string {
  return `${url.pathname}${url.search}${url.hash}`
}

function radiusUrlFor(url: URL): string {
  return `${RADIUS_URL_PREFIX}${url.host}${urlSuffix(url)}`
}

function chromeUrlFor(url: URL): string {
  return `${CHROME_URL_PREFIX}${url.host}${urlSuffix(url)}`
}

function radiusUrlForRadiusCoreSurface(surfaceName: string, url: URL): string | null {
  if (surfaceName === 'chat') return `${NEWTAB_URL}${url.search}${url.hash}`
  if (surfaceName === 'newtab') return `${LEGACY_NEWTAB_URL}${url.search}${url.hash}`
  if (surfaceName === 'terminal') return `${TERMINAL_URL}${url.search}${url.hash}`
  if (surfaceName === 'diffs') return `${DIFFS_URL}${url.search}${url.hash}`
  if (surfaceName === 'file-viewer-lab') return `${FILE_VIEWER_LAB_URL}${url.search}${url.hash}`
  if (surfaceName === 'files') return `${FILES_URL}${url.search}${url.hash}`
  if (surfaceName === 'project-settings') return `${PROJECT_SETTINGS_URL}${url.search}${url.hash}`
  if (surfaceName === 'dialog-playground') return `${DIALOG_PLAYGROUND_URL}${url.search}${url.hash}`
  return null
}

function buildRadiusCoreSurfaceUrlForRadius(url: URL): string | null {
  if (!isRadiusInternalPageProtocol(url)) return null
  if (url.hostname === 'chat') {
    return buildRadiusCoreSurfaceUrl('chat', {
      query: url.searchParams,
      hash: url.hash,
    })
  }
  if (url.hostname === 'newtab') {
    return buildRadiusCoreSurfaceUrl('newtab', {
      query: url.searchParams,
      hash: url.hash,
    })
  }
  if (url.hostname === 'terminal') {
    return buildRadiusCoreSurfaceUrl('terminal', {
      query: url.searchParams,
      hash: url.hash,
    })
  }
  if (url.hostname === 'diffs') {
    return buildRadiusCoreSurfaceUrl('diffs', {
      query: url.searchParams,
      hash: url.hash,
    })
  }
  if (url.hostname === 'file-viewer-lab') {
    return buildRadiusCoreExtensionSurfaceUrl('file-viewer-lab', {
      query: url.searchParams,
      hash: url.hash,
    })
  }
  if (url.hostname === 'files') {
    return buildRadiusCoreExtensionSurfaceUrl('files', {
      query: url.searchParams,
      hash: url.hash,
    })
  }
  if (url.hostname === 'project-settings') {
    return buildRadiusCoreExtensionSurfaceUrl('project-settings', {
      query: url.searchParams,
      hash: url.hash,
    })
  }
  if (url.hostname === 'dialog-playground') {
    return buildRadiusCoreSurfaceUrl('dialog-playground', {
      query: url.searchParams,
      hash: url.hash,
    })
  }
  return null
}

function isLegacyDownloadsInternalPageUrl(url: URL): boolean {
  return isRadiusInternalPageProtocol(url) &&
    url.hostname === 'downloads' &&
    (isRootPath(url) || url.pathname === '/index.html')
}

function canonicalRadiusInternalPageUrl(url: URL): string | null {
  if (!isRadiusInternalPageProtocol(url)) return null

  if (isRadiusNewtabRoute(url)) {
    return `${NEWTAB_URL}${url.search}${url.hash}`
  }

  if (isLegacyDownloadsInternalPageUrl(url)) {
    return `${CHROME_DOWNLOADS_URL}${url.search}${url.hash}`
  }

  if (!isRadiusCoreAliasHost(url)) return null
  return radiusUrlFor(url)
}

export function resolveInternalPageAlias(rawUrl: string): string {
  const input = rawUrl.trim()
  if (!input) return input

  const url = parseUrlWithScheme(input, ['radius', 'chrome', ...LOCAL_FILE_REFERENCE_SCHEMES])
  const localFileReference = parseTrimmedFileViewerReference(input, url)
  if (localFileReference) return buildRadiusCoreFileViewerPageUrl(localFileReference)
  // Only radius: and chrome: URLs have aliases; everything else is preserved.
  if (!url) return input

  try {
    if (isChromeNewtabAliasRoute(url) || isRadiusNewtabRoute(url)) {
      const radiusCoreChatUrl = buildRadiusCoreSurfaceUrl('chat', {
        query: url.searchParams,
        hash: url.hash,
      })
      if (radiusCoreChatUrl) return radiusCoreChatUrl
      return `${NEWTAB_URL}${url.search}${url.hash}`
    }
    if (isChromeDownloadsRoute(url)) {
      return `${CHROME_DOWNLOADS_URL}${url.search}${url.hash}`
    }
    const radiusCoreSurfaceUrl = buildRadiusCoreSurfaceUrlForRadius(url)
    if (radiusCoreSurfaceUrl) return radiusCoreSurfaceUrl
    if (url.protocol === `${RADIUS_INTERNAL_PAGE_SCHEME}:`) {
      return canonicalRadiusInternalPageUrl(url) ?? chromeUrlFor(url)
    }
  } catch {
    // Preserve non-URL values.
  }

  return input
}

export function isExtensionNewtabOverrideUrl(rawUrl: string | undefined | null): boolean {
  const input = (rawUrl ?? '').trim()
  if (!input) return false

  const url = parseUrlWithScheme(input, ['chrome-extension'])
  return url !== null &&
    url.protocol === 'chrome-extension:' &&
    url.hostname.length > 0 &&
    url.pathname !== '/'
}

export function resolveNewtabLoadTarget(rawUrl: string, fallbackNewtabUrl: string): string {
  if (isNewtabUrl(rawUrl) && isExtensionNewtabOverrideUrl(fallbackNewtabUrl)) {
    const radiusChat = parseRadiusCoreExtensionSurfaceUrl(fallbackNewtabUrl)
    if (radiusChat?.surfaceName === 'chat' || radiusChat?.surfaceName === 'newtab') {
      const requested = new URL(rawUrl)
      const target = new URL(fallbackNewtabUrl.trim())
      // Radius's bundled newtab is a transport for the requested chat route.
      // Retain its birth metadata instead of replacing it with the bare default.
      requested.searchParams.forEach((value, key) => target.searchParams.set(key, value))
      if (requested.hash) target.hash = requested.hash
      return target.toString()
    }
    return fallbackNewtabUrl.trim()
  }
  return resolveInternalPageAlias(rawUrl)
}

export function toUserFacingInternalPageUrl(rawUrl: string | undefined | null): string {
  const input = (rawUrl ?? '').trim()
  if (!input) return input

  // Only Radius Core surfaces and radius:/chrome: routes have a different
  // user-facing spelling; ordinary web URLs are returned without parsing.
  const url = parseUrlWithScheme(input, ['radius', 'chrome', 'chrome-extension'])
  if (!url) return input

  try {
    const radiusCoreSurface = parseRadiusCoreSurfaceFromUrl(url)
    if (radiusCoreSurface) {
      return radiusUrlForRadiusCoreSurface(radiusCoreSurface.surfaceName, radiusCoreSurface.url) ?? input
    }
    if (url.protocol === 'chrome:') {
      if (isChromeNewtabAliasRoute(url)) {
        return `${NEWTAB_URL}${url.search}${url.hash}`
      }
      if (isChromeDownloadsRoute(url)) {
        return `${CHROME_DOWNLOADS_URL}${url.search}${url.hash}`
      }
      return radiusUrlFor(url)
    }
    if (isRadiusInternalPageProtocol(url)) {
      return canonicalRadiusInternalPageUrl(url) ?? radiusUrlFor(url)
    }
  } catch {
    // Preserve non-URL values.
  }

  return input
}
