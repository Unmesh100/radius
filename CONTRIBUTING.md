# Contributing to Radius Browser

Thanks for contributing to Radius Browser!

## Finding Something to Work On

If you're looking for a place to start, browse open issues by label:

- **[`good first issue`](https://github.com/sandbox-technologies/radius/issues?q=is%3Aissue+is%3Aopen+-label%3Amaintainer-only+label%3A%22good+first+issue%22)** — scoped, self-contained tasks suited for a first PR.
- **[`help wanted`](https://github.com/sandbox-technologies/radius/issues?q=is%3Aissue+is%3Aopen+-label%3Amaintainer-only+label%3A%22help+wanted%22)** — well-defined bugs and improvements ready to pick up.
- **[`bug`](https://github.com/sandbox-technologies/radius/issues?q=is%3Aissue+is%3Aopen+-label%3Amaintainer-only+label%3Abug)** — confirmed bugs with reproduction steps.

### Claiming an Issue

**`maintainer-only` issues are reserved for the core team.** Only @mklikushin and @QuentinRomeroLauro can claim or implement these issues, even when they have no assignee. This includes labeled work on the native browser, preload bridge and other shared infrastructure. Reproduction steps and observations are welcome on the issue. Please choose a different issue for a pull request.

For community work, comment `/assign` on an eligible issue and wait for the bot to confirm your assignment.

- **One person per issue.** If an issue is already assigned, pick another one or ask on the thread.
- **Up to 2 open claims at a time** (4 for [trusted contributors](#contributor-ladder)). Finish or release one before claiming another.
- **Link your pull request.** Put `Fixes #123` in the PR description. A claim with no linked pull request gets a reminder after 14 days and is released 3 days later if there's no reply.
- **Changed your mind?** Comment `/unassign` to release the issue.
- Issues labeled `needs-discussion` can't be claimed yet. Discuss the approach on the thread first.

## Pull Requests

- **Bug fixes are welcome on community issues.** Crashes, regressions, macOS layout issues, broken shortcuts, browser-importer fixes, and performance improvements with a clear repro are the fastest to merge.
- **Discuss new features first.** Open a thread in **GitHub Discussions** before starting a large feature, UI redesign, or new agent harness.
- **Keep changes focused.** One clear fix or improvement per pull request makes review much faster.
- **Leave "Allow edits by maintainers" on.** We often rebase onto `main` or push a small fix before merging. A check fails until it's on. GitHub doesn't offer it for forks owned by an organization, so open the pull request from a fork in your personal account.

## AI-Assisted Pull Requests

Using coding agents is welcome, as long as you:

1. Review and understand every change you submit.
2. Run the build and relevant tests locally on macOS and note what you verified in the PR description.

## Contributor Ladder

Each step up the ladder means more responsibility. Maintainers move people up by hand, using the guidelines below.

| Rung | How you get there | What it means |
|---|---|---|
| **New contributor** | Open your first pull request. | Your PR gets the `first-pr` label and we review it first. |
| **Trusted** | About 5 merged pull requests with nothing reverted, and at least one that goes beyond a one-off bug fix: a feature, a hard issue tracked down, or a docs or test improvement. | Your PRs get the `trusted` label and you can hold 4 issue claims instead of 2. |
| **Triager** | Helpful reviews on other people's pull requests, plus reproducing, narrowing down or de-duplicating issues. | GitHub's Triage role: you can label and close issues and pull requests and request changes. |

Trusted contributors are listed in [`.github/trusted-contributors.json`](.github/trusted-contributors.json). If you think you qualify, say so in [GitHub Discussions](https://github.com/sandbox-technologies/radius/discussions). Nobody keeps score, so fixing the same kind of bug in many places doesn't move you up faster than one careful fix does.

## Local Setup

Follow the [development quickstart](./DEVELOPMENT.md#prerequisites). Run `pnpm run doctor` from the repository root to check your Mac before compiling.

## Before Opening a PR

1. Run the [tests for the area you changed](./DEVELOPMENT.md#choosing-tests). Include a regression test for a bug when practical. Chat UI has a separate Vitest suite.
2. From the repository root, run `pnpm --dir radius lint:eslint` and `pnpm --dir radius build:app`. For native changes, also run `pnpm --dir radius lint:native`.
3. For a behavior change, exercise it in Radius on macOS. Describe the starting state, what you did, what happened and one nearby behavior you checked. For a bug, include the original reproduction steps.

For example, “In a new chat I copied a shell block containing a comment and pasted it into a plain-text editor. The comment and blank line survived. A block without comments still copied unchanged.”

List the actual commands and results. Leave unchecked items open and explain any blocker, including the first compiler error and relevant tool versions. For docs-only changes, say which instructions you tried and mark UI verification inapplicable.

## Issues & Security

- **Bug reports:** Open a [Bug Report](https://github.com/sandbox-technologies/radius/issues/new?template=bug_report.yml) with your macOS version, Radius version, and reproduction steps.
- **Feature ideas:** Start a thread in **GitHub Discussions**.
- **Security vulnerabilities:** Report privately per [SECURITY.md](./SECURITY.md).
