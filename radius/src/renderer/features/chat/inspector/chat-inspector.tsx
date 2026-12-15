import { projectFolderIconDataUri } from '@inspector/brand-icons/file-icons'
import * as React from 'react'
import { Layers, ChevronRight, ExternalLink, X, Paperclip, ListChecks, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from 'lucide-react'
import type { SubagentSummary } from '@inspector/chat-core'
import type { ActivePlanProgress } from '../plan-progress/plan-progress-model'
import type { CitationSourceSnapshot } from '../components/citation-hydration-helpers'
import { pullRequestIndicator, pullRequestStatusLabel, type ChatInspectorApi, type InspectorAttachment, type InspectorPullRequest } from '@shared/chat/inspector'
import type { ProjectGitDiffPageUrlPayload } from '@shared/internal-pages/urls'
import { getSubagentFaviconDataUri } from '@shared/tabs/page-favicon'
import { projectLabelForRootPath } from '@shared/workspaces/project-record'
import { useChatInspector } from './inspector-client'
import { subscribeChatInspectorOpen } from './inspector-navigation'
import './chat-inspector.css'

export function InspectorPrIcon({ pr }: { pr: InspectorPullRequest }) {
  const status = pullRequestIndicator(pr)
  const Icon = { open: GitPullRequest, merged: GitMerge, closed: GitPullRequestClosed, draft: GitPullRequestDraft }[pr.state]
  return <span className="chat-inspector-pr-icon" data-status={status}><Icon size={16} aria-hidden="true" /></span>
}
function Section({ title, icon, children, count, collection = false }: { title: string; icon?: React.ReactNode; children: React.ReactNode; count?: React.ReactNode; collection?: boolean }) {
  const [open, setOpen] = React.useState(false)
  return <details className="chat-inspector-section" data-collection={collection || undefined} open={open} onToggle={event => setOpen(event.currentTarget.open)}><summary>{icon}<span>{title}</span>{count !== undefined ? <span className="chat-inspector-count">{count}</span> : null}<ChevronRight size={12} aria-hidden="true" /></summary><div className="chat-inspector-section-content">{open && children}</div></details>
}
function Collection({ size, title, children }: {
  size: number
  title: string
  children: React.ReactNode
}) {
  if (!size) return null
  if (size === 1) return <>{children}</>
  return <Section title={title} collection>{children}</Section>
}
export interface ChatInspectorProps {
  conversationId: string
  chatTitle?: string
  inSplitPane?: boolean
  workspacePath?: string
  api: ChatInspectorApi
  agents: SubagentSummary[]
  onOpenSubagent: (threadId: string) => void
  isStreaming?: boolean
  onOpenTarget: (target: string, kind: 'url' | 'file') => void | Promise<unknown>
  onOpenChanges?: (projectPath: string, review: ProjectGitDiffPageUrlPayload | undefined) => void
  plan?: ActivePlanProgress | null
  backgroundTasks?: React.ReactNode
  sources?: readonly CitationSourceSnapshot[]
}
const branchReview = { mode: 'branch' } as const

export function ChatInspector(props: ChatInspectorProps) {
  const { conversationId, api, workspacePath, agents } = props
  const [expanded, setExpanded] = React.useState(false)
  const { snapshot, loading, error, client } = useChatInspector(api, conversationId, workspacePath, expanded ? branchReview : undefined)
  const panel = React.useRef<HTMLElement>(null)
  const panelBody = React.useRef<HTMLDivElement>(null)
  const [actionError, setActionError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const openSubagent = props.onOpenSubagent
  const button = React.useRef<HTMLButtonElement>(null)
  const panelId = React.useId()
  const restoreFocus = React.useRef(false)
  const close = React.useCallback((focusToggle: boolean) => {
    restoreFocus.current = focusToggle
    setExpanded(false)
  }, [])
  React.useLayoutEffect(() => {
    const body = panelBody.current
    const parent = panel.current?.parentElement
    if (!expanded || !body || !parent) return

    const updateHeight = () => parent.style.setProperty('--chat-inspector-open-height', `${body.offsetHeight}px`)
    updateHeight()
    const observer = new ResizeObserver(updateHeight)
    observer.observe(body, { box: 'border-box' })
    return () => {
      observer.disconnect()
      parent.style.removeProperty('--chat-inspector-open-height')
    }
  }, [expanded])
  React.useEffect(() => {
    const inspector = panel.current
    const root = inspector?.closest('.codex-subagent-parent')
    if (!expanded || !inspector || !root) return
    const document = inspector.ownerDocument
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape' || !root.contains(event.target as Node)) return
      if (!props.inSplitPane && !button.current?.getClientRects().length) return
      event.preventDefault()
      close(true)
    }
    const dismissOutside = (event: PointerEvent) => {
      const target = event.target as Node
      if (inspector.contains(target) || button.current?.contains(target)) return
      if (getComputedStyle(inspector).getPropertyValue('--chat-inspector-floating').trim() === '1') close(false)
    }
    document.addEventListener('keydown', dismissOnEscape)
    document.addEventListener('pointerdown', dismissOutside, true)
    return () => {
      document.removeEventListener('keydown', dismissOnEscape)
      document.removeEventListener('pointerdown', dismissOutside, true)
    }
  }, [close, expanded, panel, props.inSplitPane])
  React.useEffect(() => {
    if (!expanded && restoreFocus.current) { restoreFocus.current = false; button.current?.focus() }
  }, [expanded])
  const wasStreaming = React.useRef(props.isStreaming)
  React.useEffect(() => {
    if (wasStreaming.current && !props.isStreaming) void client.refresh(true)
    wasStreaming.current = props.isStreaming
  }, [props.isStreaming, client])
  React.useEffect(() => subscribeChatInspectorOpen(conversationId, (target) => {
    setExpanded(previous => target === 'toggle' ? !previous : true)
  }), [conversationId])
  const perform = async (action: () => Promise<unknown>) => {
    setBusy(true); setActionError(null)
    try { await action() } catch (error) { setActionError(error instanceof Error ? error.message : 'Action failed.') } finally { setBusy(false) }
  }
  const openTarget = (target: string, kind: 'url' | 'file') => { void perform(() => Promise.resolve(props.onOpenTarget(target, kind))) }
  const openAttachment = (attachment: InspectorAttachment) => {
    if (attachment.kind === 'worktree') {
      void perform(() => client.openWorktree(attachment.key))
      return
    }
    openTarget(attachment.target, attachment.kind === 'file' ? 'file' : 'url')
  }
  const attachments = snapshot?.attachments.filter(attachment => attachment.kind !== 'pull_request') ?? []
  const workspace = snapshot?.workspace
  const branchLabel = workspace ? workspace.branch ?? 'Detached HEAD' : 'Summary'
  const stats = snapshot?.reviewStats
  const pullRequests = snapshot?.pullRequests ?? []
  const discoveredPullRequests = snapshot?.discoveredPullRequests ?? []
  const renderPullRequest = (pr: InspectorPullRequest) => {
    const status = pullRequestStatusLabel(pr)
    return <button
      key={pr.key}
      type="button"
      className="chat-inspector-row chat-inspector-pr-link"
      aria-label={`Open PR #${pr.number} in split pane. ${status}`}
      title={pr.title}
      onClick={() => openTarget(pr.url, 'url')}
    >
      <InspectorPrIcon pr={pr} />
      <span>PR #{pr.number}</span>
      <small title={status}>{status}</small>
      <ChevronRight size={12} aria-hidden="true" />
    </button>
  }
  const branchContent = <>
    {workspace ? (
      <svg width={16} height={16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.35} aria-hidden="true">
        <path d="M4 4.5v7M4 11.5c0-5 8-1.5 8-7" />
        <circle cx="4" cy="3" r="1.5" />
        <circle cx="4" cy="13" r="1.5" />
        <circle cx="12" cy="3" r="1.5" />
      </svg>
    ) : <Layers size={14} aria-hidden="true" />}
    <span>{branchLabel}</span>
    {stats && <small>
      <span data-diff="addition">+{stats.additions}</span>{' '}
      <span data-diff="deletion">−{stats.deletions}</span>
    </small>}
  </>
  const chatTitle = props.chatTitle?.trim() || 'New Chat'
  const folderName = workspacePath ? projectLabelForRootPath(workspacePath) : null
  const headerTitle = folderName ? `${folderName} / ${chatTitle}` : chatTitle

  return <>
    {!props.inSplitPane ? <header className="chat-inspector-header">
      <div className="chat-inspector-title" title={headerTitle}>
        {folderName ? <img src={projectFolderIconDataUri()} width={18} height={18} alt="" draggable={false} /> : null}
        <span className="chat-inspector-title-text">
          {folderName ? <>
            <span className="chat-inspector-title-folder">{folderName}</span>
            <span className="chat-inspector-title-slash">{' / '}</span>
          </> : null}
          <span className="chat-inspector-title-chat">{chatTitle}</span>
        </span>
      </div>
      <div className="chat-inspector-actions">
        <button
          ref={button}
          type="button"
          className="chat-inspector-toggle"
          aria-label="Chat details"
          aria-expanded={expanded}
          aria-controls={panelId}
          title="Summary"
          onClick={() => {
            if (expanded) {
              close(true)
            } else {
              setExpanded(true)
            }
          }}
        >
          {/* Codex desktop 26.1201.41126, Summary toolbar asset list-circle-light-16 in webview.asar. */}
          <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.8875 8.8125c1.4 0 2.525 1.1375 2.525 2.525 0 1.4-1.125 2.525-2.525 2.525-1.3875 0-2.525-1.125-2.525-2.525 0-1.3875 1.1375-2.525 2.525-2.525zM3.8875 9.8625c-0.8125 0-1.475 0.6625-1.475 1.475 0 0.825 0.6625 1.475 1.475 1.475 0.8125 0 1.475-0.65 1.475-1.475 0-0.8125-0.6625-1.475-1.475-1.475z" fillRule="evenodd" clipRule="evenodd" fill="currentColor" />
            <path d="M14 10.8125c0.2875 0 0.525 0.2375 0.525 0.525 0 0.3-0.2375 0.525-0.525 0.525h-5.3375c-0.2875 0-0.525-0.225-0.525-0.525 0-0.2875 0.2375-0.525 0.525-0.525h5.3375z" fill="currentColor" />
            <path d="M3.8875 2.1375c1.4 0 2.525 1.1375 2.525 2.525 0 1.4-1.125 2.525-2.525 2.525-1.3875 0-2.525-1.125-2.525-2.525 0-1.3875 1.1375-2.525 2.525-2.525zM3.8875 3.1875c-0.8125 0-1.475 0.6625-1.475 1.475 0 0.8125 0.6625 1.475 1.475 1.475 0.8125 0 1.475-0.6625 1.475-1.475 0-0.8125-0.6625-1.475-1.475-1.475z" fillRule="evenodd" clipRule="evenodd" fill="currentColor" />
            <path d="M14 4.1375c0.2875 0 0.525 0.2375 0.525 0.525 0 0.2875-0.2375 0.525-0.525 0.525h-5.3375c-0.2875 0-0.525-0.2375-0.525-0.525 0-0.2875 0.2375-0.525 0.525-0.525h5.3375z" fill="currentColor" />
          </svg>
        </button>
      </div>
    </header> : null}
    <aside ref={panel} className="chat-inspector" data-pane={props.inSplitPane === true} data-expanded={expanded} aria-label="Chat details">
    <div ref={panelBody} id={panelId} className="chat-inspector-body">
      {workspace && props.onOpenChanges ? (
        <button
          type="button"
          className="chat-inspector-heading"
          title={workspace.path}
          aria-label={`Review branch ${branchLabel}`}
          aria-description={stats ? `${stats.additions} lines added, ${stats.deletions} lines deleted` : undefined}
          onClick={() => props.onOpenChanges?.(workspace.path, { projectPath: workspace.path, mode: 'branch' })}
        >
          {branchContent}
        </button>
      ) : (
        <div className="chat-inspector-heading" title={workspace?.path}>{branchContent}</div>
      )}
      {actionError || error || snapshot?.error ? <p className="chat-inspector-notice" role="status">{actionError ?? error ?? snapshot?.error}</p> : null}
      {!snapshot && loading ? <p className="chat-inspector-notice">Loading chat details…</p> : null}
      <Collection title="Pull requests" size={pullRequests.length + discoveredPullRequests.length}>
        {discoveredPullRequests.map(pr => <div className="chat-inspector-row chat-inspector-row-with-actions chat-inspector-pr-suggestion" key={pr.key}>
          <InspectorPrIcon pr={pr} />
          <button type="button" className="chat-inspector-attachment-link" title={pullRequestStatusLabel(pr)} onClick={() => openTarget(pr.url, 'url')}>Existing pull request #{pr.number}</button>
          <button type="button" className="chat-inspector-attach-pr" aria-label={`Attach PR #${pr.number}`} disabled={busy} onClick={() => void perform(() => client.mutate({ action: 'attach', kind: 'pull_request', target: pr.url }))}>Attach</button>
        </div>)}
        {pullRequests.map(renderPullRequest)}
      </Collection>
      <Collection title="Subagents" size={agents.length}>
        {agents.map(agent => <button
          type="button"
          key={agent.threadId}
          className="chat-inspector-row"
          onClick={() => openSubagent(agent.threadId)}
        >
          <img className="chat-inspector-agent-favicon" src={getSubagentFaviconDataUri(agent.name)} width={16} height={16} alt="" draggable={false} />
          <span>{agent.name}</span>
          <small>{agent.status}</small>
          <ChevronRight size={12} aria-hidden="true" />
        </button>)}
      </Collection>
      {props.plan ? <Section title="Plan" icon={<ListChecks size={14} />} count={`${props.plan.completedCount}/${props.plan.steps.length}`}><ol className="chat-inspector-plan">{props.plan.steps.map(step => <li key={step.id} data-status={step.status}>{step.content}</li>)}</ol></Section> : null}
      {props.backgroundTasks ? <Section title="Background tasks" collection>{props.backgroundTasks}</Section> : null}
      {props.sources?.length ? <Section title="Sources" icon={<ExternalLink size={14} />} count={props.sources.length}>{props.sources.map(source => <button type="button" className="chat-inspector-row" key={source.sourceId} title={source.canonicalUrl} onClick={() => openTarget(source.canonicalUrl, 'url')}><span>{source.title || source.canonicalUrl}</span><ExternalLink size={12} /></button>)}</Section> : null}
      <Collection title="Attachments" size={attachments.length}>
        {attachments.map(attachment => <div className="chat-inspector-row chat-inspector-row-with-actions" key={`${attachment.kind}:${attachment.key}`}>
          <Paperclip size={14} aria-hidden="true" />
          <button type="button" className="chat-inspector-attachment-link" title={attachment.target} onClick={() => openAttachment(attachment)}>{attachment.label}</button>
          <button type="button" className="chat-inspector-detach" aria-label={`Detach ${attachment.label}`} title="Detach reference only" disabled={busy} onClick={() => void perform(() => client.mutate({ action: 'detach', kind: attachment.kind, key: attachment.key }))}><X size={12} /></button>
        </div>)}
      </Collection>
    </div>
    </aside>
  </>
}
