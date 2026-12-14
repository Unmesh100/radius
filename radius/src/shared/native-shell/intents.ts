import {
  NATIVE_BROWSER_SHELL_BOOKMARK_BAR_COMMANDS,
  NATIVE_BROWSER_SHELL_GROUP_COMMANDS,
  NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
  NATIVE_BROWSER_SHELL_TAB_COMMANDS,
  type NativeBrowserShellIntent,
} from './contracts'
import {
  SPLIT_WITH_TAB_MENU_MUTATION_ACTIONS,
  type SplitWithTabMenuMutationAction,
} from '../split-with-tab/contracts'
import { parseCreateSpaceInput } from '../profiles/spaces'

export function parseNativeBrowserShellIntent(raw: string): NativeBrowserShellIntent | null {
  try {
    const value = JSON.parse(raw) as Record<string, unknown>
    if (value.protocolVersion !== NATIVE_BROWSER_SHELL_PROTOCOL_VERSION) return null
    const shellId = typeof value.shellId === 'string' ? value.shellId.slice(0, 256) : ''
    const commandId = typeof value.commandId === 'string' ? value.commandId.slice(0, 256) : ''
    const sourceRevision = Number(value.sourceRevision)
    const sourceNativeRevision = Number(value.sourceNativeRevision)
    const sourceNativeLayoutRevision = Number(value.sourceNativeLayoutRevision)
    if (
      !shellId ||
      !commandId ||
      !Number.isInteger(sourceRevision) ||
      sourceRevision < 0 ||
      sourceRevision > Number.MAX_SAFE_INTEGER ||
      !Number.isInteger(sourceNativeRevision) ||
      sourceNativeRevision < 0 ||
      sourceNativeRevision > Number.MAX_SAFE_INTEGER ||
      !Number.isInteger(sourceNativeLayoutRevision) ||
      sourceNativeLayoutRevision < 0 ||
      sourceNativeLayoutRevision > Number.MAX_SAFE_INTEGER
    ) return null
    const envelope = {
      protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
      commandId,
      sourceRevision,
      sourceNativeRevision,
      sourceNativeLayoutRevision,
      shellId,
    } as const
    if (value.action === 'open-space-context-menu') {
      const spaceId = typeof value.spaceId === 'string' ? value.spaceId : ''
      const anchorRect = parseAnchorRect(value.anchorRect)
      return spaceId && spaceId.length <= 256 && anchorRect
        ? { ...envelope, action: 'open-space-context-menu', spaceId, anchorRect } : null
    }
    if (value.action === 'reorder-spaces') {
      const ids = value.spaceIds
      return Array.isArray(ids) && ids.length > 1 && ids.length <= 100
        && ids.every(id => typeof id === 'string' && id.length > 0 && id.length <= 256)
        && new Set(ids).size === ids.length
        ? { ...envelope, action: 'reorder-spaces', spaceIds: ids } : null
    }
    if (value.action === 'select-space' || value.action === 'warm-space') {
      const spaceId = typeof value.spaceId === 'string' ? value.spaceId : ''
      return spaceId && spaceId.length <= 256
        ? { ...envelope, action: value.action, spaceId } : null
    }
    if (value.action === 'create-space') {
      const input = parseCreateSpaceInput(value)
      return input && typeof value.draftId === 'string' && value.draftId.length > 0 && value.draftId.length <= 128
        ? { ...envelope, action: 'create-space', ...input, draftId: value.draftId } : null
    }
    if (value.action === 'cancel-space-creation') {
      return typeof value.draftId === 'string' && value.draftId.length > 0 && value.draftId.length <= 128
        ? { ...envelope, action: 'cancel-space-creation', draftId: value.draftId } : null
    }
    if (
      value.action === 'activate-tab' ||
      value.action === 'close-tab' ||
      value.action === 'leave-tab'
    ) {
      const tabId = Number(value.tabId)
      return Number.isInteger(tabId) && tabId > 0
        ? { ...envelope, action: value.action, tabId }
        : null
    }
    if (value.action === 'hover-tab') {
      const tabId = Number(value.tabId)
      const anchorRect = parseAnchorRect(value.anchorRect)
      return Number.isInteger(tabId) && tabId > 0 && anchorRect
        ? { ...envelope, action: 'hover-tab', tabId, anchorRect }
        : null
    }
    if (value.action === 'open-tab-context-menu') {
      const tabId = Number(value.tabId)
      const groupId = typeof value.groupId === 'string' ? value.groupId.slice(0, 256) : null
      const anchorRect = parseAnchorRect(value.anchorRect)
      const point = parsePoint(value.point)
      return Number.isInteger(tabId) && tabId > 0 && anchorRect && point
        ? { ...envelope, action: 'open-tab-context-menu', tabId, groupId, anchorRect, point }
        : null
    }
    if (value.action === 'open-group-context-menu') {
      const groupId = typeof value.groupId === 'string' ? value.groupId.slice(0, 256) : ''
      const anchorRect = parseAnchorRect(value.anchorRect)
      const point = parsePoint(value.point)
      return groupId && anchorRect && point
        ? { ...envelope, action: 'open-group-context-menu', groupId, anchorRect, point }
        : null
    }
    if (value.action === 'open-section-context-menu') {
      const sectionId = typeof value.sectionId === 'string' ? value.sectionId.slice(0, 1_000) : ''
      const anchorRect = parseAnchorRect(value.anchorRect)
      const point = parsePoint(value.point)
      return sectionId && typeof value.collapsed === 'boolean' && anchorRect && point
        ? { ...envelope, action: value.action, sectionId, collapsed: value.collapsed, anchorRect, point }
        : null
    }
    if (value.action === 'focus-split-cell' || value.action === 'close-split-cell') {
      const tabId = Number(value.tabId)
      const cellId = typeof value.cellId === 'string' ? value.cellId.slice(0, 256) : ''
      return Number.isInteger(tabId) && tabId > 0 && cellId
        ? { ...envelope, action: value.action, tabId, cellId }
        : null
    }
    if (value.action === 'open-split-menu') {
      const tabId = Number(value.tabId)
      const cellId = value.cellId === null
        ? null
        : typeof value.cellId === 'string'
          ? value.cellId.slice(0, 256)
          : ''
      const anchorRect = parseAnchorRect(value.anchorRect)
      return Number.isInteger(tabId) && tabId > 0 && cellId !== '' && anchorRect
        ? { ...envelope, action: 'open-split-menu', tabId, cellId, anchorRect }
        : null
    }
    if (value.action === 'split-menu-command') {
      const tabId = Number(value.tabId)
      const cellId = value.cellId === null
        ? null
        : typeof value.cellId === 'string'
          ? value.cellId.slice(0, 256)
          : ''
      const command = value.command
      const targetTabId = value.targetTabId === null ? null : Number(value.targetTabId)
      if (
        !Number.isInteger(tabId) || tabId <= 0 ||
        cellId === '' ||
        typeof command !== 'string' ||
        !SPLIT_WITH_TAB_MENU_MUTATION_ACTIONS.includes(
          command as SplitWithTabMenuMutationAction,
        ) ||
        (command === 'select'
          ? !Number.isInteger(targetTabId) || (targetTabId ?? 0) <= 0
          : targetTabId !== null)
      ) return null
      return {
        ...envelope,
        action: 'split-menu-command',
        tabId,
        cellId,
        command: command as SplitWithTabMenuMutationAction,
        targetTabId,
      }
    }
    if (value.action === 'open-bookmark-editor') {
      const tabId = Number(value.tabId)
      const cellId = value.cellId === null
        ? null
        : typeof value.cellId === 'string'
          ? value.cellId.slice(0, 256)
          : ''
      const anchorRect = parseAnchorRect(value.anchorRect)
      return Number.isInteger(tabId) && tabId > 0 && cellId !== '' && anchorRect
        ? { ...envelope, action: 'open-bookmark-editor', tabId, cellId, anchorRect }
        : null
    }
    if (value.action === 'open-bookmark-bar-item') {
      const tabId = Number(value.tabId)
      const cellId = value.cellId === null
        ? null
        : typeof value.cellId === 'string'
          ? value.cellId.slice(0, 256)
          : ''
      const bookmarkId = typeof value.bookmarkId === 'string'
        ? value.bookmarkId.trim().slice(0, 512)
        : ''
      return Number.isInteger(tabId) && tabId > 0 && cellId !== '' && bookmarkId
        ? { ...envelope, action: 'open-bookmark-bar-item', tabId, cellId, bookmarkId }
        : null
    }
    if (value.action === 'bookmark-bar-command') {
      const tabId = Number(value.tabId)
      const cellId = value.cellId === null
        ? null
        : typeof value.cellId === 'string'
          ? value.cellId.slice(0, 256)
          : ''
      const bookmarkId = value.bookmarkId === null
        ? null
        : typeof value.bookmarkId === 'string'
          ? value.bookmarkId.trim().slice(0, 512)
          : ''
      const command = value.command
      if (
        !Number.isInteger(tabId) || tabId <= 0 ||
        cellId === '' ||
        bookmarkId === '' ||
        typeof command !== 'string' ||
        !NATIVE_BROWSER_SHELL_BOOKMARK_BAR_COMMANDS.includes(
          command as (typeof NATIVE_BROWSER_SHELL_BOOKMARK_BAR_COMMANDS)[number],
        )
      ) return null
      return {
        ...envelope,
        action: 'bookmark-bar-command',
        tabId,
        cellId,
        bookmarkId,
        command: command as (typeof NATIVE_BROWSER_SHELL_BOOKMARK_BAR_COMMANDS)[number],
        ...(typeof value.value === 'string' ? { value: value.value.slice(0, 1_000) } : {}),
      }
    }
    if (value.action === 'open-permission-prompt') {
      const tabId = Number(value.tabId)
      const cellId = value.cellId === null
        ? null
        : typeof value.cellId === 'string'
          ? value.cellId.slice(0, 256)
          : ''
      const promptId = typeof value.promptId === 'string' ? value.promptId.slice(0, 512) : ''
      const anchorRect = parseAnchorRect(value.anchorRect)
      return Number.isInteger(tabId) && tabId > 0 && cellId !== '' && promptId && anchorRect
        ? { ...envelope, action: 'open-permission-prompt', tabId, cellId, promptId, anchorRect }
        : null
    }
    if (value.action === 'page-site-control') {
      const tabId = Number(value.tabId)
      const cellId = value.cellId === null ? null : typeof value.cellId === 'string' ? value.cellId.slice(0, 256) : ''
      const url = typeof value.url === 'string' ? value.url : ''
      const sessionId = typeof value.sessionId === 'string' ? value.sessionId : ''
      const command = value.command
      if (!Number.isSafeInteger(tabId) || tabId <= 0 || cellId === '' || !url || url.length > 8000 ||
          !sessionId || sessionId.length > 128 ||
          (command !== 'refresh' && command !== 'toggle-ads' && command !== 'toggle-auto-pip' && command !== 'toggle-developer-mode')) return null
      return { ...envelope, action: 'page-site-control', tabId, cellId, url, sessionId, command }
    }
    if (value.action === 'open-site-menu') {
      const tabId = Number(value.tabId)
      const cellId = value.cellId === null
        ? null
        : typeof value.cellId === 'string'
          ? value.cellId.slice(0, 256)
          : ''
      const anchorRect = parseAnchorRect(value.anchorRect)
      return Number.isInteger(tabId) && tabId > 0 && cellId !== '' && anchorRect
        ? { ...envelope, action: 'open-site-menu', tabId, cellId, anchorRect }
        : null
    }
    if (value.action === 'execute-extension-action') {
      const tabId = Number(value.tabId)
      const cellId = value.cellId === null
        ? null
        : typeof value.cellId === 'string'
          ? value.cellId.slice(0, 256)
          : ''
      const extensionId = typeof value.extensionId === 'string'
        ? value.extensionId.trim().slice(0, 256)
        : ''
      const anchorRect = parseAnchorRect(value.anchorRect)
      return Number.isInteger(tabId) && tabId > 0 && cellId !== '' && extensionId && anchorRect
        ? { ...envelope, action: 'execute-extension-action', tabId, cellId, extensionId, anchorRect }
        : null
    }
    if (value.action === 'open-extension-action-context-menu') {
      const tabId = Number(value.tabId)
      const cellId = value.cellId === null
        ? null
        : typeof value.cellId === 'string'
          ? value.cellId.slice(0, 256)
          : ''
      const extensionId = typeof value.extensionId === 'string'
        ? value.extensionId.trim().slice(0, 256)
        : ''
      const anchorRect = parseAnchorRect(value.anchorRect)
      const point = parsePoint(value.point)
      return Number.isInteger(tabId) && tabId > 0 && cellId !== '' && extensionId && anchorRect && point
        ? {
            ...envelope,
            action: 'open-extension-action-context-menu',
            tabId,
            cellId,
            extensionId,
            anchorRect,
            point,
          }
        : null
    }
    if (value.action === 'toggle-terminal') {
      const tabId = Number(value.tabId)
      const cellId = value.cellId === null
        ? null
        : typeof value.cellId === 'string'
          ? value.cellId.slice(0, 256)
          : ''
      return Number.isInteger(tabId) && tabId > 0 &&
        cellId !== '' &&
        (value.focusIfOpen === undefined || typeof value.focusIfOpen === 'boolean')
        ? {
            ...envelope,
            action: 'toggle-terminal',
            tabId,
            cellId,
            ...(typeof value.focusIfOpen === 'boolean'
              ? { focusIfOpen: value.focusIfOpen }
              : {}),
          }
        : null
    }
    if (value.action === 'open-project-git-diff') {
      const tabId = Number(value.tabId)
      const cellId = value.cellId === null
        ? null
        : typeof value.cellId === 'string'
          ? value.cellId.slice(0, 256)
          : ''
      return Number.isInteger(tabId) && tabId > 0 && cellId !== ''
        ? { ...envelope, action: 'open-project-git-diff', tabId, cellId }
        : null
    }
    if (value.action === 'install-pwa') {
      const tabId = Number(value.tabId)
      const cellId = value.cellId === null
        ? null
        : typeof value.cellId === 'string'
          ? value.cellId.slice(0, 256)
          : ''
      return Number.isInteger(tabId) && tabId > 0 && cellId !== ''
        ? { ...envelope, action: 'install-pwa', tabId, cellId }
        : null
    }
    if (
      value.action === 'navigate-back' ||
      value.action === 'navigate-forward' ||
      value.action === 'reload-active-tab' ||
      value.action === 'focus-address' ||
      value.action === 'open-extensions'
    ) {
      const tabId = Number(value.tabId)
      return Number.isInteger(tabId) && tabId > 0
        ? { ...envelope, action: value.action, tabId }
        : null
    }
    if (
      value.action === 'new-tab' ||
      value.action === 'add-project' ||
      value.action === 'clear-tabs' ||
      value.action === 'run-update'
    ) {
      return { ...envelope, action: value.action }
    }
    if (value.action === 'set-sidebar-collapsed') {
      return typeof value.collapsed === 'boolean'
        ? { ...envelope, action: value.action, collapsed: value.collapsed }
        : null
    }
    if (
      value.action === 'open-profile-menu'
      || value.action === 'open-tab-search'
      || value.action === 'open-downloads'
    ) {
      const anchorRect = parseAnchorRect(value.anchorRect)
      if (!anchorRect) return null
      return { ...envelope, action: value.action, anchorRect }
    }
    if (value.action === 'new-worktree-in-section') {
      const sectionId = typeof value.sectionId === 'string' ? value.sectionId.slice(0, 1_000) : ''
      return sectionId ? { ...envelope, action: value.action, sectionId } : null
    }
    if (value.action === 'run-app-update') {
      return value.updateAction === 'download-update' || value.updateAction === 'install-update'
        ? { ...envelope, action: value.action, updateAction: value.updateAction }
        : null
    }
    if (value.action === 'resize-sidebar') {
      const width = Number(value.width)
      return Number.isFinite(width) && width >= 160 && width <= 600
        ? { ...envelope, action: 'resize-sidebar', width }
        : null
    }
    if (value.action === 'resize-split') {
      const sessionId = typeof value.sessionId === 'string'
        ? value.sessionId.slice(0, 256)
        : ''
      const splitId = typeof value.splitId === 'string'
        ? value.splitId.slice(0, 256)
        : ''
      const sequence = Number(value.sequence)
      const beforeIndex = Number(value.beforeIndex)
      const phase = value.phase
      const sizes = Array.isArray(value.sizes) ? value.sizes.map(Number) : []
      return sessionId &&
        splitId &&
        Number.isInteger(sequence) &&
        sequence >= 0 &&
        sequence <= Number.MAX_SAFE_INTEGER &&
        Number.isInteger(beforeIndex) &&
        beforeIndex >= 0 &&
        beforeIndex < 64 &&
        (phase === 'begin' || phase === 'update' || phase === 'commit' || phase === 'cancel') &&
        sizes.length >= 2 &&
        sizes.length <= 64 &&
        sizes.every((size) => Number.isFinite(size) && size > 0)
        ? {
            ...envelope,
            action: 'resize-split',
            sessionId,
            sequence,
            phase,
            splitId,
            beforeIndex,
            sizes,
          }
        : null
    }
    if (value.action === 'tab-command') {
      const tabId = Number(value.tabId)
      const command = value.command
      if (
        !Number.isInteger(tabId) ||
        tabId <= 0 ||
        typeof command !== 'string' ||
        !NATIVE_BROWSER_SHELL_TAB_COMMANDS.includes(
          command as (typeof NATIVE_BROWSER_SHELL_TAB_COMMANDS)[number],
        )
      ) return null
      return {
        ...envelope,
        action: 'tab-command',
        tabId,
        command: command as (typeof NATIVE_BROWSER_SHELL_TAB_COMMANDS)[number],
        ...(typeof value.value === 'string' ? { value: value.value.slice(0, 1_000) } : {}),
      }
    }
    if (value.action === 'group-command') {
      const groupId = typeof value.groupId === 'string' ? value.groupId.slice(0, 256) : ''
      const command = value.command
      if (
        !groupId ||
        typeof command !== 'string' ||
        !NATIVE_BROWSER_SHELL_GROUP_COMMANDS.includes(
          command as (typeof NATIVE_BROWSER_SHELL_GROUP_COMMANDS)[number],
        )
      ) return null
      return {
        ...envelope,
        action: 'group-command',
        groupId,
        command: command as (typeof NATIVE_BROWSER_SHELL_GROUP_COMMANDS)[number],
        ...(typeof value.value === 'string' ? { value: value.value.slice(0, 1_000) } : {}),
      }
    }
    if (value.action === 'tab-tear-out') {
      const operationId = typeof value.operationId === 'string'
        ? value.operationId.slice(0, 256)
        : ''
      const tabId = Number(value.tabId)
      const sequence = Number(value.sequence)
      const pointer = parsePoint(value.pointer)
      const tabRect = parseAnchorRect(value.tabRect)
      if (
        !operationId ||
        !Number.isInteger(tabId) || tabId <= 0 ||
        !Number.isInteger(sequence) || sequence < 0 || sequence > Number.MAX_SAFE_INTEGER ||
        (
          value.phase !== 'begin' &&
          value.phase !== 'update' &&
          value.phase !== 'commit' &&
          value.phase !== 'cancel'
        ) ||
        !pointer ||
        !tabRect
      ) return null
      return {
        ...envelope,
        action: 'tab-tear-out',
        operationId,
        tabId,
        sequence,
        phase: value.phase,
        pointer,
        tabRect,
      }
    }
    if (value.action === 'reorder-tab') {
      const tabId = Number(value.tabId)
      const tabIds = Array.isArray(value.tabIds)
        ? value.tabIds
            .map(Number)
            .filter((candidate) => Number.isInteger(candidate) && candidate > 0)
            .slice(0, 64)
        : [tabId]
      const targetTabId = Number(value.targetTabId)
      const index = Number(value.index)
      const targetGroupTabIndex = value.targetGroupTabIndex === null
        ? null
        : Number(value.targetGroupTabIndex)
      const targetPinnedIndex = value.targetPinnedIndex === null
        ? null
        : Number(value.targetPinnedIndex)
      if (
        !Number.isInteger(tabId) || tabId <= 0 ||
        tabIds.length === 0 || !tabIds.includes(tabId) ||
        !Number.isInteger(targetTabId) || targetTabId <= 0 ||
        !Number.isInteger(index) || index < 0 || index > 10_000 ||
        typeof value.targetPinned !== 'boolean' ||
        (value.targetPosition !== 'before' && value.targetPosition !== 'after') ||
        (targetPinnedIndex !== null && (
          !Number.isInteger(targetPinnedIndex) || targetPinnedIndex < 0 || targetPinnedIndex > 10_000
        )) ||
        (targetGroupTabIndex !== null && (
          !Number.isInteger(targetGroupTabIndex) || targetGroupTabIndex < 0 || targetGroupTabIndex > 10_000
        ))
      ) return null
      return {
        ...envelope,
        action: 'reorder-tab',
        tabId,
        tabIds,
        targetTabId,
        targetGroupId: typeof value.targetGroupId === 'string'
          ? value.targetGroupId.slice(0, 256)
          : null,
        targetGroupTabIndex,
        targetPinned: value.targetPinned,
        targetPinnedIndex,
        targetPosition: value.targetPosition,
        index,
      }
    }
    if (value.action === 'reorder-group') {
      const groupId = typeof value.groupId === 'string' ? value.groupId.slice(0, 256) : ''
      const index = Number(value.index)
      const targetSectionIndex = Number(value.targetSectionIndex)
      return groupId &&
        Number.isInteger(index) && index >= 0 && index <= 10_000 &&
        typeof value.targetPinned === 'boolean' &&
        Number.isInteger(targetSectionIndex) && targetSectionIndex >= 0 && targetSectionIndex <= 10_000
        ? {
            ...envelope,
            action: 'reorder-group',
            groupId,
            index,
            targetPinned: value.targetPinned,
            targetSectionIndex,
          }
        : null
    }
  } catch {
    // Malformed native callbacks are ignored at the bridge boundary.
  }
  return null
}

function parseAnchorRect(raw: unknown) {
  if (!raw || typeof raw !== 'object') return null
  const rect = raw as Record<string, unknown>
  const anchorRect = {
    x: Number(rect.x),
    y: Number(rect.y),
    width: Number(rect.width),
    height: Number(rect.height),
  }
  if (
    !Object.values(anchorRect).every(Number.isFinite) ||
    anchorRect.width < 0 ||
    anchorRect.height < 0 ||
    anchorRect.width > 10_000 ||
    anchorRect.height > 10_000
  ) return null
  return anchorRect
}

function parsePoint(raw: unknown) {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  const point = { x: Number(value.x), y: Number(value.y) }
  if (!Object.values(point).every(Number.isFinite)) return null
  return point
}
