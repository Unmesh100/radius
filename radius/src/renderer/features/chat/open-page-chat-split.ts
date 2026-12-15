import type { NativeBrowserShellTabsSourceSnapshot } from '@renderer/features/native-shell/native-browser-shell-tabs-source'
import {
  browserShellTabExtrasStore,
  type BrowserShellTabExtras,
} from '@renderer/features/tabs/state/tab-extras-store'
import { buildRadiusCoreChatPageUrl, parseChatPageUrl, withInitialChatComposerFocus } from '@shared/chat/chat-url'
import { withChatPageContextSeed, type ChatPageContextSeed } from '@shared/chat/chat-page-context'
import { rendererChatRuntimeService } from './host/renderer-chat-runtime-service'
import { rendererChatConversationService } from './host/renderer-chat-conversation-service'
import { rendererProfilesStore } from '@renderer/features/profiles/state/renderer-profiles-store'
import { DEFAULT_CHAT_CHROME_TITLE } from '@renderer/features/tabs/lib/browser-tab-title'
import { rendererChatHostStore } from './host/renderer-chat-host-store'
import { assertNewChatWorkspace, resolveNewChatWorkspace } from './lib/chat-workspace-inheritance'
import { recordChatDeliveryDiagnostic } from '@shared/observability/chat-delivery-diagnostics'
import type { ProjectRecord } from './context/chat-conversations-state'
import { withWorkspaceTabPresentation } from '@renderer/features/tabs/lib/workspace-tab-descriptor'

type PageChatSplitTarget = Pick<NativeBrowserShellTabsSourceSnapshot,
  'activeTabId' | 'tabGroups' | 'splitTabWithUrl'> & {
    tabs: readonly { tabId: number; url: string; title?: string; displayTitle?: string | null; favicons?: string[] }[]
  }

/** Create and activate one native split member; never bind a conversation to
 * the source page or repurpose its draft. Materialize the fresh conversation
 * only after native creation succeeds, and bind it only to that new tab. */
export async function openPageChatSplit(
  target: PageChatSplitTarget,
  extras: Pick<typeof browserShellTabExtrasStore, 'getExtras' | 'updateExtras'> = browserShellTabExtrasStore,
  uniqueId: () => string = () => crypto.randomUUID(),
  conversations: Pick<typeof rendererChatConversationService, 'createConversationWithId'> = rendererChatConversationService,
  readProject: (id: string) => ProjectRecord | undefined = id => rendererChatHostStore.getSnapshot().projectsById[id],
  readRuntime = rendererChatRuntimeService.getRuntimeSelectionForTab,
): Promise<number | null> {
  const anchorTabId = target.activeTabId
  const source = target.tabs.find(tab => tab.tabId === anchorTabId)
  if (anchorTabId === null || !source) return null
  const chatId = uniqueId()
  // Capture presentation and project scope before native activation changes.
  const sourceExtras = extras.getExtras(anchorTabId)
  const scope: BrowserShellTabExtras = {
    startChatRuntime: readRuntime(anchorTabId),
    ...resolveNewChatWorkspace({ browserTabId: anchorTabId, tabGroups: target.tabGroups,
      extras: sourceExtras, readProject, entryPoint: 'page-chat-split' }),
    profileId: sourceExtras?.profileId ?? rendererProfilesStore.getSnapshot().currentProfile?.id,
  }
  const chatPageContext: ChatPageContextSeed | undefined = source.url.trim() ? {
    chatId,
    page: {
      kind: 'browser-tab', path: 'browser-tab',
      id: `tab:${anchorTabId}`, tabId: `tab:${anchorTabId}`,
      url: source.url,
      label: source.displayTitle?.trim() || source.title?.trim() || source.url,
      ...(source.favicons?.[0] ? { favicon: source.favicons[0] } : {}),
    },
  } : undefined
  // The new document needs its card before the native create ACK and the
  // first host snapshot. Tab extras below remain the durable host projection.
  const url = withWorkspaceTabPresentation(
    withChatPageContextSeed(withInitialChatComposerFocus(buildRadiusCoreChatPageUrl(chatId)), chatPageContext), scope,
  )
  let createdTabId: number | undefined
  try {
    const tabId = await target.splitTabWithUrl(url, 'right', {
      anchorTabId,
      tabExtras: { ...scope, chatPageContext },
      onTabCreated: tabId => {
        createdTabId = tabId
        extras.updateExtras(tabId, { ...scope, chatPageContext })
        const identity = conversations.createConversationWithId({
          ...scope,
          browserTabId: tabId,
          conversationId: chatId,
          label: DEFAULT_CHAT_CHROME_TITLE,
        })
        assertNewChatWorkspace(scope, identity, extras.getExtras(tabId), 'page-chat-split')
      },
    })
    if (tabId === null || createdTabId !== tabId) throw new Error('The page chat split could not be created.')
    return tabId
  } catch (error) {
    recordChatDeliveryDiagnostic('workspace.split_failed', {
      browserTabId: createdTabId ?? anchorTabId, entryPoint: 'page-chat-split',
      reason: createdTabId === undefined ? 'native-create-failed' : 'conversation-bind-failed',
    })
    throw error
  }
}

/** Side chat for a transcript selection. The source chat page mints `chatId`
 * and saves the selection as that chat's composer draft before asking, so the
 * split is born with its quote attached. The id must not name an open chat. */
export async function openSelectionSideChat(
  target: PageChatSplitTarget,
  chatId: string,
  open: (target: PageChatSplitTarget, extras: undefined, uniqueId: () => string) => Promise<number | null> = openPageChatSplit,
): Promise<number | null> {
  if (target.tabs.some(tab => parseChatPageUrl(tab.url) === chatId)) return null
  return open(target, undefined, () => chatId)
}
