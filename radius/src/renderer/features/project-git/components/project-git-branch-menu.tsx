import * as React from 'react'
import { Check, GitBranch, Plus, Search } from 'lucide-react'

import type { ProjectGitBranch } from '@shared/project-git/contracts'
import Tooltip from '@renderer/components/native-tooltip'

export interface ProjectGitBranchMenuProps {
  branches: ProjectGitBranch[]
  className?: string
  classPrefix: string
  currentBranch: string
  isError?: boolean
  isLoading?: boolean
  isSearchLoading?: boolean
  pendingBranchName: string | null
  searchError?: string | null
  searchedBranches?: ProjectGitBranch[] | null
  showCreateBranch?: boolean
  inputRef?: React.RefObject<HTMLInputElement | null>
  menuId?: string
  menuRef?: React.Ref<HTMLDivElement>
  portalOwnerId?: string
  style?: React.CSSProperties
  onCreateBranch?: () => void
  onClose?: () => void
  onRetry?: () => void
  onSearchQueryChange?: (query: string) => void
  onSelect: (branchName: string) => void
}

export function ProjectGitBranchMenu({
  branches,
  className,
  classPrefix,
  currentBranch,
  isError = false,
  isLoading = false,
  isSearchLoading = false,
  pendingBranchName,
  searchError = null,
  searchedBranches = null,
  showCreateBranch = true,
  inputRef: providedInputRef,
  menuId,
  menuRef,
  portalOwnerId,
  style,
  onCreateBranch,
  onClose,
  onRetry,
  onSearchQueryChange,
  onSelect,
}: ProjectGitBranchMenuProps) {
  const [query, setQuery] = React.useState('')
  const localInputRef = React.useRef<HTMLInputElement | null>(null)
  const inputRef = providedInputRef ?? localInputRef

  React.useEffect(() => {
    inputRef.current?.focus()
  }, [inputRef])

  const normalizedQuery = query.trim().toLowerCase()
  const locallyFilteredBranches = normalizedQuery
    ? branches.filter((branch) => branch.name.toLowerCase().includes(normalizedQuery))
    : branches
  const visibleBranches = searchedBranches ?? locallyFilteredBranches
  const loading = isLoading || isSearchLoading
  const error = searchError ?? (isError ? 'Unable to load branches' : null)
  const firstSelectableBranch = visibleBranches.find((branch) => (
    branch.name !== currentBranch && branch.name !== pendingBranchName
  )) ?? visibleBranches[0] ?? null

  const updateQuery = React.useCallback((nextQuery: string) => {
    setQuery(nextQuery)
    onSearchQueryChange?.(nextQuery)
  }, [onSearchQueryChange])

  const onSearchKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose?.()
      return
    }
    if (event.key !== 'Enter') return
    event.preventDefault()
    if (!firstSelectableBranch || loading) {
      onClose?.()
      return
    }
    onSelect(firstSelectableBranch.name)
  }, [firstSelectableBranch, loading, onClose, onSelect])

  return (
    <div
      ref={menuRef}
      className={[`${classPrefix}-menu`, className ?? ''].join(' ')}
      role="menu"
      aria-label="Branches"
      data-newtab-menu={menuId}
      data-newtab-menu-owner={portalOwnerId}
      style={style}
    >
      <div className={`${classPrefix}-search`}>
        <Search size={13} strokeWidth={1.8} />
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => updateQuery(event.target.value)}
          onKeyDown={onSearchKeyDown}
          placeholder="Search branches"
          spellCheck={false}
        />
      </div>
      <div className={`${classPrefix}-section-label`}>Branches</div>
      <div className={`${classPrefix}-list`}>
        {loading ? (
          <div className={`${classPrefix}-empty`}>Loading branches...</div>
        ) : error ? (
          <div className={`${classPrefix}-empty`}>
            <span>{error}</span>
            {onRetry ? (
              <button type="button" className={`${classPrefix}-retry`} onClick={onRetry}>
                Retry
              </button>
            ) : null}
          </div>
        ) : visibleBranches.length > 0 ? (
          visibleBranches.map((branch) => {
            const selected = branch.name === currentBranch
            const isPending = branch.name === pendingBranchName
            return (
              <Tooltip
                key={branch.name}
                title={branch.name}
                placement="above"
                fullWidth
                wrapLongTitle
                wrapperRole="none"
              >
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  className={`${classPrefix}-item`}
                  onClick={() => onSelect(branch.name)}
                  disabled={isPending}
                >
                  <GitBranch size={14} strokeWidth={1.8} />
                  <span className={`${classPrefix}-item-text`}>
                    <span className={`${classPrefix}-item-name`}>{branch.name}</span>
                    {branch.uncommittedFileCount > 0 ? (
                      <span className={`${classPrefix}-item-meta`}>
                        Uncommitted: {branch.uncommittedFileCount} file{branch.uncommittedFileCount === 1 ? '' : 's'}
                      </span>
                    ) : null}
                  </span>
                  {selected ? <Check size={15} strokeWidth={1.8} /> : null}
                </button>
              </Tooltip>
            )
          })
        ) : (
          <div className={`${classPrefix}-empty`}>No branches found</div>
        )}
      </div>
      {showCreateBranch ? (
        <button
          type="button"
          role="menuitem"
          className={`${classPrefix}-create`}
          onClick={onCreateBranch}
        >
          <Plus size={15} strokeWidth={1.8} />
          <span>Create and checkout new branch...</span>
        </button>
      ) : null}
    </div>
  )
}
