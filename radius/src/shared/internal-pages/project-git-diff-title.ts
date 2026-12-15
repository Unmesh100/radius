import type { ProjectGitDiffMode } from '../project-git/contracts'

export function formatProjectGitDiffTitle(
  mode: ProjectGitDiffMode | 'last-turn' | null,
  branches: { current: string | null; base: string | null } | null,
  totals?: { additions: number; deletions: number } | null,
  partialTotals = false,
): string {
  const labels = { branch: 'Branch', staged: 'Staged', unstaged: 'Unstaged', 'last-turn': 'Last turn' }
  const label = mode === 'branch' && branches
    ? `${branches.current ?? 'Detached HEAD'} → ${branches.base ?? 'HEAD'}`
    : mode ? labels[mode] : 'Diffs'
  return totals ? `${label} +${totals.additions} -${totals.deletions}${partialTotals ? ' …' : ''}` : label
}
