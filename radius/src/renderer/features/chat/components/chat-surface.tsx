import * as React from 'react'
import { ChatInput } from '@inspector/chat-ui'
import { SubagentWorkspace, type SubagentWorkspaceProps, type ToolHostContextValue } from '@inspector/chat-ui/tools'
import { buildSubagentPageUrl } from '@shared/chat/chat-url'
import { buildRadiusCoreProjectGitDiffPageUrl } from '@shared/internal-pages/urls'
import { resolveChatLinkNavigationTarget, type ChatLinkNavigationTarget } from '@shared/chat/link-navigation'
import { AgentBrowserPip } from '@renderer/features/browser-harness/agent-browser-pip'
import { CloudVmPip } from '@renderer/features/cloud-vm/cloud-vm-pip'
import { ChatInspector, type ChatInspectorProps } from '../inspector/chat-inspector'
import { BrowserShellToolHostProvider } from './browser-shell-tool-host-provider'
import type { BrowserActivityFaviconTab } from './browser-activity-favicon'
import { ChatLinkNavigationBoundary } from './chat-link-navigation-boundary'
import { ChatBranchDropdown, type ChatBranchProjectGitClient } from './chat-branch-dropdown'
import { ChatMachineDropdown } from './chat-machine-dropdown'
import { ChatTextSelectionToolbar } from './chat-text-selection-toolbar'
import { ChatSurfaceLayout } from './chat-surface-layout'

export { BROWSER_SHELL_CHAT_PERMISSION_OPTIONS } from '@renderer/features/chat/runtime/permission-options'

export function ChatSurfaceCore({
  controller,
}: {
  controller: ChatSurfaceController
}) {
  const messagesContent = controller.textSelectionActions
    ? (
        <ChatTextSelectionToolbar
          onAddToChat={controller.textSelectionActions.onAddToChat}
          onAskInSideChat={controller.textSelectionActions.onAskInSideChat}
        >
          {controller.messagesContent}
        </ChatTextSelectionToolbar>
      )
    : controller.messagesContent

  const surface = (<ChatSurfaceLayout
        className={controller.className}
        style={controller.style}
        presentation={controller.presentation}
        bottomDockHeight={controller.bottomDockHeight}
        bottomDockOpen={controller.bottomDockOpen}
        bottomDockResizing={controller.bottomDockResizing}
        bottomDock={controller.bottomDock}
        compactInputGap={controller.compactInputGap}
        messagesContent={(
          <ChatLinkNavigationBoundary>
            {messagesContent}
          </ChatLinkNavigationBoundary>
        )}
        permissionBanner={controller.permissionBanner}
        transcriptOverlay={(
          <>
            <AgentBrowserPip conversationId={controller.toolHost.conversationId} />
            <CloudVmPip conversationId={controller.toolHost.conversationId} />
          </>
        )}
        authFallbackBanner={controller.authFallbackBanner}
        errorBanner={controller.errorBanner}
        inputShellRef={controller.inputShellRef}
        isDragOver={controller.isDragOver}
        dragHandlers={controller.dragHandlers}
        fileInput={controller.fileInput}
        fadeOutContent={controller.fadeOutContent}
        inputContent={controller.inputContent}
      />
  )

  return (
    <BrowserShellToolHostProvider
      conversationId={controller.toolHost.conversationId}
      onVisualizationFollowUp={controller.toolHost.onVisualizationFollowUp}
      isStreaming={controller.toolHost.isStreaming}
      browserTabs={controller.toolHost.browserTabs}
      workspacePath={controller.toolHost.workspacePath}
      onPlanReply={controller.toolHost.onPlanReply}
      onOpenLink={controller.toolHost.onOpenLink}
    >
      {controller.subagents ? (
        // Keep the parent surface mounted when the first receipt assigns its
        // conversation. Adding/keying this wrapper then replays the message
        // and Thinking entrances and replaces the user's editor.
        <SubagentWorkspace
          conversationId={controller.toolHost.conversationId ?? null} runs={controller.subagents.runs}
          read={controller.subagents.read} isStreaming={controller.toolHost.isStreaming}
          renderSummary={controller.inspector && controller.toolHost.conversationId ? (agents, onOpenSubagent) => {
            const { conversationId, workspacePath, onOpenLink } = controller.toolHost
            if (!conversationId || !controller.inspector) return null
            return <ChatInspector key={conversationId} {...controller.inspector} conversationId={conversationId}
              workspacePath={workspacePath} agents={agents} onOpenSubagent={onOpenSubagent} isStreaming={controller.toolHost.isStreaming}
              onOpenTarget={async target => {
                const resolved = resolveChatLinkNavigationTarget(target, { workspacePath })
                if (!resolved || !onOpenLink) throw new Error('This attachment cannot be opened here.')
                await onOpenLink(resolved)
              }} onOpenChanges={onOpenLink ? (projectPath, review) => {
                void onOpenLink({ kind: 'internal-split', url: buildRadiusCoreProjectGitDiffPageUrl({ ...review, projectPath, conversationId }) })
              } : undefined} />
          } : undefined}
          onOpen={(threadId, name) => {
            const { conversationId, onOpenLink } = controller.toolHost
            if (!conversationId || !onOpenLink) throw new Error('The chat tab is unavailable.')
            return onOpenLink({ kind: 'internal-split', url: buildSubagentPageUrl(conversationId, threadId, name) })
          }}>
          {surface}
        </SubagentWorkspace>
      ) : surface}
    </BrowserShellToolHostProvider>
  )
}

interface ChatSurfaceDragHandlers {
  onDragEnterCapture?: React.DragEventHandler<HTMLDivElement>
  onDragOverCapture?: React.DragEventHandler<HTMLDivElement>
  onDragLeaveCapture?: React.DragEventHandler<HTMLDivElement>
  onDropCapture?: React.DragEventHandler<HTMLDivElement>
}

export interface ChatSurfaceController {
  className?: string
  style: React.CSSProperties
  presentation: 'default' | 'fullscreen'
  bottomDockHeight: number
  bottomDockOpen: boolean
  bottomDockResizing: boolean
  bottomDock: React.ReactNode
  compactInputGap: boolean
  messagesContent: React.ReactNode
  textSelectionActions?: {
    onAddToChat: (text: string) => void
    onAskInSideChat?: (text: string) => void
  }
  permissionBanner: React.ReactNode
  authFallbackBanner: React.ReactNode
  errorBanner: React.ReactNode
  inputShellRef: React.Ref<HTMLDivElement>
  isDragOver: boolean
  dragHandlers?: ChatSurfaceDragHandlers
  fileInput: React.ReactNode
  fadeOutContent: boolean
  inputContent: React.ReactNode
  subagents?: Pick<SubagentWorkspaceProps, 'runs' | 'read'>
  inspector?: Pick<ChatInspectorProps, 'api' | 'chatTitle' | 'inSplitPane' | 'plan' | 'backgroundTasks' | 'sources'>
  toolHost: {
    conversationId?: string
    onVisualizationFollowUp?: (prompt: string) => void | Promise<unknown>
    isStreaming: boolean
    browserTabs?: readonly BrowserActivityFaviconTab[]
    workspacePath?: string
    onPlanReply?: ToolHostContextValue['onPlanReply']
    onOpenLink?: (target: ChatLinkNavigationTarget) => void | Promise<unknown>
  }
}

type ChatInputProps = React.ComponentProps<typeof ChatInput>

export interface ChatComposerController {
  activityContent?: React.ReactNode
  questionContent?: React.ReactNode
  input: string
  setInput: ChatInputProps['onChange']
  placeholder?: string
  isStreaming: boolean
  enterDuringTurn?: ChatInputProps['enterDuringTurn']
  onStop: ChatInputProps['onStop']
  sendDisabled: boolean
  projectContext: ChatInputProps['projectContext']
  permissions: ChatInputProps['permissions']
  providers: ChatInputProps['providers']
  models: ChatInputProps['models']
  intelligence: ChatInputProps['intelligence']
  speed: ChatInputProps['speed']
  contextUsage: ChatInputProps['contextUsage']
  attachments: ChatInputProps['attachments']
  queue: ChatInputProps['queue']
  promptHistory: ChatInputProps['promptHistory']
  preSendNotice?: ChatInputProps['preSendNotice']
  /** Shown above the composer while a send is held for a provider sign-in. */
  connectBanner?: React.ReactNode
  shellClassName?: ChatInputProps['shellClassName']
  editor: ChatInputProps['editor']
  shortcuts: ChatInputProps['shortcuts']
  focusHint?: ChatInputProps['focusHint']
  showBranchDropdown: boolean
  branchCopyToastContextKey?: string | number | null
  branchFallbackName?: string | null
  branchLifecycleStatus?: 'loading' | 'failed'
  branchProjectGit?: ChatBranchProjectGitClient
  branchProjectPath?: string | null
  machineConversationId?: string | null
  machineHasMessages?: boolean
  onRequestMachineSwitch?: (prompt: string) => void
  onMachineBusyChange?: (busy: boolean) => void
}

export interface ChatComposerCoreProps {
  controller: ChatComposerController
}

/** A model, effort or speed the user chose here seeds the next new chat in the same project. */
export const ChatComposerCore = React.memo(function ChatComposerCore({
  controller,
}: ChatComposerCoreProps) {
  const [movedLocalCwd, setMovedLocalCwd] = React.useState<string | null>(null)
  React.useEffect(() => {
    setMovedLocalCwd(null)
  }, [controller.machineConversationId])

  const effectiveBranchProjectPath = movedLocalCwd ?? controller.branchProjectPath ?? null
  const showBranchDropdown = (controller.showBranchDropdown || Boolean(movedLocalCwd))
    && Boolean(effectiveBranchProjectPath || controller.branchLifecycleStatus)

  return (
    <div className="browser-shell-chat-composer-stack">
      {controller.connectBanner}
      {(showBranchDropdown || Boolean(controller.machineConversationId)) ? (
        <div className="newtab-controls chat-input-project-strip">
          <ChatBranchDropdown
            copyToastContextKey={controller.branchCopyToastContextKey}
            fallbackBranchName={controller.branchFallbackName}
            lifecycleStatus={showBranchDropdown ? controller.branchLifecycleStatus : undefined}
            projectGit={controller.branchProjectGit}
            projectPath={showBranchDropdown ? effectiveBranchProjectPath : null}
          />
          {controller.machineConversationId ? (
            <ChatMachineDropdown
              conversationId={controller.machineConversationId}
              projectPath={effectiveBranchProjectPath}
              hasMessages={Boolean(controller.machineHasMessages)}
              onRequestAgentSwitch={controller.onRequestMachineSwitch}
              onBusyChange={controller.onMachineBusyChange}
              onLocalCwdChange={setMovedLocalCwd}
            />
          ) : null}
        </div>
      ) : null}
      <ChatInput
        value={controller.input}
        onChange={controller.setInput}
        activityContent={controller.activityContent}
        questionContent={controller.questionContent}
        placeholder={controller.placeholder}
        isStreaming={controller.isStreaming}
        enterDuringTurn={controller.enterDuringTurn}
        onStop={controller.onStop}
        sendDisabled={controller.sendDisabled}
        projectContext={controller.projectContext}
        permissions={controller.permissions}
        providers={controller.providers}
        models={controller.models}
        intelligence={controller.intelligence}
        speed={controller.speed}
        contextUsage={controller.contextUsage}
        attachments={controller.attachments}
        queue={controller.queue}
        promptHistory={controller.promptHistory}
        preSendNotice={controller.preSendNotice}
        shellClassName={controller.shellClassName}
        editor={controller.editor}
        shortcuts={controller.shortcuts}
        focusHint={controller.focusHint}
      />
    </div>
  )
})
