import { BackgroundTasksStrip } from '@inspector/chat-ui/agent-items'
import { createRoot } from 'react-dom/client'
import { ChatInspector } from '../../../src/renderer/features/chat/inspector/chat-inspector'
import { inspectorClient } from '../../../src/renderer/features/chat/inspector/inspector-client'
import { requestChatInspectorOpen } from '../../../src/renderer/features/chat/inspector/inspector-navigation'
import type { ChatInspectorApi } from '../../../src/shared/chat/inspector'
declare global {
  interface Window {
    inspectorSmoke: { request: ChatInspectorApi; record: (value: unknown) => Promise<void> }
  }
}
const api: ChatInspectorApi = request => window.inspectorSmoke.request(request)
const root = document.createElement('div')
root.className = 'codex-subagent-parent'; root.dataset.customSummary = 'true'
document.body.append(root)
window.addEventListener('fixture-native-inspector-toggle', () => requestChatInspectorOpen('inspector-smoke', 'toggle'))
window.addEventListener('fixture-refresh-inspector', () => void inspectorClient(api, 'inspector-smoke', '/fixture/worktree', { mode: 'branch' }).refresh(true))
const theme = document.createElement('style')
theme.textContent = `*{box-sizing:border-box}body{margin:0;font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#faf9f7;color:#292823;--theme-fg-primary:#292823;--theme-fg-secondary:#69675f;--theme-fg-muted:#8e8b84;--theme-border-default:#e8e6e1;--chat-surface-elevated:#fff;--theme-surface-hover:#f3f2ef;--interaction-duration:80ms}button,input,select{font:inherit;color:inherit}button{border:0;background:none} .codex-subagent-parent{position:relative;height:100vh}.codex-subagent-parent-content{position:relative;height:100%;min-width:0}.transcript-scroll{height:100%;overflow:auto;padding-inline:16px;scrollbar-gutter:stable}.transcript{max-width:768px;margin:auto;line-height:1.7}.transcript h1{font-size:20px}.composer-frame{position:absolute;bottom:28px;inset-inline:0;padding-inline:16px}.composer{max-width:752px;margin-inline:auto;border:1px solid #ddd;border-radius:16px;padding:20px;background:#fff}.reply{border-radius:14px;background:#f0eeea;padding:16px;margin:24px 0}`
document.head.append(theme)
createRoot(root).render(<>
  <main className="codex-subagent-parent-content"><div className="transcript-scroll" data-streaming-style-part="chat-scroll-container"><div className="transcript"><h1>Chat inspector</h1><div className="reply">Add worktree and pull request status to the chat.</div><p>The inspector shares one snapshot with the native tab indicators. Checks, reviews and merge readiness remain separate.</p><p>Opening attachments and child chats keeps this conversation and its draft mounted.</p></div></div><div className="composer-frame" data-chat-input-frame><div className="composer"><input aria-label="Draft message" placeholder="Ask a follow-up…" defaultValue="Keep my draft" /></div></div></main>
  <ChatInspector conversationId="inspector-smoke" chatTitle="Wire the chat inspector" inSplitPane={new URLSearchParams(location.search).has("splitPane")} workspacePath="/fixture/worktree" api={api}
    agents={[{ threadId: 'child-1', agentPath: '/root/atlas', name: 'Atlas', status: 'running', updatedAt: Date.now() }, { threadId: 'child-2', agentPath: '/root/lyra', name: 'Lyra', status: 'completed', updatedAt: Date.now() }]}
    onOpenSubagent={id => window.inspectorSmoke.record({ child: id })}
    onOpenTarget={target => window.inspectorSmoke.record({ target })}
    onOpenChanges={(projectPath, review) => window.inspectorSmoke.record(review?.turnId ? { diff: projectPath, turnId: review.turnId, file: review.initialFilePath } : { diff: projectPath, mode: review?.mode })}
    backgroundTasks={<BackgroundTasksStrip
      tasks={[{ key: 'fixture-task', taskId: 'fixture-task', label: 'Running in background: Local preview', isSubagent: false }]}
      onStopTask={async task => {
        await window.inspectorSmoke.record({ stop: task.taskId })
        return 'stopped'
      }}
      presentation="inline"
    />}
    plan={{ key: 'plan', totalCount: 3, completedCount: 2, currentStepIndex: 2, steps: [{ id: '1', content: 'Wire shared status service', status: 'completed' }, { id: '2', content: 'Add native tab indicators', status: 'completed' }, { id: '3', content: 'Verify inspector behavior', status: 'in_progress' }] }} />
</>)
