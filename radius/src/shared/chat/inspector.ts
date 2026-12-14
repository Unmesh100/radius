import type { ProjectGitDiffMode } from '@shared/project-git/contracts'

/** Durable task context, not composer attachments or browser-tab authority. */
export const CHAT_INSPECTOR_CHANNEL = 'browser-shell:chat.inspector'
export type PullRequestState = 'open' | 'draft' | 'merged' | 'closed'
export type PullRequestIndicator = PullRequestState | 'pending' | 'failed' | 'blocked' | 'ready' | 'queued' | 'unknown'
export type InspectorAttachmentKind = 'pull_request' | 'worktree' | 'file' | 'link'
export interface InspectorAttachment {
  kind: InspectorAttachmentKind
  key: string
  label: string
  target: string
  createdAt: number
}
export interface PullRequestIdentity {
  host: string
  owner: string
  repo: string
  number: number
  key: string
  url: string
}
export interface InspectorPullRequest extends PullRequestIdentity {
  title: string
  state: PullRequestState
  checks: 'none' | 'pending' | 'passed' | 'failed' | 'unknown'
  review: 'approved' | 'required' | 'changes-requested' | 'none'
  mergeability: 'mergeable' | 'conflicting' | 'unknown'
  mergeState: string
  queued: boolean
  headSha: string
  baseSha: string
  headBranch: string
  baseBranch: string
  headRepository: string | null
  additions: number
  deletions: number
  changedFiles: number
  fetchedAt: number
  stale: boolean
  error?: string
}
export interface InspectorWorkspace {
  path: string
  branch: string | null
  headSha: string | null
  repository: string | null
  isWorktree: boolean
  changedFiles?: number
  additions?: number
  deletions?: number
}
export type InspectorReviewSelection =
  | { mode: ProjectGitDiffMode; baseBranch?: string | null }
  | { mode: 'last-turn'; turnId: string | null }

export type InspectorDiffStats = Required<Pick<InspectorWorkspace, 'changedFiles' | 'additions' | 'deletions'>>

export interface InspectorFileReview {
  projectPath: string
  path: string
  turnId: string
  label: string
  additions: number
  deletions: number
}
export interface InspectorChangeSelection {
  folders: string[]
  files: string[]
  reviewPath?: string
  knownRevision?: string
}
export interface InspectorChangesPage {
  changedFolders?: InspectorChangedFolder[]
  fileReviews?: InspectorFileReview[]
  changesRevision?: string
}
export interface InspectorChangedFile {
  reviewCount: number
  outputOnly?: boolean
  path: string
  additions: number
  deletions: number
  reviews: InspectorFileReview[]
}
export interface InspectorChangedFolder {
  additions: number
  deletions: number
  outputOnly: boolean
  path: string
  isGit: boolean
  files: InspectorChangedFile[]
}

export interface ChatInspectorSnapshot extends InspectorChangesPage {
  conversationId: string
  workspace: InspectorWorkspace | null
  attachments: InspectorAttachment[]
  pullRequests: InspectorPullRequest[]
  discoveredPullRequests?: InspectorPullRequest[]
  reviewStats?: InspectorDiffStats | null
  primaryPullRequestKey: string | null
  updatedAt: number
  error?: string
}
export type ChatInspectorRequest = {
  conversationId: string
  workspacePath?: string | null
  identityOnly?: boolean
  review?: InspectorReviewSelection
} & (
  | { action: 'changes'; selection: InspectorChangeSelection }
  | { action: 'get'; refresh?: boolean }
  | { action: 'attach'; kind: InspectorAttachmentKind; target: string; label?: string }
  | { action: 'detach'; kind: InspectorAttachmentKind; key: string }
  | { action: 'primary'; key: string | null }
  | { action: 'open-worktree'; key: string }
)
export type ChatInspectorApi = (request: ChatInspectorRequest) => Promise<ChatInspectorSnapshot>
export interface ChatTabIndicators {
  worktree: boolean
  pullRequest: PullRequestIndicator | null
  pullRequestState?: PullRequestState
  pullRequestCount: number
  tooltip: string
}

export function parsePullRequestUrl(value: string): PullRequestIdentity | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
    const match = /^\/([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d*)(?:\/.*)?$/.exec(url.pathname)
    if (!match || !Number.isSafeInteger(Number(match[3])) || !url.hostname.includes('.')) return null
    const host = url.hostname.toLowerCase()
    const owner = match[1].toLowerCase()
    const repo = match[2].toLowerCase()
    const number = Number(match[3])
    return { host, owner, repo, number, key: `${host}/${owner}/${repo}#${number}`, url: `https://${host}/${owner}/${repo}/pull/${number}` }
  } catch { return null }
}

export function pullRequestIndicator(pr: InspectorPullRequest): PullRequestIndicator {
  if (pr.stale) return 'unknown'
  if (pr.state !== 'open') return pr.state
  if (pr.queued) return 'queued'
  if (pr.mergeability === 'conflicting' || pr.checks === 'failed') return 'failed'
  if (pr.checks === 'pending') return 'pending'
  if (pr.review === 'changes-requested' || pr.review === 'required' || ['BLOCKED', 'BEHIND'].includes(pr.mergeState)) return 'blocked'
  if (pr.mergeability === 'unknown' || pr.checks === 'unknown' || !pr.headSha || !pr.baseSha) return 'unknown'
  return pr.mergeability === 'mergeable' && pr.mergeState === 'CLEAN' ? 'ready' : 'blocked'
}

export function pullRequestStatusLabel(pr: InspectorPullRequest): string {
  if (pr.stale) return 'Status unavailable · last known data'
  if (pr.state === 'merged') return 'Merged'
  if (pr.state === 'closed') return 'Closed without merging'
  if (pr.state === 'draft') return 'Draft'
  if (pr.queued) return 'In merge queue'
  if (pr.mergeability === 'conflicting') return 'Merge conflicts'
  if (pr.checks === 'failed') return 'Checks failed'
  if (pr.checks === 'pending') return 'Checks running'
  if (pr.review === 'changes-requested') return 'Changes requested'
  if (pr.review === 'required') return 'Review required'
  if (pr.mergeState === 'BEHIND') return 'Branch is behind base'
  const indicator = pullRequestIndicator(pr)
  return indicator === 'ready' ? 'Ready to merge' : indicator === 'unknown' ? 'Merge status pending' : 'Merge requirements not met'
}

/** Never pick a reference PR over the actual branch, or guess among unrelated PRs. */
export function selectPrimaryPullRequest(prs: InspectorPullRequest[], workspace: InspectorWorkspace | null, explicit: string | null): string | null {
  if (explicit && prs.some(pr => pr.key === explicit)) return explicit
  const matches = prs.filter(pr => workspace?.repository && pr.headRepository === workspace.repository && pr.headBranch === workspace.branch)
  const open = matches.filter(pr => pr.state === 'open' || pr.state === 'draft')
  if (open.length === 1) return open[0].key
  if (matches.length === 1) return matches[0].key
  return prs.length === 1 ? prs[0].key : null
}

export function chatTabIndicators(snapshot: ChatInspectorSnapshot): ChatTabIndicators {
  const prs = [...snapshot.pullRequests, ...(snapshot.discoveredPullRequests ?? [])]
  const primaryKey = selectPrimaryPullRequest(prs, snapshot.workspace, snapshot.primaryPullRequestKey)
  const pr = prs.find(pr => pr.key === primaryKey)
  return {
    worktree: snapshot.workspace?.isWorktree ?? false,
    pullRequest: pr ? pullRequestIndicator(pr) : prs.length ? 'unknown' : null,
    ...(pr ? { pullRequestState: pr.state } : {}),
    pullRequestCount: prs.length,
    tooltip: [snapshot.workspace?.isWorktree ? `Worktree · ${snapshot.workspace.branch ?? 'Detached HEAD'}` : null,
      pr ? `#${pr.number} ${pr.title}\n${pullRequestStatusLabel(pr)}` : prs.length ? `${prs.length} pull requests` : null,
      snapshot.error].filter(Boolean).join('\n'),
  }
}
