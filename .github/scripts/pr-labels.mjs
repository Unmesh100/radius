// PR labels on contributor PRs: first-pr, trusted, and needs-author pills so the
// open PR list can be skimmed. Maintainers' PRs get none.
// Runs from .github/workflows/pr-labels.yml.
//
//   node .github/scripts/pr-labels.mjs pr      # relabel the PR in GITHUB_EVENT_PATH
//   node .github/scripts/pr-labels.mjs sweep   # relabel every open PR
//
// Env: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_PATH (pr), DRY_RUN=1.
// Never checks out or runs PR code: everything comes from the REST API, so it is
// safe under pull_request_target.

import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// GitHub lists labels alphabetically: first-pr -> needs-author -> trusted.
// White text only: each color is dark enough that GitHub's light theme picks white
// (perceived lightness < 0.453), at >= 7:1 contrast (WCAG AAA for small text).
// GitHub's dark theme tints the pill and lightens the text itself.
export const LABELS = {
  'first-pr': { color: '99286e', description: 'Author has no merged PR here yet. Review these first.' },
  'needs-author': { color: '424a53', description: 'Changes requested; waiting on the author' },
  trusted: { color: '116329', description: 'Trusted contributor (see the contributor ladder in CONTRIBUTING.md)' },
}

// Labels earlier versions managed. ensureLabels renames or deletes them once.
export const RENAMED_LABELS = { 'waiting-on-author': 'needs-author' }
export const RETIRED_LABELS = ['area/chat', 'area/chat-ui', 'area/tabs', 'area/browser-harness', 'area/apps',
  'area/terminal-git', 'area/native', 'area/ci', 'area/docs', 'maintainer',
  'size/XS', 'size/S', 'size/M', 'size/L', 'size/XL', 'needs-maintainer']


// Maintainers hand-pick these authors; edit .github/trusted-contributors.json to add or remove one.
// The sweep removes the label from open PRs once an author leaves the list.
export const TRUSTED_CONTRIBUTORS = JSON.parse(readFileSync(new URL('../trusted-contributors.json', import.meta.url), 'utf8')).authors

// PRs from anyone with write access get no labels at all: pills are for triaging contributor work.
// (author_association can't be used: private org membership shows up as CONTRIBUTOR to Actions.)
const MAINTAINER_PERMISSIONS = new Set(['admin', 'maintain', 'write'])

const FIRST_PR_ASSOCIATIONS = new Set(['FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER', 'NONE'])

// ---------------------------------------------------------------------------
// Pure decision logic (covered by pr-labels.test.mjs)
// ---------------------------------------------------------------------------

/** True while the author has no merged PR in this repo. Bots never count. */
export function isFirstPr({ authorAssociation, userType, login }) {
  if (userType === 'Bot' || String(login).endsWith('[bot]')) return false
  return FIRST_PR_ASSOCIATIONS.has(authorAssociation)
}

/**
 * `needs-author` when a change request on the current head commit (not superseded
 * by a later review from the same reviewer) means the author still owes a push.
 * Drafts and everything else get no status label.
 * @param {{draft: boolean, headSha: string, reviews: {user: {login: string}|null, state: string, commit_id: string}[]}} input
 */
export function statusLabel({ draft, headSha, reviews }) {
  if (draft) return null
  const latestByReviewer = new Map()
  for (const review of reviews) {
    if (!review.user || review.state === 'COMMENTED' || review.state === 'PENDING') continue
    latestByReviewer.set(review.user.login.toLowerCase(), review)
  }
  const blocked = [...latestByReviewer.values()].some(
    (r) => r.state === 'CHANGES_REQUESTED' && r.commit_id === headSha,
  )
  return blocked ? 'needs-author' : null
}

export function isTrusted(login, trustedContributors = TRUSTED_CONTRIBUTORS) {
  const needle = String(login ?? '').toLowerCase()
  return needle !== '' && trustedContributors.some((a) => a.toLowerCase() === needle)
}

/** Labels this script owns on a PR; everything else is left alone. */
export function desiredLabels({ pr, reviews, isMaintainer = false, trustedContributors = TRUSTED_CONTRIBUTORS }) {
  if (isMaintainer && pr.user?.type !== 'Bot') return []
  const labels = []
  if (isFirstPr({ authorAssociation: pr.author_association, userType: pr.user?.type, login: pr.user?.login })) {
    labels.push('first-pr')
  }
  if (isTrusted(pr.user?.login, trustedContributors)) labels.push('trusted')
  const status = statusLabel({ draft: pr.draft, headSha: pr.head.sha, reviews })
  if (status) labels.push(status)
  return labels
}

export function diffLabels(current, desired) {
  const managed = new Set([...Object.keys(LABELS), ...Object.keys(RENAMED_LABELS), ...RETIRED_LABELS])
  const have = new Set(current.filter((l) => managed.has(l)))
  const want = new Set(desired)
  return {
    add: [...want].filter((l) => !have.has(l)),
    remove: [...have].filter((l) => !want.has(l)),
  }
}

// ---------------------------------------------------------------------------
// GitHub I/O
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

  return { repo, request, paginate }
}

const labelPath = (gh, name) => `/repos/${gh.repo}/labels/${encodeURIComponent(name)}`

async function ensureLabels(gh) {
  const existing = new Map((await gh.paginate(`/repos/${gh.repo}/labels`)).map((l) => [l.name, l]))
  // Renaming keeps the label on every PR that already has it.
  for (const [from, to] of Object.entries(RENAMED_LABELS)) {
    if (!existing.has(from) || existing.has(to)) continue
    console.log(`renaming label ${from} -> ${to}`)
    await gh.request('PATCH', labelPath(gh, from), { new_name: to })
    existing.set(to, { ...existing.get(from), name: to })
    existing.delete(from)
  }
  for (const name of RETIRED_LABELS) {
    if (!existing.has(name)) continue
    console.log(`deleting label ${name}`)
    await gh.request('DELETE', labelPath(gh, name))
  }
  for (const [name, { color, description }] of Object.entries(LABELS)) {
    const label = existing.get(name)
    if (!label) {
      console.log(`creating label ${name}`)
      await gh.request('POST', `/repos/${gh.repo}/labels`, { name, color, description })
    } else if (label.color.toLowerCase() !== color || label.description !== description) {
      console.log(`updating label ${name}`)
      await gh.request('PATCH', labelPath(gh, name), { color, description })
    }
  }
}

async function hasWriteAccess(gh, login, cache) {
  if (!cache.has(login)) {
    cache.set(login, (async () => {
      try {
        const { status, data } = await gh.request('GET', `/repos/${gh.repo}/collaborators/${encodeURIComponent(login)}/permission`)
        return status === 200 && MAINTAINER_PERMISSIONS.has(data?.permission)
      } catch {
        return false
      }
    })())
  }
  return cache.get(login)
}

async function relabel(gh, pr, dryRun, permissionCache = new Map()) {
  const [reviews, isMaintainer] = await Promise.all([
    gh.paginate(`/repos/${gh.repo}/pulls/${pr.number}/reviews`),
    hasWriteAccess(gh, pr.user.login, permissionCache),
  ])
  const current = pr.labels.map((l) => l.name)
  const { add, remove } = diffLabels(current, desiredLabels({ pr, reviews, isMaintainer }))
  console.log(`#${pr.number}: +[${add.join(', ')}] -[${remove.join(', ')}]`)
  if (dryRun) return
  if (add.length) {
    await gh.request('POST', `/repos/${gh.repo}/issues/${pr.number}/labels`, { labels: add })
  }
  for (const name of remove) {
    await gh.request('DELETE', `/repos/${gh.repo}/issues/${pr.number}/labels/${encodeURIComponent(name)}`)
  }
}

async function runPr() {
  const gh = client()
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
  const number = event.pull_request?.number
  if (!number) throw new Error('event has no pull_request')
  // Re-read the PR: the event payload's labels and draft flag can be stale by now.
  const { data: pr } = await gh.request('GET', `/repos/${gh.repo}/pulls/${number}`)
  if (pr.state !== 'open') return
  const dryRun = process.env.DRY_RUN === '1'
  if (!dryRun) await ensureLabels(gh)
  await relabel(gh, pr, dryRun)
}

async function runSweep() {
  const gh = client()
  const dryRun = process.env.DRY_RUN === '1'
  if (!dryRun) await ensureLabels(gh)
  const prs = await gh.paginate(`/repos/${gh.repo}/pulls?state=open`)
  const permissionCache = new Map()
  for (const { number } of prs) {
    // Re-read right before deciding: a per-PR run may have relabeled it, or the
    // author may have pushed, since the list request.
    const { data: pr } = await gh.request('GET', `/repos/${gh.repo}/pulls/${number}`)
    if (pr.state === 'open') await relabel(gh, pr, dryRun, permissionCache)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const mode = process.argv[2]
  const run = mode === 'pr' ? runPr : mode === 'sweep' ? runSweep : null
  if (!run) {
    console.error('usage: pr-labels.mjs pr|sweep')
    process.exit(2)
  }
  run().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
