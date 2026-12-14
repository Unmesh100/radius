import type { BrandIconName } from '@inspector/brand-icons/glyphs'
import { getChatAppFavicon } from '../../../../shared/tabs/chat-app-favicon.ts'
import { isChatPageUrl, parseChatPageUrl, parseSubagentPageUrl } from '../../../../shared/chat/chat-url.ts'
import {
  isProjectGitDiffPageUrl,
  parseFileViewerPageUrl,
  parseProjectGitDiffPageUrl,
} from '../../../../shared/internal-pages/urls.ts'
import { projectPathFromScopeId } from '../../chat/lib/chat-project-domain.ts'

import {
  CHAT_NOT_FOUND_CHROME_TITLE,
  DEFAULT_CHAT_CHROME_TITLE,
  normalizeChatChromeTitle,
} from './browser-tab-title.ts'
import {
  findChatTabConversationMatch,
  type ChatTabConversation,
  type ChatTabConversationLookupState,
  type ChatTabConversationMatch,
} from './chat-tab-conversation-match'
import type {
  BrowserTabDisplayMetadata,
  BrowserTabFaviconStatus,
  BrowserTabFaviconTheme,
} from './browser-tab-display-metadata'
import {
  getChatPageConversationFaviconDataUri,
  getSubagentFaviconDataUri,
} from './chat-page-favicon.ts'

export type ChatTabDisplayConversation = ChatTabConversation

export type ChatTabDisplayExtras = {
  activeConversationId?: string | null
  projectLabel?: string | null
  projectPath?: string | null
}

export type ChatTabDisplayState = ChatTabConversationLookupState & {
  appIcon?: BrandIconName
  conversationFaviconStatusById?: Record<string, BrowserTabFaviconStatus | null | undefined>
  conversationHoverPreviewTextById?: Record<string, string | null | undefined>
  diffStatsByTabId?: Record<number, { additions: number; deletions: number } | undefined>
  faviconBadgeColor?: string | null
  faviconTheme?: BrowserTabFaviconTheme | null
  projectsById?: Record<string, { id: string; label: string; rootPath: string }>
  tabExtrasById?: Record<number, ChatTabDisplayExtras | undefined>
}

export type ChatAddressBarDisplayMetadata = {
  displayTitle: string
  displaySubtitle?: string | null
  projectPath: string | null
}

export type { ChatTabConversationMatch }

export const DEFAULT_PROJECT_GIT_DIFF_CHROME_TITLE = 'Diffs'

type ProjectGitDiffTabStats = {
  additions: number
  deletions: number
}

type ProjectGitDiffTabDisplayUrl = {
  turnFiles?: readonly ProjectGitDiffTabStats[] | null
}

function parseProjectGitDiffTabDisplayUrl(rawUrl: string | undefined | null): ProjectGitDiffTabDisplayUrl | null {
  const diffPage = parseProjectGitDiffPageUrl(rawUrl)
  if (diffPage) return { turnFiles: diffPage.turnFiles ?? null }
  // A diffs page without a projectPath still gets the diffs title.
  return isProjectGitDiffPageUrl(rawUrl) ? {} : null
}

function normalizeProjectGitDiffTabStats(
  diffStats: ProjectGitDiffTabStats | null | undefined,
): ProjectGitDiffTabStats | null {
  if (!diffStats) return null
  return {
    additions: Math.max(0, Number(diffStats.additions) || 0),
    deletions: Math.max(0, Number(diffStats.deletions) || 0),
  }
}

function sumProjectGitDiffTurnFileStats(
  turnFiles: readonly ProjectGitDiffTabStats[] | null | undefined,
): ProjectGitDiffTabStats | null {
  if (!turnFiles?.length) return null
  return normalizeProjectGitDiffTabStats(turnFiles.reduce((totals, file) => ({
    additions: totals.additions + Math.max(0, Number(file.additions) || 0),
    deletions: totals.deletions + Math.max(0, Number(file.deletions) || 0),
  }), { additions: 0, deletions: 0 }))
}

export function formatProjectGitDiffTabDisplayTitle(
  diffStats: ProjectGitDiffTabStats | null | undefined,
): string {
  const { additions, deletions } = normalizeProjectGitDiffTabStats(diffStats) ?? {
    additions: 0,
    deletions: 0,
  }
  return `+${additions} -${deletions}`
}

function getFolderName(path: string | null | undefined): string | null {
  const normalized = path?.trim().replace(/[\\/]+$/, '')
  if (!normalized) return null
  return normalized.split(/[\\/]/).pop() || normalized
}

function getFileName(path: string | null | undefined): string | null {
  const normalized = path?.trim().replace(/[\\/]+$/u, '')
  if (!normalized) return null
  return normalized.split(/[\\/]/u).pop() || normalized
}

function normalizeFilePathForDisplay(path: string | null | undefined): string | null {
  const normalized = path?.trim().replace(/\\/gu, '/').replace(/\/+$/u, '')
  return normalized || null
}

function getFileViewerDisplayPath(filePath: string, workspacePath: string | null | undefined): string {
  const normalizedFilePath = normalizeFilePathForDisplay(filePath) ?? filePath
  const normalizedWorkspacePath = normalizeFilePathForDisplay(workspacePath)
  if (!normalizedWorkspacePath) return normalizedFilePath

  const workspacePrefix = `${normalizedWorkspacePath}/`
  if (normalizedFilePath.startsWith(workspacePrefix)) {
    return normalizedFilePath.slice(workspacePrefix.length) || normalizedFilePath
  }

  return normalizedFilePath
}

function getProjectLabelFromExtras(extras: ChatTabDisplayExtras | undefined): string | null {
  return extras?.projectLabel?.trim() || getFolderName(extras?.projectPath)
}

function getProjectPathFromExtras(extras: ChatTabDisplayExtras | undefined): string | null {
  return extras?.projectPath?.trim() || null
}

function getMatchingTabExtras(
  chatId: string | null,
  state: ChatTabDisplayState,
  browserTabId?: number | null,
): ChatTabDisplayExtras | undefined {
  if (browserTabId !== null && browserTabId !== undefined) {
    const extras = state.tabExtrasById?.[browserTabId]
    if (!chatId || !extras?.activeConversationId || extras.activeConversationId === chatId) {
      return extras
    }
  }

  if (!chatId) return undefined
  return Object.values(state.tabExtrasById ?? {}).find((extras) => extras?.activeConversationId === chatId)
}

function getChatProjectFolderLabel(
  chatId: string | null,
  match: ChatTabConversationMatch | null,
  state: ChatTabDisplayState,
  browserTabId?: number | null,
): string | null {
  if (chatId && !match) return null

  const conversationProjectId = match?.conversation.projectId ?? (
    match?.conversation.workspace?.kind === 'project'
      ? match.conversation.workspace.projectId
      : null
  )
  const conversationProject = conversationProjectId ? state.projectsById?.[conversationProjectId] : null
  if (conversationProject?.label?.trim()) return conversationProject.label
  if (match?.conversation.workspace?.kind === 'project') {
    const workspaceLabel = getFolderName(match.conversation.workspace.cwdPath)
    if (workspaceLabel) return workspaceLabel
  }
  if (match?.conversation.workspace?.kind === 'scratch') return null

  const matchingExtras = getMatchingTabExtras(chatId, state, browserTabId)
  const extrasLabel = getProjectLabelFromExtras(matchingExtras)
  if (extrasLabel) return extrasLabel

  return getFolderName(projectPathFromScopeId(match?.scopeId))
}

function getChatProjectPath(
  chatId: string | null,
  match: ChatTabConversationMatch | null,
  state: ChatTabDisplayState,
  browserTabId?: number | null,
): string | null {
  if (chatId && !match) return null

  if (match?.conversation.workspace?.kind === 'project') {
    return match.conversation.workspace.cwdPath.trim() || null
  }
  if (match?.conversation.workspace?.kind === 'scratch') return null

  const conversationProjectId = match?.conversation.projectId ?? null
  const conversationProject = conversationProjectId ? state.projectsById?.[conversationProjectId] : null
  if (conversationProject?.rootPath?.trim()) return conversationProject.rootPath

  const matchingExtras = getMatchingTabExtras(chatId, state, browserTabId)
  const extrasPath = getProjectPathFromExtras(matchingExtras)
  if (extrasPath) return extrasPath

  return projectPathFromScopeId(match?.scopeId)
}

export function findChatTabConversation(
  chatId: string | null | undefined,
  state: ChatTabDisplayState,
): ChatTabDisplayConversation | null {
  return findChatTabConversationMatch(chatId, state)?.conversation ?? null
}

export function deriveChatTabDisplayMetadata(
  rawUrl: string | undefined | null,
  state: ChatTabDisplayState,
): BrowserTabDisplayMetadata | null {
  if (!isChatPageUrl(rawUrl)) return null

  const subagent = parseSubagentPageUrl(rawUrl)
  if (subagent) return {
    displayTitle: subagent.threadId ? `Subagent — ${subagent.name}` : 'Subagents',
    displayTitleSource: 'chat',
    faviconOverride: getSubagentFaviconDataUri(subagent.threadId ? subagent.name : null),
  }

  const chatId = parseChatPageUrl(rawUrl)
  const faviconTheme = state.faviconTheme === 'dark' ? 'dark' : null
  if (!chatId) {
    return {
      displayTitle: DEFAULT_CHAT_CHROME_TITLE,
      displayTitleSource: 'chat',
      faviconOverride: getChatAppFavicon(state.appIcon, false) ?? getChatPageConversationFaviconDataUri(faviconTheme),
    }
  }

  const conversation = findChatTabConversation(chatId, state)
  const faviconStatus = conversation ? state.conversationFaviconStatusById?.[chatId] ?? null : null
  const hoverPreviewText = conversation ? state.conversationHoverPreviewTextById?.[chatId]?.trim() || null : null
  const faviconOverride = getChatAppFavicon(state.appIcon, faviconStatus === 'done')
    ?? (faviconStatus ? null : getChatPageConversationFaviconDataUri(faviconTheme))
  return {
    displayTitle: conversation
      ? normalizeChatChromeTitle(conversation.label)
      : CHAT_NOT_FOUND_CHROME_TITLE,
    displayTitleSource: 'chat',
    ...(faviconStatus ? { faviconStatus } : {}),
    ...(hoverPreviewText ? { hoverPreviewText } : {}),
    ...(faviconStatus && faviconTheme ? { faviconTheme } : {}),
    ...(faviconOverride ? { faviconOverride } : {}),
    ...(faviconStatus === 'done' && state.faviconBadgeColor ? { faviconBadgeColor: state.faviconBadgeColor } : {}),
  }
}

export function deriveProjectGitDiffTabDisplayMetadata(
  rawUrl: string | undefined | null,
  tabId: number,
  state: Pick<ChatTabDisplayState, 'diffStatsByTabId'>,
): BrowserTabDisplayMetadata | null {
  const diffUrl = parseProjectGitDiffTabDisplayUrl(rawUrl)
  if (!diffUrl) return null
  const diffStats = normalizeProjectGitDiffTabStats(state.diffStatsByTabId?.[tabId]) ??
    sumProjectGitDiffTurnFileStats(diffUrl.turnFiles)
  return {
    displayTitle: diffStats
      ? formatProjectGitDiffTabDisplayTitle(diffStats)
      : DEFAULT_PROJECT_GIT_DIFF_CHROME_TITLE,
    displayTitleSource: 'diff',
    ...(diffStats ? { diffStats } : {}),
  }
}

export function deriveFileViewerTabDisplayMetadata(
  rawUrl: string | undefined | null,
  options: { faviconTheme?: BrowserTabFaviconTheme | null } = {},
): BrowserTabDisplayMetadata | null {
  const filePage = parseFileViewerPageUrl(rawUrl)
  if (!filePage) return null
  const fileName = getFileName(filePage.filePath) ?? 'File'
  const displayPath = getFileViewerDisplayPath(filePage.filePath, filePage.workspacePath)
  return {
    displayTitle: filePage.line ? `${fileName}:${filePage.line}` : fileName,
    displayTitleSource: 'file',
    hoverPreviewText: displayPath,
    ...(options.faviconTheme ? { faviconTheme: options.faviconTheme } : {}),
  }
}

export function deriveChatAddressBarDisplayMetadata(
  rawUrl: string | undefined | null,
  state: ChatTabDisplayState,
  browserTabId?: number | null,
): ChatAddressBarDisplayMetadata | null {
  if (!isChatPageUrl(rawUrl)) return null

  const chatId = parseChatPageUrl(rawUrl)
  const match = findChatTabConversationMatch(chatId, state)
  const subagent = parseSubagentPageUrl(rawUrl)
  const displayTitle = subagent?.name ?? (!chatId
    ? DEFAULT_CHAT_CHROME_TITLE
    : match
      ? normalizeChatChromeTitle(match.conversation.label)
      : CHAT_NOT_FOUND_CHROME_TITLE)
  const displaySubtitle = getChatProjectFolderLabel(chatId, match, state, browserTabId)
  const projectPath = getChatProjectPath(chatId, match, state, browserTabId)

  return {
    displayTitle,
    displaySubtitle,
    projectPath,
  }
}
