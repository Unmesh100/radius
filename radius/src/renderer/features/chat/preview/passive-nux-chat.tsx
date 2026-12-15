import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { ChatInput } from '@inspector/chat-ui/composer'
import { UserMessage } from '@inspector/chat-ui/UserMessage'
import { ChatScrollableTranscript } from '@inspector/chat-ui/shells'
import { SharedAgentItemRenderer, SharedStreamingAgentItemRenderer } from '@inspector/chat-ui/agent-items'
import { TranscriptPlaybackContext } from '@inspector/chat-ui/contexts'
import { ToolEventRenderer, ToolHostProvider } from '@inspector/chat-ui/tools'
import type { AgentRunEntry } from '@inspector/chat-core'
import { Plus } from 'lucide-react'
import githubFavicon from '../../../../../native/macos-settings/import-prototype/FixtureFavicons/github.com.png?inline'
import { ChatSurfaceLayout } from '../components/chat-surface-layout'
import { BROWSER_SHELL_CHAT_PERMISSION_OPTIONS } from '../runtime/permission-options'
import '../../../shared/styles/browser-shell.css'

const root = document.documentElement
root.classList.toggle('dark', root.dataset.radiusTheme === 'dark')
root.dataset.page = 'chat'
const prompt = 'Look at Greptile’s comments and pls address.'
const modelOptions = [{ id: 'gpt-5.4', label: 'GPT-5.4', provider: 'codex' }]
const messages = [{ key: 'nux-user', turnIndex: 0, messageIndex: 0, text: prompt }]
// Match the current-page item supplied by browser-shell-page-attachment.tsx.
// The production ChatInput owns card sizing, spacing, corners, and typography.
// Only the fixed, inlined favicon replaces the live favicon resolver here.
const pageReference = {
  id: 'tab:1', path: 'browser-tab', label: 'Pull requests',
  url: 'https://github.com/radius/browser/pulls', favicon: githubFavicon,
}
const pageAttachment = {
  id: 'current-tab:nux:tab:1', kind: 'page' as const, countsForSubmit: false,
  title: pageReference.label, subtitle: 'github.com',
  icon: <img src={githubFavicon} alt="" className="h-6 w-6 rounded-md" />,
}
const noop = () => {}
// The passive fixture has no live space-accent provider. Explicitly suppress
// the shared shell's fallback glows, preserving its normal light/dark canvas.
const flatChatCanvas: React.CSSProperties = Object.fromEntries(
  ['primary', 'secondary'].flatMap(channel =>
    ['start', 'mid'].flatMap(stop =>
      ['', '-dark'].map(theme => [`--chat-page-glow-${channel}-${stop}${theme}`, 'transparent']))),
)
const answer = 'Greptile flagged two fixes:\n\n- Handle empty spaces when restoring tabs.\n- Keep the selected tab after sidebar updates.\n\nI’ll update the code and run the relevant tests.'
const answerWords = answer.match(/\S+\s*/g) ?? []
function previewRuns(toolWorking: boolean, wordCount: number): AgentRunEntry[] {
  // Native playback supplies fractional word progress. Reveal the next word
  // progressively instead of snapping it in and repeatedly hiding its tail.
  const completeWords = Math.floor(wordCount)
  const nextWord = answerWords[completeWords] ?? ''
  const prefix = answerWords.slice(0, completeWords).join('') +
    nextWord.slice(0, Math.floor(nextWord.length * (wordCount - completeWords)))
  // Do not briefly parse a bare list marker as a paragraph before its text.
  const text = prefix.replace(/\n[ \t]*-[ \t]*$/, '\n')
  return [{
  key: 'nux-run', runId: 'nux-run', turnIndex: 0,
  // The same normalized browser_run lifecycle and interleaved work renderer
  // as a real Codex conversation. Fixed payloads never execute a tool.
  items: [{ kind: 'interleaved-explore', key: 'nux-browser-work', runId: 'nux-run', isActive: toolWorking,
    items: [{ kind: 'tool', key: 'nux-read-comments', runId: 'nux-run', callId: 'nux-read-comments',
      toolName: 'browser_run', label: 'Read Greptile’s comments', status: toolWorking ? 'started' : 'completed',
      tool: { kind: 'browser', protocol: 'web', isExploreLike: true },
      payload: { args: { title: 'Read Greptile’s comments', browserTarget: { tabId: 1, url: pageReference.url, title: pageReference.label } },
        ...(toolWorking ? {} : { result: { success: { details: { tab: { url: pageReference.url, title: pageReference.label } },
          comments: ['Handle an empty space before restoring tabs.', 'Keep the selected tab after a sidebar update.'] } } }) },
    }],
  }, ...(!toolWorking && text ? [{ kind: 'assistant' as const, key: 'nux-answer', runId: 'nux-run', segmentId: 'nux-answer', isFinal: wordCount >= answerWords.length,
    // Match message.delta from the real app: final_answer describes where
    // the text belongs, not whether its bytes have finished streaming. Without
    // this phase, live text is classified as work and hidden in the closed drawer.
    phase: 'final_answer' as const,
    text }] : [])],
}] }

// This is only the local, passive tutorial fixture: no live conversation or
// surface binding is created. Keep the mounted transcript/composer intact.
function subscribeToPreviewState(onChange: () => void) {
  const observer = new MutationObserver(onChange)
  observer.observe(root, { attributes: true, attributeFilter: ['data-radius-chat-state', 'data-radius-chat-draft', 'data-radius-chat-words', 'data-radius-chat-motion'] })
  return () => observer.disconnect()
}
function isWorking() { return root.dataset.radiusChatState !== 'result' }
function currentDraft() { return root.dataset.radiusChatDraft ?? null }
function currentMotion() { return root.dataset.radiusChatMotion ?? '{}' }
function currentWordCount() {
  const count = Number(root.dataset.radiusChatWords ?? answerWords.length)
  return Number.isFinite(count) ? Math.max(0, Math.min(answerWords.length, count)) : answerWords.length
}

function fail() {
  root.dataset.nuxChatState = 'error'
  document.title = 'RadiusChatFailed'
}
window.addEventListener('error', fail)
window.addEventListener('unhandledrejection', fail)

class PreviewBoundary extends React.Component<React.PropsWithChildren, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch() { fail() }
  render() { return this.state.failed ? null : this.props.children }
}

function Preview() {
  const toolWorking = React.useSyncExternalStore(subscribeToPreviewState, isWorking)
  const wordCount = React.useSyncExternalStore(subscribeToPreviewState, currentWordCount)
  const working = toolWorking || wordCount < answerWords.length
  const draft = React.useSyncExternalStore(subscribeToPreviewState, currentDraft)
  const motionJSON = React.useSyncExternalStore(subscribeToPreviewState, currentMotion)
  const motion = React.useMemo(() => JSON.parse(motionJSON) as { caret?: boolean; elapsed?: number; reveal?: number; open?: number }, [motionJSON])
  const playback = React.useMemo(() => ({ elapsedMs: (motion.elapsed ?? 1) * 1000,
    textIsPlaybackControlled: true,
    disclosureOpenFraction: motion.open ?? (working ? 1 : 0) }), [motion.elapsed, motion.open, working])
  const composing = draft !== null
  const agentRuns = React.useMemo(() => previewRuns(toolWorking, wordCount), [toolWorking, wordCount])
  React.useEffect(() => {
    void document.fonts.ready.then(() => requestAnimationFrame(() => requestAnimationFrame(() => {
      if (root.dataset.nuxChatState === 'error') return
      root.dataset.nuxChatState = 'ready'
      document.title = 'RadiusChatReady'
    })))
  }, [])
  return <TranscriptPlaybackContext.Provider value={playback}><ToolHostProvider value={{ isGlobalStreaming: !composing && working, pendingMcpToolCalls: [], approvalMode: 'run_everything',
    renderBrowserActivityIcon: ({ className }) => <img src={githubFavicon} alt="" className={className} /> }}>
    <ChatSurfaceLayout presentation="fullscreen" className="internal-chat-surface" style={flatChatCanvas}
    messagesContent={<ChatScrollableTranscript
      isStreaming={!composing && working}
      userMessageEntries={composing ? [] : messages} agentRunEntries={composing ? [] : agentRuns} visualStyle="inline-start"
      suppressEmptyState scrollToBottomOnMount={false}
      containOffscreenTurnGroups={false} suppressAgentRunCopyButton={working}
      renderUserMessage={(entry, args) => <UserMessage text={entry.text} turnIndex={entry.turnIndex}
        messageIndex={args.index} providerOptions={[]} modelOptions={modelOptions}
        pageReferences={[pageReference]}
        visualStyle={args.visualStyle} enableEditing={false} showToolbar={false} />}
      renderAgentItem={(item) => <SharedStreamingAgentItemRenderer item={item} isStreaming={item.kind === 'interleaved-explore' ? toolWorking : working}
        renderTool={(tool, _streaming, options) => <ToolEventRenderer item={tool} nestedInSharedHeading={options?.nestedInSharedHeading} />}
        renderFallback={(fallback, streaming) => fallback.kind === 'tool'
          ? <ToolEventRenderer item={fallback} /> : fallback.kind === 'assistant'
            // Exact app assistant renderer; replay supplies paced source deltas.
            ? <div data-nux-word-reveal>
                <SharedAgentItemRenderer item={fallback} isStreaming={streaming} />
              </div>
            : <SharedAgentItemRenderer item={fallback} isStreaming={streaming} />} />}
    />}
    inputContent={<div className="browser-shell-chat-composer-stack" data-nux-typing={composing ? 'true' : undefined}
      style={{ '--nux-caret-opacity': motion.caret === false ? 0 : 1 } as React.CSSProperties}>
      <style>{`
        [data-nux-typing="true"] .ProseMirror > p:last-child::after {
          content: ''; display: inline-block; width: 1px; height: 1em;
          margin-left: 1px; vertical-align: -0.12em; background: currentColor;
          pointer-events: none;
          opacity: var(--nux-caret-opacity, 1);
        }
        [data-nux-typing="true"] .ProseMirror > p:last-child > br.ProseMirror-trailingBreak { display: none; }
      `}</style>
      <ChatInput value={draft ?? ''} onChange={noop} isStreaming={!composing && working} onStop={noop}
        projectContext={{ picker: { icon: <Plus className="size-4" />, ariaLabel: 'Add context', title: 'Add context' } }}
        providers={false}
        models={{ value: 'gpt-5.4', options: modelOptions,
          groups: [{ id: 'codex', label: 'Codex', options: modelOptions }], openDirection: 'up' }}
        permissions={{ value: 'default', options: BROWSER_SHELL_CHAT_PERMISSION_OPTIONS,
          hideText: false, shortText: false, openDirection: 'up' }}
        intelligence={{ value: 'high', options: [{id:'low',label:'Low'},{id:'medium',label:'Medium'},{id:'high',label:'High'}] }}
        speed={false} attachments={{ items: composing ? [pageAttachment] : [], onRemove: noop }}
        contextUsage={false} promptHistory={false} queue={false} />
    </div>}
  /></ToolHostProvider></TranscriptPlaybackContext.Provider>
}

const element = document.getElementById('nux-chat')
if (!element) throw new Error('Chat preview host missing')
createRoot(element).render(<PreviewBoundary><Preview /></PreviewBoundary>)
