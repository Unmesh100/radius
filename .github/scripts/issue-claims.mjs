// Issue claims: `/assign` and `/unassign` comment commands, plus a scheduled
// sweep that releases stale claims. Runs from .github/workflows/issue-claims.yml.
//
//   node .github/scripts/issue-claims.mjs command   # handle one issue_comment event
//   node .github/scripts/issue-claims.mjs sweep     # warn on / release stale claims
//
// Env: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_PATH (command), DRY_RUN=1 (sweep).
// Comment bodies are only ever compared against fixed strings, never evaluated.

import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const DAY_MS = 24 * 60 * 60 * 1000

export const CONFIG = {
  maxActiveClaims: 2,
  // Contributors in .github/trusted-contributors.json (the `trusted` rung of the ladder in CONTRIBUTING.md).
  trustedMaxActiveClaims: 4,
  staleAfterDays: 14,
  graceAfterWarningDays: 3,
  coreTeam: ['mklikushin', 'QuentinRomeroLauro'],
  blockedLabels: ['needs-discussion', 'wontfix', 'invalid', 'duplicate'],
  botLogin: 'github-actions[bot]',
}

export const TRUSTED_CONTRIBUTORS = JSON.parse(
  readFileSync(new URL('../trusted-contributors.json', import.meta.url), 'utf8'),
).authors

export function isTrustedContributor(login, trusted = TRUSTED_CONTRIBUTORS) {
  return trusted.some((t) => sameLogin(t, login))
}

const claimLimit = (isTrusted, config) => (isTrusted ? config.trustedMaxActiveClaims : config.maxActiveClaims)

const MAINTAINER_PERMISSIONS = new Set(['admin', 'maintain', 'write'])
const WARNING_MARKER = (login) => `<!-- issue-claims:stale-warning:${login.toLowerCase()} -->`

// ---------------------------------------------------------------------------
// Pure decision logic (covered by issue-claims.test.mjs)
// ---------------------------------------------------------------------------

/** Returns 'assign' | 'unassign' | null. The command must be the first word of the comment. */
export function parseCommand(body) {
  const firstWord = String(body ?? '').trim().split(/\s+/, 1)[0]?.toLowerCase()
  if (firstWord === '/assign') return 'assign'
  if (firstWord === '/unassign') return 'unassign'
  return null
}

function sameLogin(a, b) {
  return String(a).toLowerCase() === String(b).toLowerCase()
}

// This label is stricter than the ordinary write-access override.
function reservedForCoreTeam(labels, login) {
  return labels.some((label) => label.toLowerCase() === 'maintainer-only') &&
    !CONFIG.coreTeam.some((member) => sameLogin(member, login))
}

function reservedReply(login) {
  return `@${login} this issue is \`maintainer-only\` and reserved for the Radius core team. Please choose a different issue.`
}

/**
 * @param {object} input
 * @param {{state: string, labels: string[], assignees: string[]}} input.issue
 * @param {string} input.commenter
 * @param {boolean} input.isMaintainer
 * @param {number[]} input.activeClaims open issues (other than this one) assigned to the commenter
 */
export function decideAssign({ issue, commenter, isMaintainer, isTrusted = false, activeClaims, config = CONFIG }) {
  if (issue.state !== 'open') {
    return { action: 'reply', message: `@${commenter} this issue is closed, so it can't be claimed.` }
  }
  if (reservedForCoreTeam(issue.labels, commenter)) {
    return { action: 'reply', message: reservedReply(commenter) }
  }
  if (issue.assignees.some((a) => sameLogin(a, commenter))) {
    return { action: 'reply', message: `@${commenter} this issue is already assigned to you.` }
  }
  if (issue.assignees.length > 0) {
    const holders = issue.assignees.map((a) => `@${a}`).join(', ')
    return {
      action: 'reply',
      message: `@${commenter} this issue is already claimed by ${holders}. Claims with no linked pull request are released automatically after ${config.staleAfterDays} days, or browse other open issues in the meantime.`,
    }
  }
  const blocked = issue.labels.filter((l) => config.blockedLabels.includes(l.toLowerCase()))
  if (blocked.length > 0 && !isMaintainer) {
    return {
      action: 'reply',
      message: `@${commenter} this issue is labeled \`${blocked[0]}\`, so it isn't open for claims yet. Please discuss the approach on the thread first.`,
    }
  }
  if (!isMaintainer && activeClaims.length >= claimLimit(isTrusted, config)) {
    const list = activeClaims.map((n) => `#${n}`).join(', ')
    return {
      action: 'reply',
      message: `@${commenter} you already have ${activeClaims.length} open claimed issues (${list}). Finish or \`/unassign\` one of them before claiming another.`,
    }
  }
  return {
    action: 'assign',
    message: `Assigned to @${commenter}. Thanks for picking this up! Put \`Fixes #ISSUE\` in your pull request description so the claim stays active; claims with no linked pull request are released after ${config.staleAfterDays} days. Comment \`/unassign\` if you can't continue.`,
  }
}

export function decideUnassign({ issue, commenter }) {
  if (!issue.assignees.some((a) => sameLogin(a, commenter))) {
    return { action: 'reply', message: `@${commenter} this issue isn't assigned to you, so there is nothing to release.` }
  }
  return { action: 'unassign', message: `@${commenter} released this issue. Thanks for letting us know!` }
}

/**
 * Decide what the sweep should do for one assignee of one open issue.
 *
 * @param {object} input
 * @param {string} input.assignee
 * @param {object[]} input.timeline issue timeline events (GitHub REST shape)
 * @param {number} input.now epoch ms
 * @returns {{action: 'none'|'warn'|'release', reason: string}}
 */
export function decideStale({ assignee, timeline, now, config = CONFIG }) {
  const time = (e) => Date.parse(e.created_at ?? e.submitted_at ?? 0)
  const by = (e) => e.actor?.login ?? e.user?.login ?? ''

  const assignment = timeline
    .filter((e) => e.event === 'assigned' && sameLogin(e.assignee?.login ?? '', assignee))
    .reduce((latest, e) => (!latest || time(e) >= time(latest) ? e : latest), null)
  if (!assignment) return { action: 'none', reason: 'no assignment event found' }
  // Only claims made through `/assign` expire; manual assignments by maintainers are left alone.
  if (!sameLogin(by(assignment), config.botLogin)) return { action: 'none', reason: 'assigned manually' }
  const assignedAt = time(assignment)

  // `source.issue` carries the PR's current state, so a PR that was later closed stops counting.
  // (`connected` events are ignored: they record a link at a point in time, not whether it still exists.)
  const hasOpenPr = timeline.some((e) => {
    const src = e.event === 'cross-referenced' ? e.source?.issue : null
    return Boolean(src?.pull_request) && src.state === 'open' && sameLogin(src.user?.login ?? '', assignee)
  })
  if (hasOpenPr) return { action: 'none', reason: 'linked open pull request' }

  const assigneeComments = timeline.filter((e) => e.event === 'commented' && sameLogin(by(e), assignee))
  const lastActivity = assigneeComments.reduce((max, e) => Math.max(max, time(e)), assignedAt)

  const warnings = timeline.filter(
    (e) =>
      e.event === 'commented' &&
      sameLogin(by(e), config.botLogin) &&
      String(e.body ?? '').includes(WARNING_MARKER(assignee)) &&
      time(e) > lastActivity,
  )
  if (warnings.length > 0) {
    const warnedAt = Math.max(...warnings.map(time))
    if (now - warnedAt >= config.graceAfterWarningDays * DAY_MS) {
      return { action: 'release', reason: `no activity ${config.graceAfterWarningDays} days after warning` }
    }
    return { action: 'none', reason: 'warned, grace period running' }
  }
  if (now - lastActivity >= config.staleAfterDays * DAY_MS) {
    return { action: 'warn', reason: `no linked pull request or activity for ${config.staleAfterDays} days` }
  }
  return { action: 'none', reason: 'claim is fresh' }
}

/**
 * Commands on different issues (or two people on one issue) can run in parallel, so the
 * pre-check can pass twice. After assigning, re-read state and decide whether this claim survives.
 *
 * @param {object} input
 * @param {string} input.commenter
 * @param {string[]} input.labels labels after assignment
 * @param {string[]} input.assignees current assignees of the issue, after our assignment
 * @param {object[]} input.assignedEvents `assigned` timeline events of the issue
 * @param {number} input.activeClaimCount open issues assigned to the commenter, including this one
 * @param {boolean} input.isMaintainer
 * @returns {{keep: boolean, message?: string}}
 */
export function resolveClaimRace({ commenter, labels = [], assignees, assignedEvents, activeClaimCount, isMaintainer, isTrusted = false, config = CONFIG }) {
  if (reservedForCoreTeam(labels, commenter)) {
    return { keep: false, message: reservedReply(commenter) }
  }
  const others = assignees.filter((a) => !sameLogin(a, commenter))
  if (others.length > 0) {
    // Rank by each assignee's *current* assignment (their latest `assigned` event), so an older,
    // since-released claim never outranks a live one. Every racing job computes the same order,
    // and each loser removes itself. An assignee whose event isn't visible yet counts as earlier
    // (we yield rather than risk two claimants).
    const currentAssignedAt = (login) =>
      Math.max(
        -Infinity,
        ...assignedEvents
          .filter((e) => sameLogin(e.assignee?.login ?? '', login))
          .map((e) => Date.parse(e.created_at)),
      )
    const mine = currentAssignedAt(commenter)
    // Ties (same second) go to the alphabetically first login so exactly one claimant survives.
    const earlier = others.filter((o) => {
      const theirs = currentAssignedAt(o)
      return theirs < mine || (theirs === mine && o.toLowerCase() < commenter.toLowerCase())
    })
    if (earlier.length > 0) {
      return { keep: false, message: `@${commenter} ${earlier.map((o) => `@${o}`).join(', ')} claimed this issue moments before you, so it stays with them.` }
    }
  }
  if (!isMaintainer && activeClaimCount > claimLimit(isTrusted, config)) {
    return {
      keep: false,
      message: `@${commenter} you already have ${claimLimit(isTrusted, config)} open claimed issues, so this claim was undone. Finish or \`/unassign\` one of them before claiming another.`,
    }
  }
  return { keep: true }
}

/**
 * Issue status (GitHub's native planning status) to set when a claim lands. Only issues that
 * haven't started yet move; one already "In review" or further along is left where it is.
 *
 * @param {string|null|undefined} currentCategory category key of the issue's status (REST `status.category`)
 * @param {{id: string, name: string, category: string}[]} statuses the repo's planning statuses, in order
 */
export function claimStatusTarget(currentCategory, statuses) {
  if (currentCategory && !['backlog', 'planned'].includes(currentCategory)) return null
  return inProgressStatus(statuses)
}

/**
 * Status to set when the last assignee is released: back to the first planned status ("Todo"),
 * but only if the claim's own "In progress" is still showing.
 */
export function releaseStatusTarget(currentStatusId, remainingAssignees, statuses) {
  if (remainingAssignees > 0) return null
  const inProgress = inProgressStatus(statuses)
  if (!inProgress || currentStatusId !== inProgress.id) return null
  return statuses.find((s) => s.category === 'planned') ?? null
}

function inProgressStatus(statuses) {
  const started = statuses.filter((s) => s.category === 'started')
  return started.find((s) => s.name.toLowerCase() === 'in progress') ?? started[0] ?? null
}

export function warningMessage(assignee, config = CONFIG) {
  return `${WARNING_MARKER(assignee)}
@${assignee} it's been ${config.staleAfterDays} days since you claimed this issue and there's no linked pull request yet. Are you still working on it? Reply here (or open a PR with \`Fixes #ISSUE\` in the description) to keep the claim; otherwise it will be released in ${config.graceAfterWarningDays} days so someone else can pick it up.`
}

export function releaseMessage(assignee) {
  return `@${assignee} this claim was released because there was no linked pull request or reply after the reminder. You're welcome to \`/assign\` again if you pick it back up.`
}

// ---------------------------------------------------------------------------
// GitHub REST plumbing
// ---------------------------------------------------------------------------

function client() {
  const token = process.env.GITHUB_TOKEN
  const repo = process.env.GITHUB_REPOSITORY
  if (!token || !repo) throw new Error('GITHUB_TOKEN and GITHUB_REPOSITORY are required')

  async function request(method, path, body) {
    const url = path.startsWith('https://') ? path : `https://api.github.com${path}`
    const res = await fetch(url, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!res.ok && res.status !== 404) {
      throw new Error(`${method} ${path} -> ${res.status}: ${await res.text()}`)
    }
    return { status: res.status, link: res.headers.get('link'), data: res.status === 204 ? null : await res.json() }
  }

  async function paginate(path) {
    const out = []
    let next = `${path}${path.includes('?') ? '&' : '?'}per_page=100`
    while (next) {
      const { data, link } = await request('GET', next)
      out.push(...(data ?? []))
      next = link?.match(/<([^>]+)>;\s*rel="next"/)?.[1] ?? null
    }
    return out
  }

  async function graphql(query, variables) {
    const { data } = await request('POST', '/graphql', { query, variables })
    if (!data || data.errors?.length) throw new Error(`GraphQL: ${JSON.stringify(data?.errors ?? data)}`)
    return data.data
  }

  return { repo, request, paginate, graphql }
}

// Status updates are best-effort: a failure is logged, never allowed to undo or block a claim.
async function listPlanningStatuses(gh) {
  const [owner, name] = gh.repo.split('/')
  const data = await gh.graphql(
    `query($owner: String!, $name: String!) {
      repository(owner: $owner, name: $name) { planningStatuses(first: 50) { nodes { id name category { key } } } }
    }`,
    { owner, name },
  )
  return (data.repository?.planningStatuses?.nodes ?? []).map((s) => ({ id: s.id, name: s.name, category: s.category.key }))
}

async function readIssueStatusId(gh, issueNodeId) {
  const data = await gh.graphql(`query($id: ID!) { node(id: $id) { ... on Issue { status { id } } } }`, { id: issueNodeId })
  return data.node?.status?.id ?? null
}

async function setIssueStatus(gh, number, issueNodeId, decide) {
  try {
    const target = await decide(await listPlanningStatuses(gh))
    if (!target) return
    await gh.graphql(
      `mutation($issueId: ID!, $statusId: ID!) { setIssueStatus(input: { issueId: $issueId, statusId: $statusId }) { issue { id } } }`,
      { issueId: issueNodeId, statusId: target.id },
    )
    console.log(`#${number}: status -> ${target.name}`)
  } catch (err) {
    console.warn(`#${number}: could not update status: ${err.message}`)
  }
}

async function unassignAndResetStatus(gh, number, login) {
  const { data } = await gh.request('DELETE', `/repos/${gh.repo}/issues/${number}/assignees`, { assignees: [login] })
  const remaining = data?.assignees?.length ?? 0
  const nodeId = data?.node_id
  if (!nodeId) return
  await setIssueStatus(gh, number, nodeId, async (statuses) =>
    releaseStatusTarget(await readIssueStatusId(gh, nodeId), remaining, statuses),
  )
}

// Author association (MEMBER, COLLABORATOR) doesn't imply write access, so always ask for the
// actual repository permission. Any lookup failure falls back to the contributor rules.
async function isMaintainer(gh, login) {
  try {
    const { status, data } = await gh.request('GET', `/repos/${gh.repo}/collaborators/${encodeURIComponent(login)}/permission`)
    return status === 200 && MAINTAINER_PERMISSIONS.has(data?.permission)
  } catch {
    return false
  }
}

async function comment(gh, number, body) {
  await gh.request('POST', `/repos/${gh.repo}/issues/${number}/comments`, { body })
}

function labelNames(issue) {
  return issue.labels.map((label) => typeof label === 'string' ? label : label.name)
}

// Direct GitHub assignments bypass /assign. Re-read before acting on an event
// so removing the label before this job runs leaves community assignments alone.
export async function enforceCoreAssignments(gh, number) {
  const path = `/repos/${gh.repo}/issues/${number}`
  const { status, data: issue } = await gh.request('GET', path)
  if (status === 404 || issue.pull_request) return
  const labels = labelNames(issue)
  const assignees = issue.assignees.map((a) => a.login).filter((login) => reservedForCoreTeam(labels, login))
  if (assignees.length) {
    await gh.request('DELETE', `${path}/assignees`, { assignees })
  }
}

async function runCommand() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
  const ghIssue = event.issue
  if (process.env.GITHUB_EVENT_NAME === 'issues' && ghIssue && !ghIssue.pull_request) {
    return enforceCoreAssignments(client(), ghIssue.number)
  }
  const commenter = event.comment?.user?.login
  if (!ghIssue || ghIssue.pull_request || !commenter || event.comment.user.type === 'Bot') return

  const command = parseCommand(event.comment.body)
  if (!command) return

  const gh = client()
  const number = ghIssue.number
  // Re-read the issue: the event payload can be stale if two claims race.
  const { data: fresh } = await gh.request('GET', `/repos/${gh.repo}/issues/${number}`)
  const issue = {
    state: fresh.state,
    labels: labelNames(fresh),
    assignees: fresh.assignees.map((a) => a.login),
  }

  if (command === 'unassign') {
    const decision = decideUnassign({ issue, commenter })
    if (decision.action === 'unassign') {
      await unassignAndResetStatus(gh, number, commenter)
    }
    await comment(gh, number, decision.message)
    return
  }

  const maintainer = await isMaintainer(gh, commenter)
  const listClaims = async () =>
    (await gh.paginate(`/repos/${gh.repo}/issues?state=open&assignee=${encodeURIComponent(commenter)}`))
      .filter((i) => !i.pull_request)
      .map((i) => i.number)
  const activeClaims = (await listClaims()).filter((n) => n !== number)

  const trusted = isTrustedContributor(commenter)
  const decision = decideAssign({ issue, commenter, isMaintainer: maintainer, isTrusted: trusted, activeClaims })
  if (decision.action === 'assign') {
    const { data } = await gh.request('POST', `/repos/${gh.repo}/issues/${number}/assignees`, { assignees: [commenter] })
    // GitHub silently skips users it can't assign; confirm before announcing.
    if (!data?.assignees?.some((a) => sameLogin(a.login, commenter))) {
      await comment(gh, number, `@${commenter} GitHub wouldn't let the bot assign you here. A maintainer will assign you manually.`)
      return
    }
    const { data: after } = await gh.request('GET', `/repos/${gh.repo}/issues/${number}`)
    const assignees = after.assignees.map((a) => a.login)
    // The timeline can lag the assignees list briefly; wait until every assignee's event shows up.
    let assignedEvents = []
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 3000))
      const timeline = await gh.paginate(`/repos/${gh.repo}/issues/${number}/timeline`)
      assignedEvents = timeline.filter((e) => e.event === 'assigned')
      if (assignees.every((a) => assignedEvents.some((e) => sameLogin(e.assignee?.login ?? '', a)))) break
    }
    const race = resolveClaimRace({
      commenter,
      labels: labelNames(after),
      assignees,
      assignedEvents,
      activeClaimCount: (await listClaims()).length,
      isMaintainer: maintainer,
      isTrusted: trusted,
    })
    if (!race.keep) {
      await gh.request('DELETE', `/repos/${gh.repo}/issues/${number}/assignees`, { assignees: [commenter] })
      await comment(gh, number, race.message)
      return
    }
    await setIssueStatus(gh, number, after.node_id, (statuses) => claimStatusTarget(after.status?.category, statuses))
  }
  await comment(gh, number, decision.message.replace('#ISSUE', `#${number}`))
}

async function runSweep() {
  const gh = client()
  const dryRun = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true'
  const now = Date.now()
  const issues = (await gh.paginate(`/repos/${gh.repo}/issues?state=open&assignee=*`)).filter((i) => !i.pull_request)

  for (const issue of issues) {
    const timeline = await gh.paginate(`/repos/${gh.repo}/issues/${issue.number}/timeline`)
    for (const { login } of issue.assignees) {
      const decision = decideStale({ assignee: login, timeline, now })
      console.log(`#${issue.number} @${login}: ${decision.action} (${decision.reason})`)
      if (dryRun || decision.action === 'none') continue

      if (decision.action === 'warn') {
        await comment(gh, issue.number, warningMessage(login).replace('#ISSUE', `#${issue.number}`))
      } else if (decision.action === 'release') {
        await unassignAndResetStatus(gh, issue.number, login)
        await comment(gh, issue.number, releaseMessage(login))
      }
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const mode = process.argv[2]
  const run = mode === 'command' ? runCommand : mode === 'sweep' ? runSweep : null
  if (!run) {
    console.error('usage: issue-claims.mjs command|sweep')
    process.exit(2)
  }
  run().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
