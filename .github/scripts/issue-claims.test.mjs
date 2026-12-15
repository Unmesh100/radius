import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CONFIG,
  claimStatusTarget,
  decideAssign,
  decideStale,
  decideUnassign,
  enforceCoreAssignments,
  isTrustedContributor,
  parseCommand,
  releaseStatusTarget,
  resolveClaimRace,
  warningMessage,
} from './issue-claims.mjs'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-31T00:00:00Z')
const ago = (days) => new Date(NOW - days * DAY).toISOString()
const BOT = { login: 'github-actions[bot]' }

const openIssue = (overrides = {}) => ({ state: 'open', labels: [], assignees: [], ...overrides })

test('parseCommand only accepts the command as the first word', () => {
  assert.equal(parseCommand('/assign'), 'assign')
  assert.equal(parseCommand('  /ASSIGN\nI have an idea'), 'assign')
  assert.equal(parseCommand('/unassign'), 'unassign')
  assert.equal(parseCommand('/assigned'), null)
  assert.equal(parseCommand('please /assign me'), null)
  assert.equal(parseCommand(''), null)
  assert.equal(parseCommand(undefined), null)
})

test('decideAssign assigns an unclaimed open issue', () => {
  const d = decideAssign({ issue: openIssue(), commenter: 'alice', isMaintainer: false, activeClaims: [] })
  assert.equal(d.action, 'assign')
  assert.match(d.message, /@alice/)
})

test('decideAssign refuses closed, taken, and own issues', () => {
  const base = { commenter: 'alice', isMaintainer: false, activeClaims: [] }
  assert.equal(decideAssign({ ...base, issue: openIssue({ state: 'closed' }) }).action, 'reply')
  const taken = decideAssign({ ...base, issue: openIssue({ assignees: ['bob'] }) })
  assert.equal(taken.action, 'reply')
  assert.match(taken.message, /@bob/)
  assert.match(decideAssign({ ...base, issue: openIssue({ assignees: ['Alice'] }) }).message, /already assigned to you/)
})

test('decideAssign respects blocked labels except for maintainers', () => {
  const issue = openIssue({ labels: ['Needs-Discussion'] })
  assert.equal(decideAssign({ issue, commenter: 'alice', isMaintainer: false, activeClaims: [] }).action, 'reply')
  assert.equal(decideAssign({ issue, commenter: 'alice', isMaintainer: true, activeClaims: [] }).action, 'assign')
})

test('maintainer-only restricts claims to the two code owners even for other writers', () => {
  const issue = openIssue({ labels: ['bug', 'Maintainer-Only'] })
  const claim = (commenter, isMaintainer) => decideAssign({ issue, commenter, isMaintainer, activeClaims: [] })
  for (const login of ['mklikushin', 'QUENTINROMEROLAURO']) {
    assert.equal(claim(login, true).action, 'assign')
  }
  for (const isMaintainer of [false, true]) {
    const rejected = claim('alice', isMaintainer)
    assert.equal(rejected.action, 'reply')
    assert.match(rejected.message, /maintainer-only/)
  }
  issue.assignees = ['mklikushin']
  assert.equal(claim('QuentinRomeroLauro', true).action, 'reply')
  assert.equal(decideUnassign({ issue, commenter: 'mklikushin' }).action, 'unassign')
})

test('a maintainer-only label added during a claim is checked again after assignment', () => {
  const result = resolveClaimRace({
    commenter: 'alice', labels: ['maintainer-only'], assignees: ['alice'],
    assignedEvents: [], activeClaimCount: 1, isMaintainer: true,
  })
  assert.equal(result.keep, false)
  assert.match(result.message, /maintainer-only/)
})

test('direct assignment enforcement only removes non-core assignees while the label is present', async () => {
  const writes = []
  const issue = { labels: [{ name: 'Maintainer-Only' }], assignees: [
    { login: 'Mklikushin' }, { login: 'alice' }, { login: 'QuentinRomeroLauro' },
  ] }
  const gh = {
    repo: 'org/repo',
    request: async (method, path, body) => {
      if (method === 'GET') return { status: 200, data: issue }
      writes.push({ method, path, body })
    },
  }
  await enforceCoreAssignments(gh, 7)
  issue.labels = ['help wanted']
  await enforceCoreAssignments(gh, 8)
  issue.labels = ['maintainer-only']
  issue.assignees = [{ login: 'QuentinRomeroLauro' }]
  await enforceCoreAssignments(gh, 9)
  assert.deepEqual(writes, [{ method: 'DELETE', path: '/repos/org/repo/issues/7/assignees', body: { assignees: ['alice'] } }])
})

test('decideAssign caps active claims for contributors only', () => {
  const claims = Array.from({ length: CONFIG.maxActiveClaims }, (_, i) => i + 10)
  const capped = decideAssign({ issue: openIssue(), commenter: 'alice', isMaintainer: false, activeClaims: claims })
  assert.equal(capped.action, 'reply')
  assert.match(capped.message, /#10/)
  assert.equal(decideAssign({ issue: openIssue(), commenter: 'alice', isMaintainer: true, activeClaims: claims }).action, 'assign')
})

test('decideUnassign only releases your own claim', () => {
  assert.equal(decideUnassign({ issue: openIssue({ assignees: ['alice'] }), commenter: 'ALICE' }).action, 'unassign')
  assert.equal(decideUnassign({ issue: openIssue({ assignees: ['bob'] }), commenter: 'alice' }).action, 'reply')
})

const assigned = (days, actor = BOT, login = 'alice') => ({ event: 'assigned', actor, assignee: { login }, created_at: ago(days) })
const commented = (days, login, body = 'hi') => ({ event: 'commented', actor: { login }, user: { login }, body, created_at: ago(days) })
const stale = (timeline) => decideStale({ assignee: 'alice', timeline, now: NOW }).action

test('decideStale leaves fresh and manual claims alone', () => {
  assert.equal(stale([assigned(3)]), 'none')
  assert.equal(stale([assigned(40, { login: 'maintainer' })]), 'none')
  assert.equal(stale([]), 'none')
})

test('decideStale warns after the stale window with no PR', () => {
  assert.equal(stale([assigned(CONFIG.staleAfterDays)]), 'warn')
})

test('decideStale keeps claims with an open PR by the assignee', () => {
  const pr = (state, login) => ({
    event: 'cross-referenced',
    created_at: ago(10),
    source: { issue: { pull_request: {}, state, user: { login } } },
  })
  assert.equal(stale([assigned(30), pr('open', 'alice')]), 'none')
  assert.equal(stale([assigned(30), pr('closed', 'alice')]), 'warn')
  assert.equal(stale([assigned(30), pr('open', 'bob')]), 'warn')
})

test('decideStale treats an assignee comment as activity', () => {
  assert.equal(stale([assigned(30), commented(5, 'alice')]), 'none')
  assert.equal(stale([assigned(30), commented(5, 'bob')]), 'warn')
})

test('decideStale releases only after the grace period following a warning', () => {
  const warn = (days) => commented(days, 'github-actions[bot]', warningMessage('alice'))
  assert.equal(stale([assigned(20), warn(1)]), 'none')
  assert.equal(stale([assigned(20), warn(CONFIG.graceAfterWarningDays)]), 'release')
  // A reply after the warning resets the clock.
  assert.equal(stale([assigned(30), warn(10), commented(9, 'alice')]), 'none')
  // A re-claim after an old warning starts fresh.
  assert.equal(stale([assigned(40), warn(20), assigned(2)]), 'none')
})

test('decideStale ignores warning markers not posted by the bot', () => {
  const forged = commented(CONFIG.graceAfterWarningDays + 1, 'mallory', warningMessage('alice'))
  assert.equal(stale([assigned(5), forged]), 'none')
  assert.equal(stale([assigned(CONFIG.staleAfterDays), forged]), 'warn')
})

test('decideStale ignores historical connected events', () => {
  const connected = { event: 'connected', actor: { login: 'alice' }, created_at: ago(20) }
  assert.equal(stale([assigned(30), connected]), 'warn')
})

test('resolveClaimRace keeps the earliest claimant on the same issue', () => {
  const events = [assigned(0.002, BOT, 'bob'), assigned(0.001, BOT, 'alice')]
  const base = { assignees: ['alice', 'bob'], assignedEvents: events, activeClaimCount: 1, isMaintainer: false }
  assert.deepEqual(resolveClaimRace({ ...base, commenter: 'bob' }), { keep: true })
  const lost = resolveClaimRace({ ...base, commenter: 'alice' })
  assert.equal(lost.keep, false)
  assert.match(lost.message, /@bob/)
})

test('resolveClaimRace undoes claims past the limit for contributors only', () => {
  const base = { commenter: 'alice', assignees: ['alice'], assignedEvents: [assigned(0)], isMaintainer: false }
  assert.equal(resolveClaimRace({ ...base, activeClaimCount: CONFIG.maxActiveClaims }).keep, true)
  assert.equal(resolveClaimRace({ ...base, activeClaimCount: CONFIG.maxActiveClaims + 1 }).keep, false)
  assert.equal(resolveClaimRace({ ...base, activeClaimCount: CONFIG.maxActiveClaims + 1, isMaintainer: true }).keep, true)
})

test('resolveClaimRace ranks by current assignment, not an older released claim', () => {
  // Alice claimed and released long ago; Bob claimed just before Alice re-claimed.
  const events = [assigned(30, BOT, 'alice'), assigned(0.002, BOT, 'bob'), assigned(0.001, BOT, 'alice')]
  const base = { assignees: ['alice', 'bob'], assignedEvents: events, activeClaimCount: 1, isMaintainer: false }
  assert.equal(resolveClaimRace({ ...base, commenter: 'alice' }).keep, false)
  assert.equal(resolveClaimRace({ ...base, commenter: 'bob' }).keep, true)
})

test('resolveClaimRace yields when the other claimant has no visible event yet', () => {
  const base = { assignees: ['alice', 'bob'], assignedEvents: [assigned(0, BOT, 'alice')], activeClaimCount: 1, isMaintainer: false }
  assert.equal(resolveClaimRace({ ...base, commenter: 'alice' }).keep, false)
})

const STATUSES = [
  { id: 'backlog', name: 'Backlog', category: 'backlog' },
  { id: 'todo', name: 'Todo', category: 'planned' },
  { id: 'progress', name: 'In progress', category: 'started' },
  { id: 'review', name: 'In review', category: 'started' },
  { id: 'done', name: 'Done', category: 'completed' },
]

test('claimStatusTarget moves not-yet-started issues to In progress', () => {
  assert.equal(claimStatusTarget('planned', STATUSES)?.id, 'progress')
  assert.equal(claimStatusTarget('backlog', STATUSES)?.id, 'progress')
  assert.equal(claimStatusTarget(null, STATUSES)?.id, 'progress')
  // Picks "In progress" by name even if another started status comes first.
  assert.equal(claimStatusTarget('planned', [STATUSES[3], ...STATUSES])?.id, 'progress')
})

test('claimStatusTarget leaves issues that are already further along', () => {
  assert.equal(claimStatusTarget('started', STATUSES), null)
  assert.equal(claimStatusTarget('completed', STATUSES), null)
  assert.equal(claimStatusTarget('planned', STATUSES.filter((s) => s.category !== 'started')), null)
})

test('releaseStatusTarget resets In progress to Todo only when nobody is left', () => {
  assert.equal(releaseStatusTarget('progress', 0, STATUSES)?.id, 'todo')
  assert.equal(releaseStatusTarget('progress', 1, STATUSES), null)
  assert.equal(releaseStatusTarget('review', 0, STATUSES), null)
  assert.equal(releaseStatusTarget('todo', 0, STATUSES), null)
})

test('trusted contributors can hold more claims', () => {
  const twoClaims = Array.from({ length: CONFIG.maxActiveClaims }, (_, i) => i + 10)
  const base = { issue: openIssue(), commenter: 'alice', isMaintainer: false }
  assert.equal(decideAssign({ ...base, activeClaims: twoClaims }).action, 'reply')
  assert.equal(decideAssign({ ...base, isTrusted: true, activeClaims: twoClaims }).action, 'assign')
  const atTrustedCap = Array.from({ length: CONFIG.trustedMaxActiveClaims }, (_, i) => i + 10)
  assert.equal(decideAssign({ ...base, isTrusted: true, activeClaims: atTrustedCap }).action, 'reply')
  const race = { commenter: 'alice', assignees: ['alice'], assignedEvents: [], isMaintainer: false }
  assert.equal(resolveClaimRace({ ...race, activeClaimCount: CONFIG.maxActiveClaims + 1 }).keep, false)
  assert.equal(resolveClaimRace({ ...race, isTrusted: true, activeClaimCount: CONFIG.maxActiveClaims + 1 }).keep, true)
  assert.equal(isTrustedContributor('ALICE', ['alice']), true)
  assert.equal(isTrustedContributor('bob', ['alice']), false)
})
