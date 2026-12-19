import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const EXPECTED_BOT_LOGIN = 'releasekit-cloud[bot]'
export const ALLOWED_COMMITTER_LOGINS = new Set(['web-flow', EXPECTED_BOT_LOGIN])
// Base branch -> the prerelease label its versions carry (null: final X.Y.Z only).
const BRANCH_PRERELEASE_LABEL = new Map([['main', 'nightly'], ['stable', null], ['wrecking-ball', 'wrecking-ball'], ['ade', 'ade']])
export const ALLOWED_BASE_BRANCHES = new Set(BRANCH_PRERELEASE_LABEL.keys())
export const ALLOWED_FILE_PATH = 'radius/package.json'
export const REQUIRED_CHECK_NAME = 'Verify ReleaseKit Version Bump'

const BRANCH_RE = /^release-kit\/version\/(main|stable|wrecking-ball|ade)\/([^/]+)\/([0-9a-f]{12})$/
const CORE_VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const PRERELEASE_RE = /^(nightly|wrecking-ball|ade)\.(0|[1-9]\d*)$/

// Split at the first hyphen only: a prerelease label may itself contain one.
function parseSemver(version) {
  const hyphen = version.indexOf('-')
  const core = CORE_VERSION_RE.exec(hyphen < 0 ? version : version.slice(0, hyphen))
  const prerelease = hyphen < 0 ? null : PRERELEASE_RE.exec(version.slice(hyphen + 1))
  if (!core || (hyphen >= 0 && !prerelease)) return null
  return {
    major: Number(core[1]), minor: Number(core[2]), patch: Number(core[3]),
    label: prerelease ? prerelease[1] : null, build: prerelease ? Number(prerelease[2]) : null,
  }
}

export function compareSemver(a, b) {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return null
  if (pa.major !== pb.major) return pa.major - pb.major
  if (pa.minor !== pb.minor) return pa.minor - pb.minor
  if (pa.patch !== pb.patch) return pa.patch - pb.patch
  if (pa.label === null || pb.label === null) return pa.label === pb.label ? 0 : pa.label === null ? 1 : -1
  // SemVer precedence across labels (ASCII order): a branch cut from main
  // starts on a nightly version, and its first bump must still move forward.
  if (pa.label !== pb.label) return pa.label < pb.label ? -1 : 1
  return pa.build - pb.build
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function fail(reason) {
  return { ok: false, reason }
}

/**
 * Deterministically validates that a pull request is strictly a single-commit
 * ReleaseKit version-bump PR touching only the top-level `version` field of
 * `radius/package.json` with exact bot authorship, branch format, and PR title.
 */
export function validateReleaseKitVersionBump(input) {
  const {
    repoFullName,
    pr,
    commits,
    files,
    basePackageJsonText,
    headPackageJsonText,
  } = input

  if (!pr || typeof pr !== 'object') return fail('Missing pull request payload.')
  if (pr.state !== 'open') return fail(`PR #${pr.number} is not open (state=${pr.state}).`)
  if (pr.draft) return fail(`PR #${pr.number} is a draft.`)

  if (pr.base?.repo?.full_name !== repoFullName || pr.head?.repo?.full_name !== repoFullName) {
    return fail(`PR #${pr.number} must originate from ${repoFullName} (forks are not eligible).`)
  }
  if (pr.user?.login !== EXPECTED_BOT_LOGIN) {
    return fail(`PR #${pr.number} author "${pr.user?.login || ''}" is not "${EXPECTED_BOT_LOGIN}".`)
  }

  const baseBranch = pr.base?.ref || ''
  if (!ALLOWED_BASE_BRANCHES.has(baseBranch)) {
    return fail(`PR #${pr.number} base branch "${baseBranch}" is not in [${[...ALLOWED_BASE_BRANCHES].join(', ')}].`)
  }

  const headBranch = pr.head?.ref || ''
  const branchMatch = BRANCH_RE.exec(headBranch)
  if (!branchMatch) {
    return fail(`PR #${pr.number} head branch "${headBranch}" does not match ReleaseKit checkpoint format.`)
  }
  const [, branchLane, version, shortBaseSha] = branchMatch
  if (branchLane !== baseBranch) {
    return fail(`PR #${pr.number} head branch targets "${branchLane}" but PR base is "${baseBranch}".`)
  }

  const parsedVersion = parseSemver(version)
  if (!parsedVersion || parsedVersion.label !== BRANCH_PRERELEASE_LABEL.get(baseBranch)) {
    return fail(`PR #${pr.number} version "${version}" is not valid for base branch "${baseBranch}".`)
  }

  const expectedTitle = `chore(release): Radius Browser v${version}`
  if (pr.title !== expectedTitle) {
    return fail(`PR #${pr.number} title "${pr.title}" does not equal expected "${expectedTitle}".`)
  }

  if (typeof pr.commits === 'number' && pr.commits !== 1) {
    return fail(`PR #${pr.number} metadata reports ${pr.commits} commits (expected 1).`)
  }
  if (typeof pr.changed_files === 'number' && pr.changed_files !== 1) {
    return fail(`PR #${pr.number} metadata reports ${pr.changed_files} changed files (expected 1).`)
  }
  if (!Array.isArray(commits) || commits.length !== 1) {
    return fail(`PR #${pr.number} must contain exactly 1 commit (found ${Array.isArray(commits) ? commits.length : 0}).`)
  }
  const [commit] = commits
  if (commit.sha !== pr.head?.sha) {
    return fail(`PR #${pr.number} single commit SHA "${commit.sha}" does not match PR head SHA "${pr.head?.sha}".`)
  }
  if (!Array.isArray(commit.parents) || commit.parents.length !== 1) {
    return fail(`PR #${pr.number} commit must have exactly 1 parent (merge commits are not eligible).`)
  }
  const parentSha = commit.parents[0]?.sha || ''
  if (!parentSha.startsWith(shortBaseSha)) {
    return fail(`PR #${pr.number} commit parent "${parentSha}" does not match branch base prefix "${shortBaseSha}".`)
  }
  if (commit.author?.login !== EXPECTED_BOT_LOGIN) {
    return fail(`PR #${pr.number} commit author "${commit.author?.login || ''}" is not "${EXPECTED_BOT_LOGIN}".`)
  }
  if (!ALLOWED_COMMITTER_LOGINS.has(commit.committer?.login || '')) {
    return fail(`PR #${pr.number} commit committer "${commit.committer?.login || ''}" is not allowed.`)
  }
  if (commit.commit?.verification?.verified !== true) {
    return fail(`PR #${pr.number} commit is not cryptographically verified by GitHub.`)
  }
  if (commit.commit?.message !== expectedTitle) {
    return fail(`PR #${pr.number} commit message does not exactly match "${expectedTitle}".`)
  }

  if (!Array.isArray(files) || files.length !== 1) {
    return fail(`PR #${pr.number} must modify exactly 1 file (found ${Array.isArray(files) ? files.length : 0}).`)
  }
  const [file] = files
  if (file.filename !== ALLOWED_FILE_PATH) {
    return fail(`PR #${pr.number} changed "${file.filename}", but only "${ALLOWED_FILE_PATH}" is allowed.`)
  }
  if (file.status !== 'modified' || file.previous_filename) {
    return fail(`PR #${pr.number} file status "${file.status}" must be "modified" without rename.`)
  }
  if (file.additions !== 1 || file.deletions !== 1) {
    return fail(`PR #${pr.number} must be a 1-line version change (+1/-1), got +${file.additions}/-${file.deletions}.`)
  }

  let basePkg
  let headPkg
  try {
    basePkg = JSON.parse(basePackageJsonText)
    headPkg = JSON.parse(headPackageJsonText)
  } catch (error) {
    return fail(`PR #${pr.number} ${ALLOWED_FILE_PATH} could not be parsed as JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isPlainObject(basePkg) || !isPlainObject(headPkg)) {
    return fail(`PR #${pr.number} ${ALLOWED_FILE_PATH} must be a JSON object.`)
  }
  if (typeof basePkg.version !== 'string' || typeof headPkg.version !== 'string') {
    return fail(`PR #${pr.number} ${ALLOWED_FILE_PATH} must contain string "version" fields.`)
  }
  if (headPkg.version !== version) {
    return fail(`PR #${pr.number} ${ALLOWED_FILE_PATH} version "${headPkg.version}" does not match expected "${version}".`)
  }
  if (headPkg.version === basePkg.version) {
    return fail(`PR #${pr.number} ${ALLOWED_FILE_PATH} version did not change ("${basePkg.version}").`)
  }
  const semverDelta = compareSemver(headPkg.version, basePkg.version)
  if (semverDelta === null || semverDelta <= 0) {
    return fail(`PR #${pr.number} version "${basePkg.version}" -> "${headPkg.version}" is not a strict forward semver bump.`)
  }

  try {
    assert.deepStrictEqual(Object.keys(basePkg), Object.keys(headPkg))
    const baseRest = { ...basePkg }
    const headRest = { ...headPkg }
    delete baseRest.version
    delete headRest.version
    assert.deepStrictEqual(baseRest, headRest)
  } catch {
    return fail(`PR #${pr.number} modified fields other than top-level "version" in ${ALLOWED_FILE_PATH}.`)
  }

  const baseLines = basePackageJsonText.split('\n')
  const headLines = headPackageJsonText.split('\n')
  if (baseLines.length !== headLines.length) {
    return fail(`PR #${pr.number} changed line count in ${ALLOWED_FILE_PATH} (${baseLines.length} -> ${headLines.length}).`)
  }
  const changedIndices = []
  for (let i = 0; i < baseLines.length; i += 1) {
    if (baseLines[i] !== headLines[i]) changedIndices.push(i)
  }
  if (changedIndices.length !== 1) {
    return fail(`PR #${pr.number} changed ${changedIndices.length} lines in ${ALLOWED_FILE_PATH} (expected exactly 1).`)
  }
  const lineIndex = changedIndices[0]
  const expectedBaseLine = `  "version": "${basePkg.version}",`
  const expectedHeadLine = `  "version": "${headPkg.version}",`
  if (baseLines[lineIndex] !== expectedBaseLine || headLines[lineIndex] !== expectedHeadLine) {
    return fail(`PR #${pr.number} changed line ${lineIndex + 1} did not match exact top-level version line format.`)
  }

  return {
    ok: true,
    number: pr.number,
    baseBranch,
    baseSha: pr.base?.sha || '',
    headBranch,
    headSha: pr.head.sha,
    parentSha,
    fromVersion: basePkg.version,
    toVersion: headPkg.version,
    title: pr.title,
  }
}

function base64Url(input) {
  return Buffer.from(input).toString('base64url')
}

function createGitHubAppJwt(appId, privateKeyPem) {
  const now = Math.floor(Date.now() / 1000)
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const payload = base64Url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: String(appId).trim() }))
  const signingInput = `${header}.${payload}`
  const signer = crypto.createSign('RSA-SHA256')
  signer.update(signingInput)
  const signature = signer.sign(privateKeyPem).toString('base64url')
  return `${signingInput}.${signature}`
}

async function githubRequest(url, { token, method = 'GET', body } = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'radius-releasekit-version-bump-gate',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  const json = text ? (() => { try { return JSON.parse(text) } catch { return undefined } })() : undefined
  return { ok: response.ok, status: response.status, json, text }
}

async function fetchRepoFileText(repoFullName, filePath, ref, token) {
  const encoded = filePath.split('/').map(encodeURIComponent).join('/')
  const url = `https://api.github.com/repos/${repoFullName}/contents/${encoded}?ref=${encodeURIComponent(ref)}`
  const res = await githubRequest(url, { token })
  if (!res.ok || res.json?.encoding !== 'base64' || typeof res.json?.content !== 'string') {
    throw new Error(`Failed to fetch ${filePath} at ${ref} (HTTP ${res.status}).`)
  }
  return Buffer.from(res.json.content, 'base64').toString('utf8')
}

async function fetchAndValidatePr(repoFullName, prNumber, token) {
  const base = `https://api.github.com/repos/${repoFullName}`
  const [prRes, commitsRes, filesRes] = await Promise.all([
    githubRequest(`${base}/pulls/${prNumber}`, { token }),
    githubRequest(`${base}/pulls/${prNumber}/commits?per_page=10`, { token }),
    githubRequest(`${base}/pulls/${prNumber}/files?per_page=10`, { token }),
  ])
  if (!prRes.ok) throw new Error(`Failed to read PR #${prNumber} (HTTP ${prRes.status}).`)
  if (!commitsRes.ok) throw new Error(`Failed to read commits for PR #${prNumber} (HTTP ${commitsRes.status}).`)
  if (!filesRes.ok) throw new Error(`Failed to read files for PR #${prNumber} (HTTP ${filesRes.status}).`)

  const pr = prRes.json
  const commits = commitsRes.json
  const files = filesRes.json
  const parentSha = Array.isArray(commits) && commits.length === 1 ? commits[0]?.parents?.[0]?.sha : undefined

  let basePackageJsonText = ''
  let headPackageJsonText = ''
  if (parentSha && pr?.head?.sha && Array.isArray(files) && files.length === 1 && files[0]?.filename === ALLOWED_FILE_PATH) {
    ;[basePackageJsonText, headPackageJsonText] = await Promise.all([
      fetchRepoFileText(repoFullName, ALLOWED_FILE_PATH, parentSha, token),
      fetchRepoFileText(repoFullName, ALLOWED_FILE_PATH, pr.head.sha, token),
    ])
  }

  return validateReleaseKitVersionBump({
    repoFullName,
    pr,
    commits,
    files,
    basePackageJsonText,
    headPackageJsonText,
  })
}

async function requiredCheckSucceeded(repoFullName, sha, token) {
  const url = `https://api.github.com/repos/${repoFullName}/commits/${encodeURIComponent(sha)}/check-runs?check_name=${encodeURIComponent(REQUIRED_CHECK_NAME)}&per_page=20`
  const res = await githubRequest(url, { token })
  if (!res.ok) throw new Error(`Failed to inspect check runs for ${sha} (HTTP ${res.status}).`)
  const runs = Array.isArray(res.json?.check_runs) ? res.json.check_runs : []
  return runs.some((run) => run.name === REQUIRED_CHECK_NAME && run.status === 'completed' && run.conclusion === 'success')
}

async function mintInstallationToken(repoFullName, appId, privateKeyPem) {
  const jwt = createGitHubAppJwt(appId, privateKeyPem)
  const installRes = await githubRequest(`https://api.github.com/repos/${repoFullName}/installation`, { token: jwt })
  if (!installRes.ok || !installRes.json?.id) {
    throw new Error(`Failed to resolve GitHub App installation for ${repoFullName} (HTTP ${installRes.status}): ${installRes.text}`)
  }
  const tokenRes = await githubRequest(`https://api.github.com/app/installations/${installRes.json.id}/access_tokens`, {
    token: jwt,
    method: 'POST',
    body: {
      repositories: [repoFullName.split('/')[1]],
      permissions: { contents: 'write', pull_requests: 'write' },
    },
  })
  if (!tokenRes.ok || !tokenRes.json?.token) {
    throw new Error(`Failed to mint installation token (HTTP ${tokenRes.status}): ${tokenRes.text}`)
  }
  return tokenRes.json.token
}

async function runCli() {
  const mode = process.argv[2]
  const repoFullName = process.env.GITHUB_REPOSITORY || ''
  const token = process.env.GITHUB_TOKEN || ''
  if (!repoFullName || !token) {
    throw new Error('GITHUB_REPOSITORY and GITHUB_TOKEN must be set.')
  }

  if (mode === 'verify') {
    const prNumber = Number(process.env.PR_NUMBER)
    if (!Number.isInteger(prNumber) || prNumber <= 0) {
      throw new Error('PR_NUMBER must be a positive integer.')
    }
    const result = await fetchAndValidatePr(repoFullName, prNumber, token)
    if (!result.ok) {
      console.error(`Version-bump verification failed: ${result.reason}`)
      process.exit(1)
    }
    console.log(`Verified ReleaseKit version-bump PR #${result.number}: ${ALLOWED_FILE_PATH} ${result.fromVersion} -> ${result.toVersion} on ${result.baseBranch} (${result.headSha.slice(0, 12)})`)
    return
  }

  if (mode === 'automerge') {
    const headSha = (process.env.WORKFLOW_HEAD_SHA || '').trim()
    if (!/^[0-9a-f]{40}$/.test(headSha)) {
      throw new Error(`Invalid WORKFLOW_HEAD_SHA: "${headSha}".`)
    }
    const pullsRes = await githubRequest(
      `https://api.github.com/repos/${repoFullName}/commits/${headSha}/pulls?per_page=10`,
      { token },
    )
    if (!pullsRes.ok || !Array.isArray(pullsRes.json)) {
      throw new Error(`Failed to look up PRs for ${headSha} (HTTP ${pullsRes.status}).`)
    }
    const candidates = pullsRes.json.filter(
      (pr) => pr.state === 'open' && pr.user?.login === EXPECTED_BOT_LOGIN && pr.head?.sha === headSha,
    )
    if (candidates.length === 0) {
      console.log(`No open ${EXPECTED_BOT_LOGIN} PR at head ${headSha}; skipping.`)
      return
    }
    if (candidates.length > 1) {
      throw new Error(`Refusing to auto-merge: multiple open ${EXPECTED_BOT_LOGIN} PRs share head ${headSha}.`)
    }

    const prNumber = candidates[0].number
    const ciPassed = await requiredCheckSucceeded(repoFullName, headSha, token)
    if (!ciPassed) {
      console.log(`Required check "${REQUIRED_CHECK_NAME}" has not succeeded on ${headSha}; skipping auto-merge.`)
      return
    }

    const result = await fetchAndValidatePr(repoFullName, prNumber, token)
    if (!result.ok) {
      console.error(`Refusing to auto-merge PR #${prNumber}: ${result.reason}`)
      process.exit(1)
    }
    if (result.headSha !== headSha) {
      console.log(`PR #${prNumber} head changed since CI (${headSha.slice(0, 12)} -> ${result.headSha.slice(0, 12)}); skipping auto-merge.`)
      return
    }

    console.log(`Verified ReleaseKit version-bump PR #${result.number}: ${ALLOWED_FILE_PATH} ${result.fromVersion} -> ${result.toVersion} (${result.baseBranch})`)

    if (result.baseSha && result.baseSha !== result.parentSha) {
      console.log(`PR #${result.number} is superseded (${result.baseBranch} moved from ${result.parentSha.slice(0, 12)} to ${result.baseSha.slice(0, 12)}); skipping auto-merge.`)
      return
    }

    const appId = (process.env.RELEASEKIT_AUTOMERGE_APP_ID || '').trim()
    const privateKey = (process.env.RELEASEKIT_AUTOMERGE_APP_PRIVATE_KEY || '').trim()
    if (!appId || !privateKey) {
      console.log('RELEASEKIT_AUTOMERGE_APP_ID / RELEASEKIT_AUTOMERGE_APP_PRIVATE_KEY not configured; verified PR without merging.')
      return
    }

    const appToken = await mintInstallationToken(repoFullName, appId, privateKey)
    const mergeRes = await githubRequest(
      `https://api.github.com/repos/${repoFullName}/pulls/${result.number}/merge`,
      {
        token: appToken,
        method: 'PUT',
        body: {
          merge_method: 'merge',
          sha: result.headSha,
        },
      },
    )
    if (!mergeRes.ok) {
      throw new Error(`Failed to merge verified PR #${result.number} (HTTP ${mergeRes.status}): ${mergeRes.text}`)
    }
    console.log(`Merged ReleaseKit version-bump PR #${result.number} (${mergeRes.json?.sha || 'ok'}).`)

    const encodedRef = result.headBranch.split('/').map(encodeURIComponent).join('/')
    const delRes = await githubRequest(
      `https://api.github.com/repos/${repoFullName}/git/refs/heads/${encodedRef}`,
      { token: appToken, method: 'DELETE' },
    )
    if (!delRes.ok && delRes.status !== 404 && delRes.status !== 422) {
      console.warn(`Merged PR #${result.number}, but deleting head branch ${result.headBranch} returned HTTP ${delRes.status}.`)
    }
    return
  }

  throw new Error(`Unknown mode "${mode}". Expected "verify" or "automerge".`)
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  runCli().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
