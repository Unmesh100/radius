import React from 'react'
import { SubagentChatSurface } from './subagent-chat-surface'
import type { AgentRunEntry } from '@inspector/chat-core'
import { CHAT_PAGE, type ChatPageCommand } from '@shared/internal-pages/contracts/chat'
import { SubagentWorkspace } from '@inspector/chat-ui/tools'
import { BrowserShellToolHostProvider } from '@renderer/features/chat/components/browser-shell-tool-host-provider'
import type { ChatLinkNavigationTarget } from '@shared/chat/link-navigation'
import { useContentViewPage } from '@renderer/lib/internal-pages/use-content-view-page'
import { buildSubagentPageUrl, type SubagentPageRoute } from '@shared/chat/chat-url'
import { useChatPageAccent } from './use-chat-page-accent'
import { buildChatSurfaceAccentStyle } from '@renderer/features/chat/components/chat-surface.helpers'
import { applyInternalPageAppearance } from '@renderer/lib/internal-pages/theme'
import { getRadiusCoreChatApi, readInternalPageSubagents, sendInternalPageSubagentMessage } from './chat-host-api'

const emptySubagentRuns: AgentRunEntry[] = []

export default function SubagentInternalPage({ route }: { route: SubagentPageRoute }) {
  const { profileColorHex, updateProfile } = useChatPageAccent()
  const style = React.useMemo(() => buildChatSurfaceAccentStyle(profileColorHex), [profileColorHex])
  const { post } = useContentViewPage(CHAT_PAGE, {
    'theme:changed': applyInternalPageAppearance,
    'profiles:updated': updateProfile,
  })
  const openLink = React.useCallback((target: ChatLinkNavigationTarget) => {
    const api = getRadiusCoreChatApi()
    const command: ChatPageCommand = { type: 'open-link', target }
    if (api) api.sendCommand(command)
    else post('chat:command', command)
  }, [post])
  React.useEffect(() => { document.title = route.threadId ? `Subagent — ${route.name}` : 'Subagents' }, [route.name, route.threadId])
  return <BrowserShellToolHostProvider conversationId={route.conversationId} isStreaming={false} onOpenLink={openLink}>
    <SubagentWorkspace conversationId={route.conversationId} runs={emptySubagentRuns} read={readInternalPageSubagents}
      isStreaming={false} page={route}
      renderDetail={detail => <SubagentChatSurface key={`${route.conversationId}:${detail.threadId}`}
        style={style} conversationId={route.conversationId} detail={detail} send={sendInternalPageSubagentMessage} />}
      onOpen={(threadId, name) => openLink({ kind: 'internal-split', url: buildSubagentPageUrl(route.conversationId, threadId, name) })}
      onBack={() => { window.location.href = buildSubagentPageUrl(route.conversationId, null) }} />
  </BrowserShellToolHostProvider>
}
