import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import { realpath } from 'node:fs/promises'
import { resolveGitHubCliRuntime } from '@main/features/worktrees/github-cli-auth'
import { parsePullRequestUrl, type InspectorDiffStats, type InspectorPullRequest, type InspectorReviewSelection, type InspectorWorkspace, type PullRequestIdentity } from '@shared/chat/inspector'

export async function readInspectorReviewStats(
  projectPath: string, conversationId: string, selection: InspectorReviewSelection,
): Promise<InspectorDiffStats | null> {
  const result = selection.mode === 'last-turn'
    ? await readTurnReview(selection.turnId)
    : await (await import('../project-git/project-git-background')).enumerateBranchDiffInBackground({
        projectPath, mode: selection.mode, baseBranch: selection.baseBranch, includeHunkStats: false,
      })
  if (!result?.success) return null
  return result.files.reduce<InspectorDiffStats>((total, file) => ({
    changedFiles: total.changedFiles + 1,
    additions: total.additions + file.additions,
    deletions: total.deletions + file.deletions,
  }), { changedFiles: 0, additions: 0, deletions: 0 })

  async function readTurnReview(turnId: string | null) {
    if (!turnId) return null
    const [{ getChatTurnService }, { enumerateTurnDiff }] = await Promise.all([
      import('./chat-turn-runtime'),
      import('../project-git/turn-diff'),
    ])
    const turns = await getChatTurnService()
    return enumerateTurnDiff(projectPath, conversationId, turnId, {
      getConversationIdForTurn: turnId => turns.getConversationIdForTurn(turnId),
      getFileChangesForTurn: (turnId, cwd) => turns.getFileChangesForTurn(turnId, cwd),
      getFileChangeSummariesForTurn: (turnId, cwd) => turns.getFileChangeSummariesForTurn(turnId, cwd),
    })
  }
}

const exec = promisify(execFile)
const options = { timeout: 15_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true }
export async function gitRead(cwd: string, args: string[]): Promise<string> {
  return (await exec('git', ['--no-optional-locks', ...args], { ...options, cwd })).stdout.trim()
}
export function repositoryIdentity(remote: string): string | null {
  const normalized = remote.replace(/^git@([^:]+):/, 'https://$1/').replace(/^ssh:\/\/git@/, 'https://')
  try {
    const url = new URL(normalized)
    const parts = url.pathname.replace(/\.git\/?$/, '').split('/').filter(Boolean)
    return parts.length === 2 ? `${url.hostname}/${parts.join('/')}`.toLowerCase() : null
  } catch { return null }
}
async function reviewWorktree(root: string, workDirectories: () => Promise<string[]>): Promise<string> {
  const records = (await gitRead(root, ['worktree', 'list', '--porcelain', '-z'])).split('\0\0')
  // Git lists the main checkout first. Detached comparison worktrees have no branch to review.
  const worktrees = records.map((record, index) => {
    const [header, ...fields] = record.split('\0')
    return { root: header.slice('worktree '.length), reviewable: index > 0
      && fields.some(field => field.startsWith('branch refs/heads/'))
      && !fields.some(field => field.startsWith('prunable')) }
  }).filter(tree => path.isAbsolute(tree.root)).sort((a, b) => b.root.length - a.root.length)
  if (!worktrees.some(tree => tree.reviewable)) return root
  for (const cwd of await workDirectories()) {
    if (!path.isAbsolute(cwd)) continue
    const directory = await realpath(cwd).catch(() => path.resolve(cwd))
    const tree = worktrees.find(tree => directory === tree.root || directory.startsWith(tree.root + path.sep))
    if (tree?.reviewable) return tree.root
  }
  return root
}

export async function readInspectorWorkspace(cwd: string | null, identityOnly = false, workDirectories?: () => Promise<string[]>): Promise<InspectorWorkspace | null> {
  if (!cwd) return null
  let root: string
  try { root = await gitRead(cwd, ['rev-parse', '--show-toplevel']) } catch { return null }
  if (workDirectories) root = await reviewWorktree(root, workDirectories)
  const [branch, headSha, gitDir, commonDir, origin, diff, status] = await Promise.all([
    gitRead(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => ''),
    gitRead(root, ['rev-parse', '--verify', 'HEAD']).catch(() => ''),
    gitRead(root, ['rev-parse', '--absolute-git-dir']),
    gitRead(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
    gitRead(root, ['remote', 'get-url', 'origin']).catch(() => ''),
    identityOnly ? '' : gitRead(root, ['diff', '--numstat', 'HEAD', '--']).catch(() => ''),
    identityOnly ? '' : gitRead(root, ['status', '--porcelain=v1', '-z']),
  ])
  let additions = 0; let deletions = 0
  for (const row of diff.split('\n')) { const [a, d] = row.split('\t'); additions += Number(a) || 0; deletions += Number(d) || 0 }
  const entries = status.split('\0').filter(Boolean)
  let changedFiles = 0
  for (let i = 0; i < entries.length; i++) { changedFiles++; if (/^[RC]|^.[RC]/.test(entries[i])) i++ }
  return { path: root, branch: branch || null, headSha: headSha || null, repository: repositoryIdentity(origin),
    isWorktree: path.resolve(gitDir) !== path.resolve(commonDir), ...(identityOnly ? {} : { changedFiles, additions, deletions }) }
}

export async function githubRead(host: string, args: string[]): Promise<string> {
  const runtime = await resolveGitHubCliRuntime()
  if (!runtime) throw new Error('Install GitHub CLI and connect GitHub to load PR status.')
  try {
    return (await exec(runtime.executablePath, ['api', '--hostname', host, ...args], {
      ...options, env: { ...runtime.env, GH_PROMPT_DISABLED: '1' },
    })).stdout
  } catch (error) {
    const stderr = error && typeof error === 'object' ? String(Reflect.get(error, 'stderr') ?? '') : ''
    if (/rate.limit|429|secondary rate/i.test(stderr)) throw new Error('GitHub rate limit reached. Retrying later.')
    if (/auth|login|401|403|token/i.test(stderr)) throw new Error('GitHub authentication or repository access is required.')
    throw new Error('PR status unavailable. Check your connection and repository access.')
  }
}

const PR_QUERY = `query($owner:String!,$repo:String!,$number:Int!) {
  repository(owner:$owner,name:$repo) { pullRequest(number:$number) {
    title url number state isDraft headRefName baseRefName headRefOid baseRefOid
    headRepository { nameWithOwner } mergeable mergeStateStatus reviewDecision
    mergeQueueEntry { state } additions deletions changedFiles
    commits(last:1) { nodes { commit { oid statusCheckRollup { contexts(first:100) {
      totalCount nodes { __typename ... on CheckRun { status conclusion } ... on StatusContext { state } }
    } } } } }
  } }
}`
type GitHubPr = {
  title: string; state: string; isDraft: boolean; headRefName: string; baseRefName: string; headRefOid: string; baseRefOid: string
  headRepository?: { nameWithOwner: string } | null; mergeable: string; mergeStateStatus: string; reviewDecision: string | null
  mergeQueueEntry?: unknown; additions: number; deletions: number; changedFiles: number
  commits?: { nodes: { commit: { oid: string; statusCheckRollup?: { contexts: { totalCount: number; nodes: { __typename: string; status?: string; conclusion?: string; state?: string }[] } } | null } }[] }
}
export function normalizeGitHubPullRequest(identity: PullRequestIdentity, raw: GitHubPr, now = Date.now()): InspectorPullRequest {
  const commit = raw.commits?.nodes[0]?.commit
  const contexts = commit?.statusCheckRollup?.contexts
  let checks: InspectorPullRequest['checks'] = 'none'
  if (commit?.oid !== raw.headRefOid || (contexts && contexts.totalCount > contexts.nodes.length)) checks = 'unknown'
  else if (contexts?.nodes.length) {
    const states = contexts.nodes.map(node => node.__typename === 'StatusContext' ? node.state : node.status !== 'COMPLETED' ? 'PENDING' : node.conclusion)
    checks = states.some(state => ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(state ?? '')) ? 'failed'
      : states.some(state => ['PENDING', 'EXPECTED', 'QUEUED', 'IN_PROGRESS', 'WAITING'].includes(state ?? '')) ? 'pending'
        : states.every(state => ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(state ?? '')) ? 'passed' : 'unknown'
  }
  return { ...identity, title: raw.title,
    state: raw.state === 'MERGED' ? 'merged' : raw.state === 'CLOSED' ? 'closed' : raw.isDraft ? 'draft' : 'open',
    checks, review: raw.reviewDecision === 'APPROVED' ? 'approved' : raw.reviewDecision === 'CHANGES_REQUESTED' ? 'changes-requested' : raw.reviewDecision === 'REVIEW_REQUIRED' ? 'required' : 'none',
    mergeability: raw.mergeable === 'MERGEABLE' ? 'mergeable' : raw.mergeable === 'CONFLICTING' ? 'conflicting' : 'unknown',
    mergeState: raw.mergeStateStatus, queued: !!raw.mergeQueueEntry, headSha: raw.headRefOid, baseSha: raw.baseRefOid,
    headBranch: raw.headRefName, baseBranch: raw.baseRefName,
    headRepository: raw.headRepository ? `${identity.host}/${raw.headRepository.nameWithOwner}`.toLowerCase() : null,
    additions: raw.additions, deletions: raw.deletions, changedFiles: raw.changedFiles, fetchedAt: now, stale: false }
}
export async function readInspectorPullRequest(identity: PullRequestIdentity): Promise<InspectorPullRequest> {
  const raw = JSON.parse(await githubRead(identity.host, ['graphql', '-f', `query=${PR_QUERY}`, '-f', `owner=${identity.owner}`, '-f', `repo=${identity.repo}`, '-F', `number=${identity.number}`]))
  const pr = raw.data?.repository?.pullRequest
  if (raw.errors?.length || !pr) throw new Error('PR not found or access denied.')
  return normalizeGitHubPullRequest(identity, pr)
}
export async function discoverBranchPullRequests(workspace: InspectorWorkspace): Promise<PullRequestIdentity[]> {
  if (!workspace.repository || !workspace.branch || /^(main|master|nightly|develop)$/.test(workspace.branch)) return []
  const [host, owner, repo] = workspace.repository.split('/')
  // Never infer a PR from base-branch ancestry. Match the exact head repository and branch.
  const response = JSON.parse(await githubRead(host, [`repos/${owner}/${repo}/pulls`, '-X', 'GET', '-f', `head=${owner}:${workspace.branch}`, '-f', 'state=all', '-F', 'per_page=20'])) as { html_url: string; head: { ref: string; repo?: { full_name: string } } }[]
  return response.filter(pr => pr.head.ref === workspace.branch && pr.head.repo?.full_name.toLowerCase() === `${owner}/${repo}`)
    .flatMap(pr => { const identity = parsePullRequestUrl(pr.html_url); return identity ? [identity] : [] })
}
