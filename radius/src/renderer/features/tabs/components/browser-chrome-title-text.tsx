type BrowserChromeTitleTextProps = {
  animateFromNewChat?: boolean
  animationIdentity?: string | null
  className?: string
  diffStats?: BrowserChromeTitleDiffStats | null
  title: string
}

type BrowserChromeTitleDiffStats = {
  additions: number
  deletions: number
}

function normalizeDiffStats(diffStats: BrowserChromeTitleDiffStats | null | undefined): BrowserChromeTitleDiffStats {
  return {
    additions: Math.max(0, Number(diffStats?.additions) || 0),
    deletions: Math.max(0, Number(diffStats?.deletions) || 0),
  }
}

function renderDiffTitle(
  className: string | undefined,
  title: string,
  diffStats: BrowserChromeTitleDiffStats | null | undefined,
) {
  const { additions, deletions } = normalizeDiffStats(diffStats)
  const suffix = `+${additions} -${deletions}`
  const partial = title.endsWith(' …')
  const titleWithCounts = partial ? title.slice(0, -2) : title
  if (!titleWithCounts.endsWith(suffix)) return <span className={className}>{title}</span>
  const comparison = titleWithCounts.slice(0, -suffix.length).trimEnd()
  return (
    <span
      className={className}
      data-browser-chrome-diff-title="true"
      aria-label={title}
    >
      {comparison && <span className="min-w-0 truncate">{comparison}</span>}
      <span className="browser-chrome-diff-title__addition">+{additions}</span>
      <span className="browser-chrome-diff-title__deletion">-{deletions}</span>
      {partial && <span>…</span>}
    </span>
  )
}

export function BrowserChromeTitleText({
  className,
  diffStats,
  title,
}: BrowserChromeTitleTextProps) {
  if (diffStats !== undefined) {
    return renderDiffTitle(className, title, diffStats)
  }

  return <span className={className}>{title}</span>
}
