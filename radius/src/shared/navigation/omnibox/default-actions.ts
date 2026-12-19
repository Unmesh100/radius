import type { OmnibarDefaultAction, OmnibarOverlaySuggestion } from '@shared/omnibar-overlay/contracts'
import { getRuntimePlatform } from '@shared/shortcuts/contracts'
import { buildRadiusCoreTerminalPopoutPageUrl, NEWTAB_URL } from '@shared/internal-pages/urls'
import { isChatComposerSurfaceUrl } from '@shared/tabs/chat-composer-surface'
import { browserShellTabExtrasFromMetadata, type BrowserShellTabExtras } from '@shared/tabs/tab-extras'
import type { ProjectRecord } from '@shared/workspaces/project-record'
import { withWorkspaceTabPresentation } from '@shared/tabs/workspace-tab-descriptor'
import {
  tabGroupProjectContext, tabProjectFromExtras, type TabProject as OmnibarProject,
} from '@shared/tabs/tab-project-context'

import type { TabGroup } from '@shared/tabs/tab-group-observation'

/** Native observations and atomic creation commands supplied by either adapter. */
export interface OmnibarTabCommands {
  tabs: readonly { tabId: number; url: string; metadata?: unknown }[]
  tabGroups: readonly TabGroup[]
  addTab(url?: string, active?: boolean): Promise<number | null>
  addTabToGroupRight(groupId: string, url?: string, options?: OmnibarTabCreationOptions): Promise<number | null>
  splitTabWithUrl(url: string, direction?: 'left' | 'right' | 'up' | 'down', options?: OmnibarTabCreationOptions & { anchorTabId?: number | null }): Promise<number | null>
}

export interface OmnibarTabCreationOptions {
  tabExtras?: BrowserShellTabExtras
  onTabCreated?: (tabId: number) => void
}

export interface OmnibarProjectActions {
  readTabExtras: (tabId: number) => BrowserShellTabExtras | undefined
  readProject?: (projectId: string) => ProjectRecord | undefined
  startChatInCurrentTab: (options: { browserTabId: number }) => Promise<number | null>
  attachProject: (tabId: number, project: OmnibarProject) => void
}

export const CONTACT_TEAM_URL = 'https://radius.computer/get-help'

export interface OmnibarDefaultActionContext {
  anchorTabId: number | null
  groupId: string | null
  /** A picker editing an already-created blank pane fills it in place. */
  replaceBlankTab?: boolean
  /** Command+T can create in a group, but must not replace the current chat. */
  opensNewTab?: boolean
  projectChat?: OmnibarProject
  /** Group creation keeps attached workspace context on webpages and terminals too. */
  groupProject?: OmnibarProject
  /** Capture folder identity even when its workspace has not resolved yet. */
  groupProjectId?: string
}

export function omnibarDefaultActionContext(
  tabs: Pick<OmnibarTabCommands, 'tabs' | 'tabGroups'>,
  anchorTabId: number | null,
  readTabExtras?: OmnibarProjectActions['readTabExtras'],
  readProject?: OmnibarProjectActions['readProject'],
): OmnibarDefaultActionContext {
  const anchor = tabs.tabs.find(tab => tab.tabId === anchorTabId)
  const extras = anchor && (readTabExtras
    ? readTabExtras(anchor.tabId)
    : browserShellTabExtrasFromMetadata(anchor.metadata))
  const group = anchor ? tabs.tabGroups.find(group => group.tabIds.includes(anchor.tabId)) : undefined
  const groupId = group?.id ?? null
  const project = tabProjectFromExtras(extras)
  return {
    anchorTabId: anchor?.tabId ?? null,
    groupId,
    ...(anchor && isChatComposerSurfaceUrl(anchor.url) && project ? { projectChat: project } : {}),
    ...tabGroupProjectContext(group, extras, readProject),
  }
}

export function buildOmnibarDefaultActions(
  promptId: string, context: OmnibarDefaultActionContext,
  platform: NodeJS.Platform = getRuntimePlatform(),
): OmnibarOverlaySuggestion[] {
  // Only the macOS native omnibar reports a held Command key, so the split
  // affordance would be a dead hint anywhere else.
  const splitAffordance = platform === 'darwin'
  const row = (action: OmnibarDefaultAction, title: string): OmnibarOverlaySuggestion => ({
    id: `${promptId}:action:${action}`, paletteAction: action, type: 'radius-action',
    title, url: '', allowedToBeDefaultMatch: true,
    ...(splitAffordance && action !== 'contact-team' && context.anchorTabId !== null && !context.replaceBlankTab
      ? { affordance: 'Hold ⌘ to split' } : {}),
  })
  return [
    ...(context.groupId && !context.replaceBlankTab ? [
      row('new-chat-in-group', 'New Chat in Group'),
      row('new-terminal-in-group', 'New Terminal in Group'),
    ] : []),
    row('new-terminal', 'New Terminal'),
    row('new-chat', 'New Chat'),
    row('contact-team', 'Contact the team'),
  ]
}

function sameProject(left: OmnibarProject | undefined, right: OmnibarProject | undefined): boolean {
  return left?.projectPath === right?.projectPath && left?.profileId === right?.profileId &&
    left?.workspaceId === right?.workspaceId && left?.workspaceKind === right?.workspaceKind &&
    left?.sourceProjectPath === right?.sourceProjectPath &&
    left?.persistenceRootPath === right?.persistenceRootPath
}

/** Product commands use the existing native tab/split ports, never local order
 * repair. Capture the opening target and reject a stale group/split action. */
export async function performOmnibarDefaultAction(
  action: OmnibarDefaultAction,
  context: OmnibarDefaultActionContext,
  commandHeld: boolean,
  tabs: Pick<OmnibarTabCommands,
    'tabs' | 'tabGroups' | 'addTab' | 'addTabToGroupRight' | 'splitTabWithUrl'>,
  uniqueId: () => string = () => crypto.randomUUID(),
  navigate?: (tabId: number, url: string) => void | Promise<void>,
  projectActions?: OmnibarProjectActions,
): Promise<number | null> {
  const current = omnibarDefaultActionContext(
    tabs, context.anchorTabId, projectActions?.readTabExtras, projectActions?.readProject,
  )
  if (context.anchorTabId !== null && current.anchorTabId !== context.anchorTabId) {
    throw new Error('The tab that opened this menu is no longer available.')
  }
  const groupedAction = action === 'new-tab-in-group' || action === 'new-chat-in-group' || action === 'new-terminal-in-group'
  const splitTerminal = action === 'new-terminal' &&
    (context.replaceBlankTab || (commandHeld && context.anchorTabId !== null))
  const groupProject = groupedAction || splitTerminal ? current.groupProject : undefined
  if (groupedAction || splitTerminal) {
    if ((groupedAction && (context.replaceBlankTab || !context.groupId)) || current.groupId !== context.groupId) {
      throw new Error('The original tab group is no longer available.')
    }
    const live = current.groupProject
    if (context.groupProjectId !== current.groupProjectId || (current.groupProjectId && !live) ||
        !sameProject(context.groupProject, live) || (live && !projectActions)) {
      throw new Error('The original group project is no longer available.')
    }
  }
  // Native split creation inherits the anchor's group. Seed only workspace
  // metadata in that same transaction, before the new terminal page loads.
  const creationOptions = groupProject && projectActions ? {
    tabExtras: groupProject,
    onTabCreated: (tabId: number) => projectActions.attachProject(tabId, groupProject),
  } : undefined
  let result: number | null
  if (action === 'new-chat-in-project') {
    const project = context.projectChat
    const live = current.projectChat
    if (!project || !live || !projectActions || context.anchorTabId === null ||
        context.opensNewTab || context.replaceBlankTab ||
        !sameProject(project, live)) {
      throw new Error('The original chat project is no longer available.')
    }
    result = await projectActions.startChatInCurrentTab({ browserTabId: context.anchorTabId })
  } else if (groupedAction && context.groupId) {
    const terminalId = action === 'new-terminal-in-group' ? uniqueId() : null
    const url = terminalId ? buildRadiusCoreTerminalPopoutPageUrl({
      scopeId: `omnibox:${terminalId}`, conversationId: `omnibox:${terminalId}`,
      terminalInstanceId: terminalId, projectPath: groupProject?.projectPath, projectLabel: groupProject?.projectLabel,
      allowHomeDirectory: !groupProject,
    }) : undefined
    result = commandHeld && context.anchorTabId !== null
      ? await tabs.splitTabWithUrl(url ?? NEWTAB_URL, 'right', {
          anchorTabId: context.anchorTabId, ...creationOptions,
        })
      : await tabs.addTabToGroupRight(context.groupId, url, creationOptions)
  } else {
    const terminalId = action === 'new-terminal' ? uniqueId() : null
    const url = terminalId ? buildRadiusCoreTerminalPopoutPageUrl({
      scopeId: `omnibox:${terminalId}`, conversationId: `omnibox:${terminalId}`,
      terminalInstanceId: terminalId, projectPath: groupProject?.projectPath, projectLabel: groupProject?.projectLabel,
      allowHomeDirectory: !groupProject,
      ...(context.replaceBlankTab && context.anchorTabId !== null
        ? { ownerBrowserTabId: context.anchorTabId } : {}),
    }) : action === 'contact-team' ? CONTACT_TEAM_URL : NEWTAB_URL
    if (context.replaceBlankTab) {
      const target = tabs.tabs.find(tab => tab.tabId === context.anchorTabId)
      if (!target || target.url !== 'about:blank' || !navigate) {
        throw new Error('The blank pane is no longer available.')
      }
      if (groupProject) projectActions?.attachProject(target.tabId, groupProject)
      const workspace = current.groupProject ?? projectActions?.readTabExtras(target.tabId)
        ?? browserShellTabExtrasFromMetadata(target.metadata)
      await navigate(target.tabId, withWorkspaceTabPresentation(url, workspace))
      return target.tabId
    }
    result = action !== 'contact-team' && commandHeld && context.anchorTabId !== null
      ? await tabs.splitTabWithUrl(url, 'right', { anchorTabId: context.anchorTabId, ...creationOptions })
      : await tabs.addTab(url)
  }
  if (result === null) throw new Error('The new tab could not be created.')
  return result
}
