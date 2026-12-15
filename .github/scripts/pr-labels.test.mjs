import assert from 'node:assert/strict'
import test from 'node:test'

import { LABELS, TRUSTED_CONTRIBUTORS, desiredLabels, diffLabels, isFirstPr, isTrusted, statusLabel } from './pr-labels.mjs'






test('first-pr: no merged PR yet, humans only', () => {
  assert.equal(isFirstPr({ authorAssociation: 'FIRST_TIME_CONTRIBUTOR', userType: 'User', login: 'a' }), true)
  assert.equal(isFirstPr({ authorAssociation: 'FIRST_TIMER', userType: 'User', login: 'a' }), true)
  assert.equal(isFirstPr({ authorAssociation: 'CONTRIBUTOR', userType: 'User', login: 'a' }), false)
  assert.equal(isFirstPr({ authorAssociation: 'MEMBER', userType: 'User', login: 'a' }), false)
  assert.equal(isFirstPr({ authorAssociation: 'NONE', userType: 'Bot', login: 'dependabot[bot]' }), false)
})

const review = (login, state, commit_id) => ({ user: { login }, state, commit_id })

test('status: drafts get none', () => {
  assert.equal(statusLabel({ draft: true, headSha: 'h', reviews: [] }), null)
})

test('status: changes requested on head means waiting on author', () => {
  assert.equal(statusLabel({ draft: false, headSha: 'h', reviews: [review('m', 'CHANGES_REQUESTED', 'h')] }), 'needs-author')
})

test('status: a push after the change request hands it back to maintainers', () => {
  assert.equal(statusLabel({ draft: false, headSha: 'h2', reviews: [review('m', 'CHANGES_REQUESTED', 'h1')] }), null)
})

test('status: a later approval or dismissal from the same reviewer clears the request', () => {
  assert.equal(statusLabel({ draft: false, headSha: 'h', reviews: [review('m', 'CHANGES_REQUESTED', 'h'), review('M', 'APPROVED', 'h')] }), null)
  assert.equal(statusLabel({ draft: false, headSha: 'h', reviews: [review('m', 'CHANGES_REQUESTED', 'h'), review('m', 'DISMISSED', 'h')] }), null)
})

test('status: plain comments do not clear a change request', () => {
  assert.equal(statusLabel({ draft: false, headSha: 'h', reviews: [review('m', 'CHANGES_REQUESTED', 'h'), review('m', 'COMMENTED', 'h')] }), 'needs-author')
})

test('diff only touches managed labels', () => {
  const { add, remove } = diffLabels(['bug', 'trusted', 'size/L', 'needs-discussion'], ['first-pr', 'trusted'])
  assert.deepEqual(add, ['first-pr'])
  assert.deepEqual(remove, ['size/L'])
})

test('desiredLabels end to end', () => {
  const pr = { draft: false, head: { sha: 'h' }, author_association: 'FIRST_TIME_CONTRIBUTOR', user: { login: 'new', type: 'User' } }
  assert.deepEqual(
    desiredLabels({ pr, reviews: [review('m', 'CHANGES_REQUESTED', 'h')] }),
    ['first-pr', 'needs-author'],
  )
})


test('trusted: listed authors only, case-insensitive', () => {
  assert.ok(Array.isArray(TRUSTED_CONTRIBUTORS))
  assert.equal(isTrusted('Alice', ['alice']), true)
  assert.equal(isTrusted('bob', ['alice']), false)
  assert.equal(isTrusted(undefined, ['alice']), false)
  const pr = { draft: true, head: { sha: 'h' }, author_association: 'CONTRIBUTOR', user: { login: 'Alice', type: 'User' } }
  assert.deepEqual(desiredLabels({ pr, reviews: [], trustedContributors: ['alice'] }), ['trusted'])
  assert.deepEqual(desiredLabels({ pr, reviews: [], trustedContributors: [] }), [])
})

test('trusted label is removed when an author leaves the list', () => {
  assert.deepEqual(diffLabels(['trusted', 'bug'], []).remove, ['trusted'])
})



test('maintainer PRs get no labels at all', () => {
  const pr = { draft: false, head: { sha: 'h' }, author_association: 'CONTRIBUTOR', user: { login: 'm', type: 'User' } }
  const changesRequested = [review('x', 'CHANGES_REQUESTED', 'h')]
  assert.deepEqual(desiredLabels({ pr, reviews: changesRequested, isMaintainer: true, trustedContributors: ['m'] }), [])
  assert.deepEqual(desiredLabels({ pr, reviews: changesRequested, isMaintainer: false, trustedContributors: ['m'] }), ['trusted', 'needs-author'])
  assert.deepEqual(diffLabels(['size/XL', 'maintainer', 'needs-maintainer', 'waiting-on-author', 'bug'], []), {
    add: [],
    remove: ['size/XL', 'maintainer', 'needs-maintainer', 'waiting-on-author'],
  })
})

// WCAG 2.x relative luminance / contrast ratio.
const luminance = (hex) => {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
// GitHub's light theme picks black or white text by perceived lightness (switch at 0.453).
const githubLightText = (hex) => {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.453 ? '000000' : 'ffffff'
}

test('every label gets white text at WCAG AAA (7:1) contrast', () => {
  for (const [name, { color }] of Object.entries(LABELS)) {
    assert.equal(githubLightText(color), 'ffffff', `${name} would get black text`)
    const ratio = contrast(color, 'ffffff')
    assert.ok(ratio >= 7, `${name} white-text contrast ${ratio.toFixed(2)}`)
  }
})


