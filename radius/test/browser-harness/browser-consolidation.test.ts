import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'

import {
  BROWSER_HARNESS_SKILL_MAX_BYTES,
  saveBrowserHarnessArtifact,
  type BrowserHarnessStorageRoots,
} from '../../src/main/features/browser-harness/workspace/workspace.ts'
import { emitSkillsChanged } from '../../src/main/lib/skills/skills-service.ts'
import {
  listBrowserTraceFiles,
  redactBrowserTraceText,
  writeBrowserTraceDigest,
} from '../../src/main/features/browser-harness/consolidation/trace-store.ts'
import {
  finalizeBrowserTraceForTurn,
  recordBrowserTraceEvents,
} from '../../src/main/features/browser-harness/consolidation/trace-recorder.ts'
import { runBrowserSkillConsolidation } from '../../src/main/features/browser-harness/consolidation/consolidator.ts'
import {
  getActiveDomainSkillVersion,
  noteActiveDomainSkillVersion,
} from '../../src/main/lib/observability/chat-telemetry/domain-skill-versions.ts'

async function withTempRoot(fn: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'radius-browser-consolidation-'))
  const prevRadiusBrowserHome = process.env.RADIUS_HOME
  process.env.RADIUS_HOME = join(root, '.radius-browser')
  try {
    await fn(root)
  } finally {
    if (prevRadiusBrowserHome === undefined) delete process.env.RADIUS_HOME
    else process.env.RADIUS_HOME = prevRadiusBrowserHome
    emitSkillsChanged()
    await rm(root, { recursive: true, force: true })
  }
}

function rootsFor(root: string): BrowserHarnessStorageRoots {
  return {
    workspaceRoot: join(root, 'workspaces', 'workspace-1'),
    profileRoot: join(root, 'profiles', 'profile-1'),
  }
}

let eventSeq = 0
function makeToolCompletedEvent(turnId: string, payload: Record<string, unknown>): CanonicalRadiusAgentEvent {
  eventSeq += 1
  return {
    protocol: 'radius.agent.event',
    version: 1,
    eventId: `event-${eventSeq}`,
    conversationId: 'conversation-1',
    turnId,
    seq: eventSeq,
    createdAt: Date.now(),
    kind: 'tool.completed',
    source: 'claude-code',
    runId: 'run-1',
    payload,
  }
}

test('domain saves seed SKILL.md once, then append to NOTES.md', async () => {
  await withTempRoot(async (root) => {
    const roots = rootsFor(root)

    const first = await saveBrowserHarnessArtifact(roots, {
      kind: 'domain',
      domain: 'docs.example.com',
      content: 'Docs pages use a nav tree with aria-current.',
    }, undefined)
    assert.match(first.path, /domain-skills\/docs\.example\.com\/SKILL\.md$/)
    assert.equal(await readFile(first.path, 'utf8'), 'Docs pages use a nav tree with aria-current.')

    const second = await saveBrowserHarnessArtifact(roots, {
      kind: 'domain',
      domain: 'docs.example.com',
      content: 'Search is unreliable; use /sitemap.xml for discovery.',
    }, undefined)
    assert.match(second.path, /domain-skills\/docs\.example\.com\/NOTES\.md$/)
    assert.match(second.detail ?? '', /consolidation/)

    const notes = await readFile(second.path, 'utf8')
    assert.match(notes, /# Notes/)
    assert.match(notes, /Search is unreliable/)
    // SKILL.md stays consolidator-owned after the seed write.
    assert.equal(await readFile(first.path, 'utf8'), 'Docs pages use a nav tree with aria-current.')
  })
})

test('helper saves are load-checked before landing', async () => {
  await withTempRoot(async (root) => {
    const roots = rootsFor(root)

    await assert.rejects(
      () => saveBrowserHarnessArtifact(roots, {
        kind: 'helper',
        name: 'broken',
        content: 'export const x = %%% not javascript %%%\n',
      }, undefined),
      /failed to parse/,
    )

    const saved = await saveBrowserHarnessArtifact(roots, {
      kind: 'helper',
      name: 'works',
      content: 'export const source = "profile"\n',
    }, undefined)
    assert.match(saved.path, /helpers\/works\.mjs$/)

    // The staging area never leaks modules the browser_run loader could pick up.
    const helperEntries = await readdir(join(roots.profileRoot, 'helpers'))
    assert.deepEqual(helperEntries.filter((name) => name.endsWith('.mjs')), ['works.mjs'])
    const stagingEntries = await readdir(join(roots.profileRoot, 'helpers', '.staging')).catch(() => [])
    assert.deepEqual(stagingEntries, [])
  })
})

test('oversized artifacts are rejected at save time', async () => {
  await withTempRoot(async (root) => {
    await assert.rejects(
      () => saveBrowserHarnessArtifact(rootsFor(root), {
        kind: 'domain',
        domain: 'docs.example.com',
        content: 'x'.repeat(BROWSER_HARNESS_SKILL_MAX_BYTES + 1),
      }, undefined),
      /exceeds/,
    )
  })
})

test('trace redaction scrubs credentials and opaque blobs', () => {
  const raw = [
    'password: "hunter2-super-secret"',
    'Authorization: Bearer abc.def.ghi',
    `jwt=${'eyJhbGciOiJIUzI1NiJ9'}.${'eyJzdWIiOiIxMjM0In0'}.${'SflKxwRJSMeKKF2QT4fwpM'}`,
    `blob ${'A'.repeat(64)} end`,
    `padded ${'B'.repeat(64)}== end`,
    'Click the Submit button on checkout.',
  ].join('\n')
  const redacted = redactBrowserTraceText(raw)
  assert.doesNotMatch(redacted, /hunter2/)
  assert.doesNotMatch(redacted, /eyJhbGciOiJIUzI1NiJ9/)
  assert.doesNotMatch(redacted, /A{64}/)
  assert.doesNotMatch(redacted, /B{64}/)
  assert.doesNotMatch(redacted, /abc\.def\.ghi/)
  // Padding is consumed with the token, not left behind as stray `==`.
  assert.match(redacted, /padded \[redacted-opaque\] end/)
  assert.match(redacted, /password: \[redacted\]/)
  assert.match(redacted, /Click the Submit button on checkout\./)
})

test('trace redaction scrubs bearer tokens, prefixed credential keys, and short values', () => {
  const raw = [
    'Authorization: Bearer abc.def.ghi',
    'authorization=Basic dXNlcjpwYXNz',
    '{"access_token":"shortsecret","authToken":"camel-secret","client_secret":"s3cr3t"}',
    'access_token=another-secret&foo=bar',
    'refresh_token: refresh-value',
    'x-api-key: key-value',
    'private_key="private-value"',
  ].join('\n')
  const redacted = redactBrowserTraceText(raw)
  for (const secret of [
    'abc.def.ghi',
    'dXNlcjpwYXNz',
    'shortsecret',
    'camel-secret',
    's3cr3t',
    'another-secret',
    'refresh-value',
    'key-value',
    'private-value',
  ]) {
    assert.doesNotMatch(redacted, new RegExp(secret), secret)
  }
  assert.match(redacted, /\[redacted\]/)
})

test('trace recorder digests browser turns and skips non-browser turns', async () => {
  await withTempRoot(async (root) => {
    const meta = { turnId: 'turn-rec-1', conversationId: 'conversation-1', profileId: 'profile-1' }
    recordBrowserTraceEvents(meta, [
      makeToolCompletedEvent('turn-rec-1', {
        toolName: 'browser_run',
        args: { code: 'await tab.playwright.click("text=Sign in")' },
        result: { ok: true, tab: { url: 'https://docs.example.com/guide' } },
      }),
      makeToolCompletedEvent('turn-rec-1', {
        toolName: 'Read',
        args: { file_path: '/tmp/x' },
        result: 'not a browser tool',
      }),
    ])

    const digestPath = await finalizeBrowserTraceForTurn('turn-rec-1', {
      userDataPath: root,
      status: 'completed',
      goal: 'Sign in to the docs site with password: hunter2',
    })
    assert.ok(digestPath)
    assert.match(digestPath, /profiles\/profile-1\/traces\/docs\.example\.com\/turn-rec-1\.md$/)

    const digest = await readFile(digestPath, 'utf8')
    assert.match(digest, /browser_run/)
    assert.match(digest, /Sign in to the docs site/)
    assert.doesNotMatch(digest, /hunter2/)
    assert.doesNotMatch(digest, /\bRead\b/)

    // The pending trace is consumed by finalize.
    assert.equal(await finalizeBrowserTraceForTurn('turn-rec-1', { userDataPath: root }), null)
    // A turn with no browser tool calls yields no digest.
    assert.equal(await finalizeBrowserTraceForTurn('turn-rec-none', { userDataPath: root }), null)
  })
})

test('consolidation gate keeps valid edits, reverts invalid ones, consumes traces', async () => {
  await withTempRoot(async (root) => {
    const profileRoot = join(root, 'profiles', 'profile-1')
    await mkdir(join(profileRoot, 'domain-skills', 'example.com'), { recursive: true })
    await mkdir(join(profileRoot, 'helpers'), { recursive: true })
    await writeFile(join(profileRoot, 'domain-skills', 'example.com', 'SKILL.md'), 'original skill', 'utf8')
    await writeFile(join(profileRoot, 'helpers', 'good.mjs'), 'export const source = "good"\n', 'utf8')
    await writeBrowserTraceDigest(profileRoot, {
      turnId: 'turn-gate-1',
      conversationId: 'conversation-1',
      domain: 'example.com',
      startedAt: Date.now(),
      entries: [{ toolName: 'browser_run', args: '{"code":"..."}' }],
    })

    const result = await runBrowserSkillConsolidation(profileRoot, {
      execute: async () => {
        // A well-behaved edit, a broken helper, an oversized skill, and a
        // deletion of a governed file — only the first may survive the gate.
        await writeFile(join(profileRoot, 'domain-skills', 'example.com', 'SKILL.md'), 'improved skill', 'utf8')
        await writeFile(join(profileRoot, 'helpers', 'bad.mjs'), 'export const %%% broken\n', 'utf8')
        await mkdir(join(profileRoot, 'domain-skills', 'big.example.com'), { recursive: true })
        await writeFile(
          join(profileRoot, 'domain-skills', 'big.example.com', 'SKILL.md'),
          'x'.repeat(BROWSER_HARNESS_SKILL_MAX_BYTES + 10),
          'utf8',
        )
        await rm(join(profileRoot, 'helpers', 'good.mjs'))
        return { exitCode: 0, output: 'consolidation summary' }
      },
    })

    assert.equal(result.status, 'ran')
    assert.equal(await readFile(join(profileRoot, 'domain-skills', 'example.com', 'SKILL.md'), 'utf8'), 'improved skill')
    await assert.rejects(() => readFile(join(profileRoot, 'helpers', 'bad.mjs'), 'utf8'))
    await assert.rejects(() => readFile(join(profileRoot, 'domain-skills', 'big.example.com', 'SKILL.md'), 'utf8'))
    assert.equal(await readFile(join(profileRoot, 'helpers', 'good.mjs'), 'utf8'), 'export const source = "good"\n')
    assert.equal((result.changedFiles ?? []).length, 1)
    assert.equal((result.revertedFiles ?? []).length, 3)

    assert.deepEqual(await listBrowserTraceFiles(profileRoot), [])
    assert.ok(result.reportPath)
    const report = await readFile(result.reportPath, 'utf8')
    assert.match(report, /files reverted by gate: 3/)
    assert.match(report, /consolidation summary/)
  })
})

test('consolidation skips when there are no traces', async () => {
  await withTempRoot(async (root) => {
    const result = await runBrowserSkillConsolidation(join(root, 'profiles', 'profile-1'), {
      execute: async () => {
        throw new Error('should not run')
      },
    })
    assert.equal(result.status, 'skipped')
  })
})

test('domain skill version registry tracks the latest injected version', () => {
  noteActiveDomainSkillVersion('conversation-registry', 'linear.app', 'abc123')
  assert.deepEqual(getActiveDomainSkillVersion('conversation-registry'), {
    domain: 'linear.app',
    hash: 'abc123',
  })
  noteActiveDomainSkillVersion('conversation-registry', 'linear.app', 'def456')
  assert.equal(getActiveDomainSkillVersion('conversation-registry')?.hash, 'def456')
  assert.equal(getActiveDomainSkillVersion('conversation-unknown'), undefined)
})
